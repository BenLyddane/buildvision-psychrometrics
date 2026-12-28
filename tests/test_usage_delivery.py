"""Cloud schedule, private delivery, and safe replay across provider failures."""
import asyncio
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from psychro import usage_delivery
from psychro.usage_delivery import create_usage_delivery_router, delivery_window, render_report_email, send_weekly_report
from psychro.usage_report import build_weekly_report
from psychro.usage_store import UsageSnapshot, UsageStoreUnavailable, counter_key

NOW = datetime(2026, 12, 7, 14, tzinfo=timezone.utc)


class OutboxStore:
    """Small persistent fake; real Lua outbox transitions have separate tests."""
    def __init__(self):
        self.calls = 4
        self.failure_counts = {}
        self.coverage = "2026-11-01T00:00:00Z"
        self.pending = None
        self.receipt = None
        self.fail_snapshot = self.fail_prepare = self.fail_finish = False
        self.force_status = None
        self.released = 0

    async def snapshot(self, start, end, distinct_ranges):
        if self.fail_snapshot:
            raise UsageStoreUnavailable("private backend details")
        failures = sum(self.failure_counts.values())
        counts = {"tool_calls": self.calls, "requests": self.calls + 2,
                  counter_key("tool", "calculate_state"): self.calls,
                  counter_key("outcome", "success"): self.calls - failures,
                  counter_key("outcome", "error"): failures,
                  counter_key("tool_outcome", "calculate_state", "error"): failures,
                  counter_key("method", "tools/call"): self.calls,
                  counter_key("method", "tools/list"): 2,
                  counter_key("client", "claude"): self.calls,
                  counter_key("latency", "100"): self.calls,
                  "duration_us_sum": self.calls * 50000}
        counts.update({counter_key("error", category): count for category, count in self.failure_counts.items()})
        return UsageSnapshot({"2026-12-01": counts} if self.calls else {}, {},
                             {(a.isoformat(), b.isoformat()): 2 for a, b in distinct_ranges},
                             self.coverage, "2026-12-01T18:00:00Z")

    async def prepare_delivery(self, week, owner, payload, now):
        if self.fail_prepare:
            raise UsageStoreUnavailable("private ledger details")
        status = self.force_status or ("sent" if self.receipt else "claimed")
        if self.pending is None:
            self.pending = json.loads(json.dumps(payload))
        return {"status": status, "payload": self.pending, "first_attempt_at": now.isoformat(), "email_id": self.receipt}

    async def finish_delivery(self, week, owner, email_id):
        if self.fail_finish:
            raise UsageStoreUnavailable("private receipt details")
        self.receipt = email_id
        return True

    async def release_delivery(self, week, owner):
        self.released += 1
        return True


def run_send(store, handler, *, now=NOW, api_key="private-send-token", sender=None):
    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await send_weekly_report(store, now=now, api_key=api_key, sender=sender, client=client)
    return asyncio.run(run())


@pytest.mark.parametrize("instant,eligible", [
    ("2026-12-07T13:00:00+00:00", False),  # 08:00 EST
    ("2026-12-07T14:00:00+00:00", True),
    ("2026-12-07T21:00:00+00:00", True),  # Authenticated manual Monday replay.
    ("2026-07-06T12:00:00+00:00", False),
    ("2026-07-06T13:00:00+00:00", True),  # 09:00 EDT
    ("2026-03-09T13:00:00+00:00", True),
    ("2026-11-02T13:00:00+00:00", False),
    ("2026-11-02T14:00:00+00:00", True),
    ("2026-12-08T14:00:00+00:00", False),
])
def test_new_york_delivery_window_handles_dst_and_manual_monday_replays(instant, eligible):
    assert delivery_window(datetime.fromisoformat(instant)) is eligible


def test_repository_schedule_has_an_eligible_nine_am_run_and_retry_in_each_season():
    config = json.loads((Path(__file__).resolve().parents[1] / "vercel.json").read_text())
    jobs = [row for row in config["crons"] if row["path"] == "/api/internal/mcp-usage-report/send"]
    assert len(jobs) == 1
    assert jobs[0]["schedule"] == "0 13,14,15 * * 1"
    for day in (datetime(2026, 12, 7, tzinfo=timezone.utc), datetime(2026, 7, 6, tzinfo=timezone.utc)):
        eligible = [day.replace(hour=hour) for hour in (13, 14, 15) if delivery_window(day.replace(hour=hour))]
        assert len(eligible) >= 2
        assert eligible[0].astimezone(usage_delivery.REPORT_ZONE).hour == 9


def test_success_persists_outbox_before_sending_fixed_recipient_and_duplicate_is_noop():
    store, requests = OutboxStore(), []

    def send(request):
        requests.append(request)
        payload = json.loads(request.content)
        assert store.pending == payload
        assert payload["to"] == ["ben@buildvision.io"]
        assert payload["from"] == usage_delivery.DEFAULT_FROM
        assert request.headers["authorization"] == "Bearer private-send-token"
        assert request.headers["idempotency-key"] == "mcp-usage:2026-11-30"
        assert str(request.url) == "https://api.resend.com/emails"
        assert "Recorded tool calls: 4" in payload["text"]
        assert "Discovery requests: 2" in payload["text"]
        assert "Average tool-call time" in payload["text"]
        assert "private-send-token" not in request.content.decode()
        return httpx.Response(200, json={"id": "email-123"})

    assert run_send(store, send)["status"] == "sent"
    assert run_send(store, send, now=NOW + timedelta(hours=1))["status"] == "sent"
    assert len(requests) == 1 and store.receipt == "email-123"


@pytest.mark.parametrize("status", [400, 401, 429, 500])
def test_provider_rejections_do_not_mark_sent_or_expose_response_content(status, caplog):
    store = OutboxStore()
    result = run_send(store, lambda request: httpx.Response(status, json={"message": "sensitive-provider-data"}))
    assert result["status"] == "retry_pending"
    assert store.receipt is None and store.pending and store.released == 1
    assert "sensitive-provider-data" not in str(result) + caplog.text
    assert "private-send-token" not in str(result) + caplog.text


def test_timeout_replays_identical_frozen_payload_even_if_report_and_sender_change():
    store, submitted = OutboxStore(), []

    def send(request):
        submitted.append((request.headers["idempotency-key"], request.content))
        if len(submitted) == 1:
            raise httpx.ReadTimeout("private URL and token", request=request)
        return httpx.Response(200, json={"id": "same-email-id"})

    assert run_send(store, send)["status"] == "retry_pending"
    store.calls = 10
    assert run_send(store, send, now=NOW + timedelta(hours=1), sender="Changed <new@benlyddane.com>")["status"] == "sent"
    assert submitted[0] == submitted[1]


def test_provider_acceptance_with_failed_receipt_is_replayed_safely_under_same_key():
    store, submitted = OutboxStore(), []
    store.fail_finish = True

    def send(request):
        submitted.append((request.headers["idempotency-key"], request.content))
        return httpx.Response(200, json={"id": "accepted-email-id"})

    assert run_send(store, send)["status"] == "receipt_pending"
    assert store.receipt is None and store.released == 0
    store.fail_finish = False
    assert run_send(store, send, now=NOW + timedelta(hours=1))["status"] == "sent"
    assert submitted[0] == submitted[1]


@pytest.mark.parametrize("status", ["busy", "sent", "reconcile"])
def test_outbox_terminal_or_busy_state_never_submits_an_email(status):
    store = OutboxStore()
    store.force_status = status
    result = run_send(store, lambda request: pytest.fail("No provider call is allowed"))
    assert result["status"] == status


@pytest.mark.parametrize("failed_component", ["snapshot", "prepare"])
def test_unavailable_storage_never_sends_a_fabricated_zero_usage_email(failed_component):
    store = OutboxStore()
    setattr(store, f"fail_{failed_component}", True)
    result = run_send(store, lambda request: pytest.fail("No provider call is allowed"))
    assert result["status"] == "unavailable"
    assert "private" not in str(result)


def test_missing_configuration_and_outside_window_do_not_send(monkeypatch):
    monkeypatch.delenv("RESEND_API_KEY", raising=False)
    no_send = lambda request: pytest.fail("No provider call is allowed")
    assert run_send(None, no_send)["status"] == "unavailable"
    assert run_send(OutboxStore(), no_send, api_key="")["status"] == "unavailable"
    assert run_send(OutboxStore(), no_send, now=NOW - timedelta(hours=1))["status"] == "skipped"


def test_no_historical_coverage_shows_unavailable_instead_of_zero_calls():
    store = OutboxStore()
    store.calls = 0
    store.coverage = "2026-12-07T15:00:00Z"
    report = asyncio.run(build_weekly_report(store, now=NOW))
    payload = render_report_email(report)
    assert "Historical usage is unavailable for this week" in payload["text"]
    assert "Recorded tool calls: Unavailable" in payload["text"]
    assert "Estimated anonymous sources: Unavailable" in payload["text"]
    assert "Recorded tool calls: 0" not in payload["text"]
    assert "2026-11-30: Unavailable, Unavailable" in payload["text"]
    assert "Collection started Dec 7, 2026" in payload["text"]
    assert "not people or authenticated users" in payload["text"]
    assert "Failed calls by reason" not in payload["text"] + payload["html"]


@pytest.mark.parametrize("coverage,status,reason", [
    ("2026-12-07T15:00:00Z", "skipped", "week_predates_collection"),
    (None, "unavailable", "collection_coverage_unknown"),
])
def test_uncovered_weeks_never_claim_or_send_a_report(coverage, status, reason):
    store = OutboxStore()
    store.calls = 0
    store.coverage = coverage
    result = run_send(store, lambda request: pytest.fail("No historical report may be emailed"))
    assert result == {"report_id": "mcp-usage:2026-11-30", "status": status, "reason": reason}
    assert store.pending is None
    assert store.receipt is None


@pytest.mark.parametrize("coverage", ["2026-11-01T00:00:00Z", "2026-12-02T18:00:00Z"])
def test_zero_activity_weeks_with_full_or_partial_coverage_still_send(coverage):
    store, submitted = OutboxStore(), []
    store.calls = 0
    store.coverage = coverage
    def provider(request):
        submitted.append(json.loads(request.content))
        return httpx.Response(200, json={"id": "zero-activity-report"})
    result = run_send(store, provider)
    assert result["status"] == "sent"
    assert len(submitted) == 1
    assert "Recorded tool calls: 0" in submitted[0]["text"]
    assert "Recorded tool calls: Unavailable" not in submitted[0]["text"]
    assert "Failed calls by reason" not in submitted[0]["text"] + submitted[0]["html"]


def test_failure_breakdown_counts_legacy_and_unknown_categories_without_exposing_raw_labels():
    store = OutboxStore()
    store.calls = 40
    store.failure_counts = {
        "invalid_arguments": 1, "calculation_rejected": 2, "output_error": 3,
        "unknown_tool": 4, "internal_error": 5, "tool_error": 6,
        "private-detail": 7, "<private-data>": 8,
    }
    payload = render_report_email(asyncio.run(build_weekly_report(store, now=NOW)))
    for body in (payload["text"], payload["html"]):
        assert "Failed calls by reason" in body
        assert "private" not in body
    for label, count in (
        ("Failed calls", 36), ("Successful calls", 4), ("Invalid tool arguments", 1),
        ("Rejected calculations", 2), ("Invalid tool output", 3), ("Unknown tools", 4),
        ("Internal errors", 5), ("Unclassified tool errors", 6), ("Other", 15),
    ):
        assert f"{label}: {count}" in payload["text"].splitlines()
        assert re.search(rf">{label}</td><td[^>]*>{count}</td>", payload["html"])


def test_email_html_escapes_category_labels_and_uses_plain_text_equivalent():
    report = asyncio.run(build_weekly_report(OutboxStore(), now=NOW))
    report["current"]["tools"][0]["tool"] = "<script>alert(1)</script>"
    payload = render_report_email(report)
    assert "<script>" not in payload["html"] and "&lt;script&gt;" in payload["html"]
    assert "<script>alert(1)</script>" in payload["text"]
    assert "\u2014" not in payload["html"] + payload["text"]


def test_malformed_receipt_stays_pending():
    store = OutboxStore()
    assert run_send(store, lambda request: httpx.Response(200, json={"unexpected": "private"}))["status"] == "retry_pending"
    assert store.receipt is None


def test_total_provider_timeout_is_bounded(monkeypatch):
    monkeypatch.setattr(usage_delivery, "SEND_TIMEOUT_SECONDS", .01)

    async def slow(request):
        await asyncio.sleep(5)
        pytest.fail("The email attempt should be cancelled")

    store = OutboxStore()
    assert run_send(store, slow)["status"] == "retry_pending"
    assert store.released == 1


def test_delivery_route_uses_constant_time_secret_auth_and_private_responses(monkeypatch):
    calls = []

    async def deliver(store, **kwargs):
        calls.append(kwargs)
        return {"status": "sent", "report_id": "mcp-usage:2026-11-30"}

    monkeypatch.setattr(usage_delivery, "send_weekly_report", deliver)
    app = FastAPI()
    app.include_router(create_usage_delivery_router(None, "cron-secret", now=lambda: NOW))
    path = "/api/internal/mcp-usage-report/send"
    with TestClient(app) as client:
        for headers in ({}, {"Authorization": "Bearer wrong"}):
            response = client.get(path, headers=headers)
            assert response.status_code == 401 and "no-store" in response.headers["cache-control"]
        assert calls == []
        response = client.get(path + "?recipient=attacker@example.com", headers={"Authorization": "Bearer cron-secret"})
        assert response.status_code == 200 and "no-store" in response.headers["cache-control"]
        assert response.headers["vary"] == "Authorization"
        assert len(calls) == 1 and "recipient" not in calls[0]
        assert path not in client.get("/openapi.json").json()["paths"]
    disabled = FastAPI()
    disabled.include_router(create_usage_delivery_router(None, None))
    with TestClient(disabled) as client:
        assert client.get(path).status_code == 404


@pytest.mark.parametrize("status", ["unavailable", "retry_pending", "receipt_pending", "reconcile"])
def test_delivery_route_exposes_actionable_failure_status_without_success_claim(monkeypatch, status):
    async def deliver(store, **kwargs):
        return {"status": status}

    monkeypatch.setattr(usage_delivery, "send_weekly_report", deliver)
    app = FastAPI()
    app.include_router(create_usage_delivery_router(None, "cron-secret"))
    with TestClient(app) as client:
        response = client.get("/api/internal/mcp-usage-report/send", headers={"Authorization": "Bearer cron-secret"})
        assert response.status_code == 503 and response.json()["status"] == status
