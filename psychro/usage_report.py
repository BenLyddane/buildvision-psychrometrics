"""Weekly aggregate reports and a separate private view of failed tool calls."""
from __future__ import annotations

import hmac
import json
import math
from collections import Counter
from datetime import date, datetime, time, timedelta, timezone
from typing import Callable

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

from .usage_store import (FAILURE_RETENTION_DAYS, FAILURES_PER_DAY, LATENCY_BOUNDS_MS, REPORT_ZONE,
                          RETENTION_DAYS, UpstashUsageRecorder, UsageSnapshot, UsageStoreUnavailable,
                          parse_timestamp, utc_iso)


def reporting_week(now: datetime | None = None, *, current_week: bool = False) -> tuple[date, date]:
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        raise ValueError("Report time requires a timezone.")
    today = now.astimezone(REPORT_ZONE).date()
    monday = today - timedelta(days=today.weekday() + (0 if current_week else 7))
    return monday, monday + timedelta(days=6)


def _category(counts: dict, kind: str) -> dict[str, int]:
    result = {}
    for key, value in counts.items():
        if not key.startswith("["):
            continue
        parts = json.loads(key)
        if parts[0] == kind:
            result[parts[1]] = result.get(parts[1], 0) + value
    return result


def _latency(counts: dict, calls: int) -> dict:
    buckets = _category(counts, "latency")
    if not calls:
        return {"mean_ms": None, "p95_upper_bound_ms": None, "p95_overflow": False}
    threshold, seen = math.ceil(calls * .95), 0
    p95 = None
    for bound in LATENCY_BOUNDS_MS:
        seen += buckets.get(str(bound), 0)
        if seen >= threshold:
            p95 = bound
            break
    return {"mean_ms": round(counts.get("duration_us_sum", 0) / calls / 1000, 3),
            "p95_upper_bound_ms": p95, "p95_overflow": p95 is None,
            "p95_overflow_lower_bound_ms": LATENCY_BOUNDS_MS[-1] if p95 is None else None}


def _period(snapshot: UsageSnapshot, start: date, end: date, now: datetime) -> dict:
    combined = Counter()
    daily = []
    for offset in range(7):
        day = start + timedelta(days=offset)
        counts = snapshot.days.get(day.isoformat(), {})
        combined.update(counts)
        outcomes = _category(counts, "outcome")
        daily.append({"date": day.isoformat(), "tool_calls": counts.get("tool_calls", 0),
                      "successes": outcomes.get("success", 0), "failures": outcomes.get("error", 0),
                      "distinct_sources_estimate": snapshot.daily_sources.get(day.isoformat(), 0),
                      "not_elapsed": day > now.astimezone(REPORT_ZONE).date()})
    calls, outcomes = combined.get("tool_calls", 0), _category(combined, "outcome")
    errors_by_tool = {}
    for key, value in combined.items():
        if key.startswith("["):
            parts = json.loads(key)
            if parts[0] == "tool_outcome" and parts[2] == "error":
                errors_by_tool[parts[1]] = value
    tools = [{"tool": name, "calls": count, "failures": errors_by_tool.get(name, 0)}
             for name, count in sorted(_category(combined, "tool").items(), key=lambda item: (-item[1], item[0]))]
    begun = parse_timestamp(snapshot.coverage_started_at) if snapshot.coverage_started_at else None
    start_at = datetime.combine(start, time.min, REPORT_ZONE)
    end_at = datetime.combine(end + timedelta(days=1), time.min, REPORT_ZONE)
    coverage = "unknown" if begun is None else "none" if begun >= end_at else "partial" if begun > start_at else "full"
    return {"start": start.isoformat(), "end": end.isoformat(), "completed": end_at <= now,
            "coverage": coverage, "tool_calls": calls, "successes": outcomes.get("success", 0),
            "failures": outcomes.get("error", 0),
            "error_rate_percent": round(100 * outcomes.get("error", 0) / calls, 3) if calls else None,
            "instrumented_mcp_requests": combined.get("requests", 0), "methods": _category(combined, "method"),
            "distinct_sources_estimate": snapshot.distinct_sources.get((start.isoformat(), end.isoformat()), 0),
            "unattributed_tool_calls": combined.get("unattributed_tool_calls", 0),
            "clients": _category(combined, "client"), "failure_categories": _category(combined, "error"),
            "latency": _latency(combined, calls), "tools": tools, "days": daily}


async def build_weekly_report(store: UpstashUsageRecorder | None, *, now: datetime | None = None,
                              week_start: date | None = None, current_week: bool = False) -> dict:
    now = now or datetime.now(timezone.utc)
    default_start, _ = reporting_week(now, current_week=current_week)
    start = week_start or default_start
    current_start, _ = reporting_week(now, current_week=True)
    if start.weekday() != 0 or start > current_start or (start == current_start and not current_week):
        raise ValueError("Choose a completed Monday-starting week, or explicitly request current_week.")
    previous, end = start - timedelta(days=7), start + timedelta(days=6)
    if previous < now.astimezone(REPORT_ZONE).date() - timedelta(days=RETENTION_DAYS - 1):
        raise ValueError("The report and comparison week must fit the 90-day retention window.")
    base = {"timezone": str(REPORT_ZONE), "generated_at": utc_iso(now),
            "requested_week": {"start": start.isoformat(), "end": end.isoformat()},
            "status": "unavailable", "report_id": f"mcp-usage:{start.isoformat()}"}
    if store is None:
        return {**base, "message": "Usage storage is not configured. No usage totals are available."}
    try:
        snapshot = await store.snapshot(previous, end, distinct_ranges=[(start, end), (previous, start - timedelta(days=1))])
    except UsageStoreUnavailable:
        return {**base, "message": "Usage storage could not be read. This does not mean there were zero calls."}
    current = _period(snapshot, start, end, now)
    prior = _period(snapshot, previous, start - timedelta(days=1), now)
    delta = current["tool_calls"] - prior["tool_calls"]
    comparable = current["coverage"] == prior["coverage"] == "full" and current["completed"]
    if current["coverage"] in {"none", "unknown"}:
        message = "Collection did not cover this week, or its start is unknown. Missing observations are not evidence of zero usage."
    elif current["coverage"] == "partial":
        message = "Collection began during this week. Counts cover only the observed portion."
    else:
        message = "Recorded tool activity for the reporting week." if current["tool_calls"] else "No tool calls were recorded in this covered week."
    return {**base, "status": "ok" if current["tool_calls"] else "no_data",
            "message": message,
            "coverage_started_at": snapshot.coverage_started_at, "last_recorded_at": snapshot.last_recorded_at,
            "current": current, "previous": prior,
            "comparison": {"comparable_full_weeks": comparable, "tool_calls_change": delta,
                           "tool_calls_change_percent": round(100 * delta / prior["tool_calls"], 2)
                           if comparable and prior["tool_calls"] else None},
            "notes": ["Tool-call totals, errors, clients, latency, and anonymous sources exclude internal checks and MCP discovery requests.",
                      "Instrumented MCP requests include tool calls and observed discovery methods, not initialization or all HTTP transport requests.",
                      "Distinct anonymous sources are HyperLogLog estimates, not people or authenticated users. Source hashes rotate each Monday in America/New_York.",
                      "p95 is a histogram upper bound. Durations above 60 seconds are reported as overflow.",
                      "Coverage records when collection started. Failed telemetry writes can leave gaps; no historical usage is reconstructed."]}


def create_usage_report_router(store: UpstashUsageRecorder | None | Callable[[], UpstashUsageRecorder | None],
                               secret: str | None | Callable[[], str | None]) -> APIRouter:
    router = APIRouter()
    headers = {"Cache-Control": "no-store, private", "Vary": "Authorization"}

    def authenticate(request: Request):
        configured = secret() if callable(secret) else secret
        if not configured:
            raise HTTPException(status_code=404, detail="Not found", headers=headers)
        supplied = request.headers.get("authorization", "")
        if not hmac.compare_digest(supplied.encode("utf-8"), f"Bearer {configured}".encode("utf-8")):
            raise HTTPException(status_code=401, detail="Unauthorized", headers=headers)

    def storage():
        return store() if callable(store) else store

    @router.get("/api/internal/mcp-usage-report/failures", include_in_schema=False)
    async def failure_diagnostics(request: Request):
        authenticate(request)
        today = datetime.now(REPORT_ZONE).date()
        raw_day = request.query_params.get("date", today.isoformat())
        try:
            day = date.fromisoformat(raw_day)
            if day.isoformat() != raw_day or not 0 <= (today - day).days < FAILURE_RETENTION_DAYS:
                raise ValueError
        except ValueError:
            raise HTTPException(status_code=422, headers=headers,
                                detail=f"Choose YYYY-MM-DD within the last {FAILURE_RETENTION_DAYS} New York calendar days.") from None
        active = storage()
        try:
            if active is None:
                raise UsageStoreUnavailable
            records = await active.failures(day)
        except UsageStoreUnavailable:
            return JSONResponse({"status": "unavailable", "message": "Failure diagnostics are unavailable."},
                                status_code=503, headers=headers)
        return JSONResponse({"status": "ok", "date": day.isoformat(), "timezone": str(REPORT_ZONE),
                             "retention_days": FAILURE_RETENTION_DAYS, "limit": FAILURES_PER_DAY,
                             "failures": records}, headers=headers)

    @router.get("/api/internal/mcp-usage-report", include_in_schema=False)
    async def usage_report(request: Request):
        authenticate(request)
        try:
            raw_week = request.query_params.get("week_start")
            raw_current = request.query_params.get("current_week", "false").lower()
            if raw_current not in {"true", "false", "1", "0"}:
                raise ValueError("current_week must be true or false.")
            report = await build_weekly_report(storage(), week_start=date.fromisoformat(raw_week) if raw_week else None,
                                               current_week=raw_current in {"true", "1"})
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc), headers=headers) from None
        return JSONResponse(report, status_code=503 if report["status"] == "unavailable" else 200, headers=headers)

    return router
