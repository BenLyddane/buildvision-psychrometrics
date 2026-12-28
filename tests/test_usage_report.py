"""Weekly calendar, report denominators, and authenticated summary routes."""
import asyncio
import json
import sys
from datetime import date, datetime, timezone

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from psychro import usage_report
from psychro.usage_report import build_weekly_report, create_usage_report_router, reporting_week
from psychro.usage_store import UsageSnapshot, UsageStoreUnavailable, counter_key
from scripts import mcp_usage_report


NOW = datetime(2026, 12, 7, 15, tzinfo=timezone.utc)


class StubStore:
    def __init__(self, days=None, coverage="2026-11-01T00:00:00Z", unavailable=False):
        self.days = days or {}
        self.coverage = coverage
        self.unavailable = unavailable
        self.failure_reads = []

    async def failures(self, day):
        self.failure_reads.append(day)
        if self.unavailable:
            raise UsageStoreUnavailable("private storage exception")
        return self.days.get(day.isoformat(), [])

    async def snapshot(self, start, end, distinct_ranges):
        if self.unavailable:
            raise UsageStoreUnavailable("private storage exception")
        return UsageSnapshot(self.days, {day: 2 for day in self.days},
                             {(a.isoformat(), b.isoformat()): 3 for a, b in distinct_ranges},
                             self.coverage, "2026-12-06T23:00:00Z" if self.days else None)


def counts(calls, failures=0):
    return {"requests": calls + 8, "tool_calls": calls,
            counter_key("method", "tools/call"): calls, counter_key("method", "tools/list"): 8,
            counter_key("tool", "calculate_state"): calls, counter_key("tool_outcome", "calculate_state", "error"): failures,
            counter_key("outcome", "success"): calls - failures, counter_key("outcome", "error"): failures,
            counter_key("error", "tool_error"): failures, counter_key("client", "claude"): calls,
            counter_key("latency", "100"): calls, "duration_us_sum": calls * 50000}


@pytest.mark.parametrize("instant,start,end", [
    ("2026-12-07T04:59:59+00:00", "2026-11-23", "2026-11-29"),
    ("2026-12-07T05:00:00+00:00", "2026-11-30", "2026-12-06"),
    ("2026-03-09T04:00:00+00:00", "2026-03-02", "2026-03-08"),
    ("2026-11-02T05:00:00+00:00", "2026-10-26", "2026-11-01"),
    ("2027-01-04T15:00:00+00:00", "2026-12-28", "2027-01-03"),
])
def test_reports_completed_new_york_calendar_weeks_across_dst_and_year_boundary(instant, start, end):
    assert reporting_week(datetime.fromisoformat(instant)) == (date.fromisoformat(start), date.fromisoformat(end))


def test_weekly_totals_exclude_discovery_from_error_and_latency_denominators():
    store = StubStore({"2026-11-30": counts(20, 2), "2026-12-01": counts(10, 1), "2026-11-23": counts(10)})
    report = asyncio.run(build_weekly_report(store, now=NOW))
    current = report["current"]
    assert report["status"] == "ok"
    assert current["tool_calls"] == 30 and current["instrumented_mcp_requests"] == 46
    assert current["error_rate_percent"] == 10
    assert current["successes"] == 27 and current["failures"] == 3
    assert current["latency"]["mean_ms"] == 50
    assert current["latency"]["p95_upper_bound_ms"] == 100
    assert current["distinct_sources_estimate"] == 3  # Union estimate, not sum of daily counts.
    assert current["clients"] == {"claude": 30}
    assert current["tools"] == [{"tool": "calculate_state", "calls": 30, "failures": 3}]
    assert len(current["days"]) == 7
    assert report["comparison"] == {"comparable_full_weeks": True, "tool_calls_change": 20,
                                     "tool_calls_change_percent": 200}


def test_empty_data_unavailable_storage_and_partial_coverage_are_distinct():
    empty = asyncio.run(build_weekly_report(StubStore(), now=NOW))
    assert empty["status"] == "no_data" and empty["current"]["tool_calls"] == 0
    assert empty["current"]["error_rate_percent"] is None
    assert empty["comparison"]["tool_calls_change_percent"] is None
    for store in (None, StubStore(unavailable=True)):
        missing = asyncio.run(build_weekly_report(store, now=NOW))
        assert missing["status"] == "unavailable" and "current" not in missing
        assert "private storage exception" not in str(missing)
    partial = asyncio.run(build_weekly_report(StubStore({"2026-12-02": counts(3)}, "2026-12-02T10:00:00Z"), now=NOW))
    assert partial["current"]["coverage"] == "partial" and partial["previous"]["coverage"] == "none"
    assert partial["comparison"]["tool_calls_change_percent"] is None
    unknown = asyncio.run(build_weekly_report(StubStore(coverage=None), now=NOW))
    assert unknown["current"]["coverage"] == "unknown"
    assert "not evidence of zero usage" in unknown["message"]


def test_current_week_is_explicit_partial_and_overflow_p95_is_not_a_fabricated_number():
    row = counts(1)
    row[counter_key("latency", "100")] = 0
    row[counter_key("latency", "inf")] = 1
    row["duration_us_sum"] = 120000000
    report = asyncio.run(build_weekly_report(StubStore({"2026-12-07": row}), now=NOW, current_week=True))
    assert report["current"]["completed"] is False
    assert report["current"]["days"][1]["not_elapsed"] is True
    assert report["comparison"]["comparable_full_weeks"] is False
    assert report["current"]["latency"]["p95_upper_bound_ms"] is None
    assert report["current"]["latency"]["p95_overflow_lower_bound_ms"] == 60000


@pytest.mark.parametrize("week", [date(2026, 12, 7), date(2026, 12, 8), date(2026, 1, 5), date(2027, 1, 4)])
def test_completed_week_and_retention_boundaries_are_enforced(week):
    with pytest.raises(ValueError):
        asyncio.run(build_weekly_report(StubStore(), now=NOW, week_start=week))


def client_for(store, secret="test-secret"):
    app = FastAPI()
    app.include_router(create_usage_report_router(lambda: store, lambda: secret))
    return TestClient(app)


def test_report_authentication_precedes_parsing_and_every_response_is_private():
    client = client_for(StubStore())
    for query in ("", "?week_start=not-a-date"):
        response = client.get("/api/internal/mcp-usage-report" + query)
        assert response.status_code == 401
        assert "no-store" in response.headers["cache-control"]
    response = client.get("/api/internal/mcp-usage-report?current_week=true", headers={"Authorization": "Bearer test-secret"})
    assert response.status_code == 200
    assert response.json()["current"]["completed"] is False
    assert response.headers["vary"] == "Authorization"
    assert "no-store" in response.headers["cache-control"]
    assert "/api/internal/mcp-usage-report" not in client.get("/openapi.json").json()["paths"]
    client.close()
    disabled = client_for(None, None)
    assert disabled.get("/api/internal/mcp-usage-report").status_code == 404
    disabled.close()
    unavailable = client_for(None)
    response = unavailable.get("/api/internal/mcp-usage-report", headers={"Authorization": "Bearer test-secret"})
    assert response.status_code == 503 and response.json()["status"] == "unavailable"
    unavailable.close()


def test_manual_ledger_routes_cannot_bypass_cloud_delivery_outbox():
    client = client_for(StubStore())
    headers = {"Authorization": "Bearer test-secret"}
    base = "/api/internal/mcp-usage-report"
    for suffix in ("/claim", "/sent"):
        assert client.post(base + suffix, json={}, headers=headers).status_code == 404
    client.close()


FAILURE_ROUTE = "/api/internal/mcp-usage-report/failures"
AUTH = {"Authorization": "Bearer test-secret"}


def test_failure_authentication_precedes_input_parsing_and_protects_all_responses():
    store = StubStore()
    with client_for(store) as client:
        for headers in ({}, {"Authorization": "Bearer wrong"}):
            response = client.get(FAILURE_ROUTE + "?date=invalid", headers=headers)
            assert response.status_code == 401
            assert "no-store" in response.headers["cache-control"] and response.headers["vary"] == "Authorization"
        assert FAILURE_ROUTE not in client.get("/openapi.json").json()["paths"]
    with client_for(store, secret=None) as client:
        assert client.get(FAILURE_ROUTE, headers=AUTH).status_code == 404
    assert store.failure_reads == []


def test_failure_route_enforces_fourteen_new_york_days_and_defaults_to_today(monkeypatch):
    class FrozenTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2026, 12, 8, 3, tzinfo=timezone.utc).astimezone(tz)

    monkeypatch.setattr(usage_report, "datetime", FrozenTime)
    record = {"event_id": "sample", "timestamp": "2026-12-08T01:00:00Z", "tool": "calculate_state",
              "reason": "invalid_arguments", "arguments": {"state": {"dry_bulb": 75}}, "issues": []}
    store = StubStore({"2026-12-07": [record]})
    with client_for(store) as client:
        response = client.get(FAILURE_ROUTE, headers=AUTH)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store, private" and response.headers["vary"] == "Authorization"
        assert response.json() == {"status": "ok", "date": "2026-12-07", "timezone": "America/New_York",
                                   "retention_days": 14, "limit": 100, "failures": [record]}
        oldest = client.get(FAILURE_ROUTE + "?date=2026-11-24", headers=AUTH)
        assert oldest.status_code == 200 and oldest.json()["failures"] == []
        for day in ("2026-11-23", "2026-12-08", "2026-12-00", "20261207", "", "invalid"):
            error = client.get(FAILURE_ROUTE, params={"date": day}, headers=AUTH)
            assert error.status_code == 422 and "no-store" in error.headers["cache-control"]
    assert store.failure_reads == [date(2026, 12, 7), date(2026, 11, 24)]


def test_failure_route_distinguishes_unavailable_storage_from_an_empty_archive():
    for store in (None, StubStore(unavailable=True)):
        with client_for(store) as client:
            response = client.get(FAILURE_ROUTE, headers=AUTH)
            assert response.status_code == 503 and response.json()["status"] == "unavailable"
            assert "no-store" in response.headers["cache-control"]
            assert "private storage exception" not in response.text and "failures" not in response.json()


def test_private_report_cli_selects_failure_route_without_leaking_credentials(monkeypatch, capsys):
    monkeypatch.setattr(mcp_usage_report, "dotenv_values", lambda path: {})
    monkeypatch.setenv("USAGE_REPORT_SECRET", "test-secret")
    monkeypatch.setattr(sys, "argv", ["mcp_usage_report.py", "--failures", "2026-12-07"])

    def get(client, url, *, params, headers):
        assert url == mcp_usage_report.REPORT_URL + "/failures"
        assert params == {"date": "2026-12-07"} and headers["Authorization"] == AUTH["Authorization"]
        return httpx.Response(200, json={"failures": []})

    monkeypatch.setattr(httpx.Client, "get", get)
    assert mcp_usage_report.main() == 0
    assert json.loads(capsys.readouterr().out) == {"failures": []}
    monkeypatch.setattr(sys, "argv", [*sys.argv, "--current-week"])
    with pytest.raises(SystemExit) as error:
        mcp_usage_report.main()
    assert error.value.code == 2
