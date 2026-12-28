"""Persistence-boundary privacy, calendar retention, and safe failure contracts."""
import asyncio
import json
from dataclasses import replace
from datetime import date, datetime, timezone

import httpx
import pytest

from psychro.usage import UsageEvent
from psychro.usage_store import (RECORD_SCRIPT, SNAPSHOT_SCRIPT, UpstashUsageRecorder,
                                 UsageStoreUnavailable, counter_key)


NOW = datetime(2026, 12, 7, 15, tzinfo=timezone.utc)


def event(**changes):
    baseline = UsageEvent("abc123", "2026-12-07T14:00:00Z", "mcp", "tools/call", "calculate_state",
                          "success", None, 53.125, "claude", "a" * 64, "2026-12-07", False)
    return replace(baseline, **changes)


def recorder(execute):
    return UpstashUsageRecorder("https://example.upstash.io", "secret-token", execute=execute, now=lambda: NOW)


def test_completed_call_reduces_to_atomic_aggregate_command_without_request_content():
    calls = []

    async def execute(command):
        calls.append(command)
        return 1

    asyncio.run(recorder(execute).record(event()))
    command = calls[0]
    assert command[:3] == ["EVAL", RECORD_SCRIPT, 5]
    assert all("{mcp-usage}" in key for key in command[3:8])
    assert command[3].endswith(":day:2026-12-07")
    assert datetime.fromtimestamp(command[9], timezone.utc) == datetime(2027, 3, 7, 5, tzinfo=timezone.utc)
    counts = json.loads(command[-1])
    assert counts["requests"] == counts["tool_calls"] == 1
    assert counts[counter_key("tool_outcome", "calculate_state", "success")] == 1
    assert counts[counter_key("latency", "100")] == 1
    assert counts["duration_us_sum"] == 53125
    assert "source_hash" not in counts and "timestamp" not in counts
    assert "secret-token" not in json.dumps(command)


def test_internal_events_never_reach_storage_and_discovery_does_not_inflate_tool_use():
    calls = []

    async def execute(command):
        calls.append(command)
        return 1

    async def run():
        store = recorder(execute)
        await store.record(event(internal=True))
        await store.record(event(method="tools/list", tool=None))

    asyncio.run(run())
    assert len(calls) == 1
    counts = json.loads(calls[0][-1])
    assert counts == {"requests": 1, counter_key("method", "tools/list"): 1,
                      counter_key("request_outcome", "success"): 1}
    assert calls[0][-2] == ""


def test_failures_unattributed_sources_and_overflow_latency_are_explicit():
    calls = []

    async def execute(command):
        calls.append(command)
        return 1

    asyncio.run(recorder(execute).record(event(outcome="error", error_kind="tool_error", duration_ms=61000,
                                              source_hash=None)))
    counts = json.loads(calls[0][-1])
    assert counts[counter_key("error", "tool_error")] == 1
    assert counts[counter_key("outcome", "error")] == 1
    assert counts[counter_key("latency", "inf")] == 1
    assert counts["unattributed_tool_calls"] == 1


def test_failure_record_uses_one_deduplicated_write_and_a_separate_local_expiry_across_dst():
    commands = []

    async def execute(command):
        commands.append(command)
        return 1

    # Oct 28 in New York. The clock falls back before the November expiration.
    instant = datetime(2026, 10, 29, 3, 30, tzinfo=timezone.utc)
    store = UpstashUsageRecorder("https://example.upstash.io", "secret-token", execute=execute, now=lambda: instant)
    failed = event(timestamp=instant.isoformat(), source_week="2026-10-26", outcome="error",
                   error_kind="invalid_arguments", diagnostic={
                       "arguments": {"state": {"dry_bulb": 75}}, "issues": ["missing_property"],
                       "truncated": True, "tool": "untrusted", "reason": "untrusted", "raw": "private",
                   })
    asyncio.run(store.record(failed))
    command, = commands
    assert command[:3] == ["EVAL", RECORD_SCRIPT, 6]
    assert command[8] == "psychro:usage:v1:{mcp-usage}:day:2026-10-28:failures"
    assert command[9] == failed.event_id
    assert json.loads(command[13])[counter_key("error", "invalid_arguments")] == 1
    assert json.loads(command[14]) == {
        "timestamp": "2026-10-29T03:30:00.000000Z", "event_id": failed.event_id, "tool": failed.tool,
        "reason": "invalid_arguments", "arguments": {"state": {"dry_bulb": 75}},
        "issues": ["missing_property"], "truncated": True,
    }
    assert datetime.fromtimestamp(command[15], timezone.utc) == datetime(2026, 11, 11, 5, tzinfo=timezone.utc)
    assert command[16] == 99  # Inclusive list index.


def test_diagnostics_never_archive_internal_successful_discovery_or_expired_calls():
    commands = []

    async def execute(command):
        commands.append(command)
        return 1

    async def run():
        store = recorder(execute)
        failed = event(outcome="error", error_kind="invalid_arguments", source_hash=None,
                       diagnostic={"arguments": {"dry_bulb": 75}})
        await store.record(replace(failed, internal=True))
        await store.record(replace(failed, outcome="success", error_kind=None))
        await store.record(replace(failed, method="tools/list", tool=None))
        await store.record(replace(failed, diagnostic=None))
        await store.record(replace(failed, timestamp="2026-11-24T04:59:59Z"))
        await store.record(replace(failed, timestamp="2026-11-24T05:00:00Z"))

    asyncio.run(run())
    assert [cmd[2] for cmd in commands] == [5, 5, 5, 5, 6]
    assert "dry_bulb" not in json.dumps(commands[:-1])
    assert "dry_bulb" in commands[-1][14]


@pytest.mark.parametrize("bad_value", ["é" * 5000, float("nan"), object()])
def test_oversized_or_invalid_diagnostics_keep_the_aggregate_and_only_bounded_metadata(bad_value):
    commands = []

    async def execute(command):
        commands.append(command)
        return 1

    asyncio.run(recorder(execute).record(event(outcome="error", error_kind="calculation_rejected",
                                              diagnostic={"arguments": {"value": bad_value}})))
    command, = commands
    assert json.loads(command[13])[counter_key("error", "calculation_rejected")] == 1
    assert len(command[14].encode()) <= 8192
    row = json.loads(command[14])
    assert row["truncated"] is True and not row["arguments"] and not row["issues"]


def test_diagnostics_read_returns_only_one_bounded_day_in_redis_order():
    rows = [{"timestamp": "2026-12-07T14:00:00.000000Z", "event_id": event_id, "tool": "calculate_state",
             "reason": "invalid_arguments", "arguments": {}, "issues": []} for event_id in ("second", "first")]

    async def execute(command):
        assert command == ["LRANGE", "psychro:usage:v1:{mcp-usage}:day:2026-12-07:failures", 0, 99]
        return [json.dumps(row) for row in rows]

    assert asyncio.run(recorder(execute).failures(NOW.date())) == rows


@pytest.mark.parametrize("raw", [None, ["private data"], ["{}"], ["x" * 8193], ["{}"] * 101,
                                 [json.dumps({"timestamp": "now", "event_id": "a", "tool": "unknown",
                                              "reason": "unknown_tool", "arguments": {}, "issues": [], "raw": "private"})]])
def test_malformed_diagnostics_never_return_private_backend_details(raw):
    async def execute(command):
        return raw

    with pytest.raises(UsageStoreUnavailable, match="Failure diagnostics are unavailable"):
        asyncio.run(recorder(execute).failures(NOW.date()))


@pytest.mark.parametrize("changes", [
    {"source_hash": "203.0.113.7"}, {"source_week": "2026-11-30"},
    {"event_id": "request body or raw identifier"}, {"tool": "user supplied argument"},
    {"duration_ms": float("nan")}, {"duration_ms": -1}, {"outcome": "failed"},
    {"timestamp": "2026-01-01T00:00:00Z"}, {"timestamp": "2027-01-01T00:00:00Z"},
])
def test_invalid_or_unbounded_events_are_rejected_before_storage(changes):
    async def execute(command):
        pytest.fail("Invalid event must not reach storage")

    with pytest.raises(ValueError):
        asyncio.run(recorder(execute).record(event(**changes)))


def test_snapshot_requests_distinct_week_unions_and_decodes_without_exposing_source_hashes():
    calls = []

    async def execute(command):
        calls.append(command)
        return ["2026-11-01T00:00:00Z", "2026-12-06T10:00:00Z", [["tool_calls", "4"], []], [2, 0], [2]]

    snapshot = asyncio.run(recorder(execute).snapshot(date(2026, 12, 5), date(2026, 12, 6)))
    assert calls[0][:3] == ["EVAL", SNAPSHOT_SCRIPT, 6]
    assert json.loads(calls[0][-1]) == [[1, 2]]
    assert snapshot.days == {"2026-12-05": {"tool_calls": 4}, "2026-12-06": {}}
    assert snapshot.distinct_sources == {("2026-12-05", "2026-12-06"): 2}
    assert not hasattr(snapshot, "sources")


def test_coverage_marker_can_be_written_before_any_calls():
    calls = []

    async def execute(command):
        calls.append(command)
        return 1

    async def run():
        store = recorder(execute)
        await store.mark_started()

    asyncio.run(run())
    assert calls[0] == ["SET", "psychro:usage:v1:{mcp-usage}:coverage", "2026-12-07T15:00:00.000000Z", "NX"]
    assert len(calls) == 1


@pytest.mark.parametrize("status,payload", [(401, {"error": "secret-token"}), (200, {"error": "sensitive server detail"}),
                                            (200, {"unexpected": []})])
def test_rest_failures_are_sanitized_and_credentials_stay_in_authorization(status, payload):
    async def run():
        store = UpstashUsageRecorder("https://example.upstash.io", "secret-token")

        def transport(request):
            assert request.headers["authorization"] == "Bearer secret-token"
            assert "secret-token" not in str(request.url)
            assert json.loads(request.content) == ["PING"]
            return httpx.Response(status, json=payload)

        store._client = httpx.AsyncClient(transport=httpx.MockTransport(transport))
        try:
            with pytest.raises(UsageStoreUnavailable) as error:
                await store.execute(["PING"])
            assert str(error.value) == "Usage storage is unavailable."
        finally:
            await store.aclose()

    asyncio.run(run())


def test_vercel_kv_environment_aliases_and_missing_configuration(monkeypatch):
    for name in ("UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_URL", "KV_REST_API_TOKEN"):
        monkeypatch.delenv(name, raising=False)
    assert UpstashUsageRecorder.from_env() is None
    monkeypatch.setenv("KV_REST_API_URL", "https://example.upstash.io")
    monkeypatch.setenv("KV_REST_API_TOKEN", "secret-token")
    assert UpstashUsageRecorder.from_env() is not None


def test_outbox_returns_frozen_payload_not_the_newly_regenerated_email():
    calls = []
    frozen = {"from": "reports@example.com", "to": ["ben@buildvision.io"], "subject": "Original weekly report", "text": "Original counts"}
    regenerated = frozen | {"text": "Later counts must not change an idempotent retry"}

    async def execute(command):
        calls.append(command)
        return ["claimed", "2026-12-07T14:00:00.000000Z", json.dumps(frozen), ""]

    delivery = asyncio.run(recorder(execute).prepare_delivery(date(2026, 11, 30), "owner-123", regenerated))
    assert delivery == {"status": "claimed", "first_attempt_at": "2026-12-07T14:00:00.000000Z",
                        "payload": frozen, "email_id": None}
    assert calls[0][0] == "EVAL" and calls[0][2] == 3
    assert calls[0][3:6] == ["psychro:usage:v1:{mcp-usage}:delivery:2026-11-30:" + part
                             for part in ("guard", "payload", "lease")]
    assert calls[0][-3:] == [300, 23 * 3600, 90 * 86400]


@pytest.mark.parametrize("status,receipt", [("busy", ""), ("sent", "email-123"), ("reconcile", "")])
def test_outbox_nonclaimed_states_never_return_a_send_payload(status, receipt):
    async def execute(command):
        return [status, "2026-12-07T14:00:00.000000Z", "", receipt]

    delivery = asyncio.run(recorder(execute).prepare_delivery(date(2026, 11, 30), "owner-123", {"text": "new"}))
    assert delivery["status"] == status and delivery["payload"] is None
    assert delivery["email_id"] == (receipt or None)


def test_outbox_owner_and_receipt_are_passed_to_atomic_compare_and_set():
    calls = []

    async def execute(command):
        calls.append(command)
        return 0 if command[-1] == "wrong-owner" else 1

    async def run():
        store = recorder(execute)
        assert not await store.release_delivery(date(2026, 11, 30), "wrong-owner")
        assert await store.release_delivery(date(2026, 11, 30), "owner-123")
        assert await store.finish_delivery(date(2026, 11, 30), "owner-123", "email-123")

    asyncio.run(run())
    assert all(command[0] == "EVAL" for command in calls)
    assert calls[0][3].endswith(":lease")
    assert calls[2][3].endswith(":guard") and calls[2][4].endswith(":lease")
    assert calls[2][5:7] == ["owner-123", "email-123"]


def test_cancelled_outbox_request_does_not_clear_or_retry_an_uncertain_claim():
    calls = []

    async def execute(command):
        calls.append(command)
        raise asyncio.CancelledError

    async def run():
        with pytest.raises(asyncio.CancelledError):
            await recorder(execute).prepare_delivery(date(2026, 11, 30), "owner-123", {"text": "weekly report"})

    asyncio.run(run())
    assert len(calls) == 1


@pytest.mark.parametrize("payload", [{}, {"text": "x" * 200001}, {"value": float("nan")}])
def test_outbox_rejects_invalid_or_unbounded_payload_before_storage(payload):
    async def execute(command):
        pytest.fail("Invalid payload must not be stored")

    with pytest.raises(ValueError):
        asyncio.run(recorder(execute).prepare_delivery(date(2026, 11, 30), "owner-123", payload))


def test_outbox_bad_remote_state_fails_closed_without_returning_sensitive_response():
    async def execute(command):
        return ["private unexpected state", "", "", ""]

    with pytest.raises(UsageStoreUnavailable, match="Usage delivery state is unavailable"):
        asyncio.run(recorder(execute).prepare_delivery(date(2026, 11, 30), "owner-123", {"text": "weekly report"}))
