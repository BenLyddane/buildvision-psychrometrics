"""Cloud-scheduled weekly MCP reports with a durable, idempotent email outbox.

Resend retains idempotency keys for 24 hours. The store limits automatic retries
to 23 hours and requires reconciliation after that window, including when an
email was accepted but its receipt could not be saved.
https://resend.com/docs/dashboard/emails/idempotency-keys
"""
from __future__ import annotations

import hmac
import html
import logging
import os
import re
from collections import Counter
from datetime import date, datetime, timezone
from typing import Callable
from uuid import uuid4

import anyio
import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

from .usage_report import build_weekly_report, reporting_week
from .usage_store import REPORT_ZONE, UpstashUsageRecorder, UsageStoreUnavailable, parse_timestamp

RECIPIENT = "ben@buildvision.io"
DEFAULT_FROM = "BuildVision Psychrometrics <reports@benlyddane.com>"
SEND_URL = "https://api.resend.com/emails"
SEND_TIMEOUT_SECONDS = 12
FAILURE_LABELS = {
    "invalid_arguments": "Invalid tool arguments",
    "calculation_rejected": "Rejected calculations",
    "unknown_tool": "Unknown tools",
    "output_error": "Invalid tool output",
    "internal_error": "Internal errors",
    "tool_error": "Unclassified tool errors",
}
logger = logging.getLogger("buildvision.psychrometrics.usage_delivery")


def delivery_window(now: datetime) -> bool:
    """The UTC cron runs three times; New York decides the first eligible run."""
    if now.tzinfo is None:
        raise ValueError("Delivery time requires a timezone.")
    local = now.astimezone(REPORT_ZONE)
    return local.weekday() == 0 and local.hour >= 9


def render_report_email(report: dict, sender: str = DEFAULT_FROM) -> dict:
    """Only aggregate counts enter the email, with explicit coverage limitations."""
    current = report["current"]
    uncovered = current["coverage"] in {"none", "unknown"}
    start, end = date.fromisoformat(current["start"]), date.fromisoformat(current["end"])
    period = f"{start:%b} {start.day} to {end:%b} {end.day}, {end.year}"
    error_rate = current["error_rate_percent"]
    latency = current["latency"]
    latency_text = "No latency observations."
    if latency["mean_ms"] is not None:
        p95 = (f"over {latency['p95_overflow_lower_bound_ms']:,} ms" if latency["p95_overflow"]
               else f"at most {latency['p95_upper_bound_ms']:,} ms")
        latency_text = f"Average tool-call time: {latency['mean_ms']:g} ms. 95th percentile: {p95}."
    comparison = report["comparison"]
    change_text = "Week-over-week comparison is unavailable until both weeks have full collection coverage."
    if comparison["comparable_full_weeks"]:
        delta = comparison["tool_calls_change"]
        percent = comparison["tool_calls_change_percent"]
        change_text = f"{delta:+,} calls compared with the previous week"
        change_text += f" ({percent:+g}%)." if percent is not None else "."
    metrics = [
        ("Recorded tool calls", f"{current['tool_calls']:,}"),
        ("Successful calls", f"{current['successes']:,}"),
        ("Failed calls", f"{current['failures']:,}"),
        ("Error rate", f"{error_rate:g}%" if error_rate is not None else "No calls recorded"),
        ("Estimated anonymous sources", f"{current['distinct_sources_estimate']:,}"),
    ]
    if uncovered:
        metrics = [(name, "Unavailable") for name, _ in metrics]
    # Never include raw category names in email, even for new or legacy counters.
    failure_counts = Counter()
    if not uncovered:
        for category, count in current["failure_categories"].items():
            failure_counts[FAILURE_LABELS.get(category, "Other")] += count
    failure_rows = [(label, f"{count:,}") for label, count in failure_counts.most_common() if count]
    tools = [(row["tool"], str(row["calls"]), str(row["failures"])) for row in current["tools"]]
    clients = sorted(current["clients"].items(), key=lambda item: (-item[1], item[0]))
    days = [(row["date"], str(row["tool_calls"]), str(row["failures"])) for row in current["days"]]
    if uncovered:
        days = [(day, "Unavailable", "Unavailable") for day, _, _ in days]
    discovery = sum(count for method, count in current["methods"].items() if method != "tools/call")
    coverage_text = report["message"]
    if uncovered:
        coverage_text = "Historical usage is unavailable for this week. Collection did not cover it, or its start is unknown. Missing observations do not mean there were zero calls."
    if report.get("coverage_started_at"):
        beginning = parse_timestamp(report["coverage_started_at"]).astimezone(REPORT_ZONE)
        coverage_text += f" Collection started {beginning:%b} {beginning.day}, {beginning.year} at {beginning:%H:%M %Z}."
    notes = [coverage_text, change_text, latency_text,
             "Discovery counts are unavailable for this week." if uncovered else f"Discovery requests: {discovery:,}, excluded from tool-call totals.",
             "Anonymous sources are approximate network/client combinations, not people or authenticated users. Shared networks can combine callers; one caller can appear as several sources.",
             "Source attribution is unavailable for this week." if uncovered else f"Calls without source attribution: {current['unattributed_tool_calls']:,}.",
             "Internal checks are excluded. Tool arguments, results and raw IP addresses are not stored in usage reports. Collection failures can leave gaps."]
    text = ["BuildVision Psychrometrics", f"Weekly MCP usage: {period}", "America/New_York calendar week", ""]
    text.extend(f"{name}: {value}" for name, value in metrics)
    if failure_rows:
        text.extend(["", "Failed calls by reason"])
        text.extend(f"{label}: {count}" for label, count in failure_rows)
    text.extend(["", *notes, "", "Tools (calls, failures)"])
    text.extend(f"{name}: {calls}, {failures}" for name, calls, failures in tools)
    empty_tools = "Historical usage is unavailable for this week." if uncovered else "No tool calls were recorded."
    empty_clients = "Client families are unavailable for this week." if uncovered else "No client families were recorded."
    if not tools:
        text.append(empty_tools)
    text.extend(["", "Client families"])
    text.extend(f"{name}: {count}" for name, count in clients)
    if not clients:
        text.append(empty_clients)
    text.extend(["", "Daily activity (calls, failures)"])
    text.extend(f"{day}: {calls}, {failures}" for day, calls, failures in days)

    def table(headings, rows):
        head = "".join(f'<th style="padding:9px 12px;text-align:left;border-bottom:1px solid #dce1ea">{html.escape(str(cell))}</th>' for cell in headings)
        body = "".join("<tr>" + "".join(f'<td style="padding:8px 12px;border-bottom:1px solid #edf0f5">{html.escape(str(cell))}</td>' for cell in row) + "</tr>" for row in rows)
        return f'<table style="border-collapse:collapse;width:100%;font-size:14px"><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table>'

    body = [f'<h1 style="margin:0 0 6px;font-size:25px">Weekly MCP usage</h1><p style="margin:0 0 22px;color:#607087">{html.escape(period)} · America/New_York</p>',
            table(("Metric", "Total"), metrics),
            ('<h2 style="font-size:18px;margin-top:24px">Failed calls by reason</h2>' +
             table(("Reason", "Calls"), failure_rows)) if failure_rows else "",
            '<div style="margin:20px 0;padding:14px 16px;background:#f5f6fc;border-radius:8px">' +
            "".join(f'<p style="margin:5px 0">{html.escape(note)}</p>' for note in notes[:3]) + "</div>",
            '<h2 style="font-size:18px;margin-top:24px">Tools</h2>',
            table(("Tool", "Calls", "Failures"), tools) if tools else f"<p>{empty_tools}</p>",
            '<h2 style="font-size:18px;margin-top:24px">Client families</h2>',
            table(("Family", "Calls"), clients) if clients else f"<p>{empty_clients}</p>",
            '<h2 style="font-size:18px;margin-top:24px">Daily activity</h2>', table(("Date", "Calls", "Failures"), days),
            '<div style="margin-top:24px;color:#607087;font-size:12px">' + "".join(f"<p>{html.escape(note)}</p>" for note in notes[3:]) + "</div>"]
    document = '<!doctype html><html><body style="margin:0;background:#f5f6fa;color:#253248;font-family:Arial,sans-serif"><div style="max-width:680px;margin:24px auto;padding:28px;background:white;border:1px solid #e3e7ef;border-radius:12px"><p style="color:#4934db;font-size:12px;font-weight:700;letter-spacing:1px;margin:0 0 16px">BUILDVISION PSYCHROMETRICS</p>' + "".join(body) + "</div></body></html>"
    return {"from": sender, "to": [RECIPIENT], "subject": f"BuildVision MCP usage: {period}",
            "text": "\n".join(text), "html": document}


async def send_weekly_report(store: UpstashUsageRecorder | None, *, now: datetime | None = None,
                             api_key: str | None = None, sender: str | None = None,
                             client: httpx.AsyncClient | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    if not delivery_window(now):
        return {"status": "skipped", "reason": "outside_delivery_window"}
    week, _ = reporting_week(now)
    report_id = f"mcp-usage:{week.isoformat()}"
    base = {"report_id": report_id}
    api_key = api_key if api_key is not None else os.getenv("RESEND_API_KEY")
    sender = sender if sender is not None else os.getenv("USAGE_REPORT_FROM", DEFAULT_FROM)
    if store is None or not api_key or not sender:
        return {**base, "status": "unavailable", "reason": "delivery_not_configured"}
    report = await build_weekly_report(store, now=now)
    if report["status"] == "unavailable":
        return {**base, "status": "unavailable", "reason": "usage_storage_unavailable"}
    coverage = report["current"]["coverage"]
    if coverage == "none":
        return {**base, "status": "skipped", "reason": "week_predates_collection"}
    if coverage == "unknown":
        return {**base, "status": "unavailable", "reason": "collection_coverage_unknown"}
    owner = uuid4().hex
    try:
        claim = await store.prepare_delivery(week, owner, render_report_email(report, sender), now=now)
    except UsageStoreUnavailable:
        return {**base, "status": "unavailable", "reason": "delivery_ledger_unavailable"}
    if claim["status"] != "claimed":
        return {**base, "status": claim["status"]}
    payload = claim["payload"]
    # Never allow a persisted or operator-edited outbox to change the recipient.
    if not isinstance(payload, dict) or payload.get("to") != [RECIPIENT]:
        return {**base, "status": "reconcile", "reason": "invalid_delivery_payload"}

    async def submit(active):
        with anyio.fail_after(SEND_TIMEOUT_SECONDS):
            response = await active.post(SEND_URL, json=payload,
                                         headers={"Authorization": f"Bearer {api_key}", "Idempotency-Key": report_id})
            response.raise_for_status()
            receipt = response.json()
            email_id = receipt.get("id") if isinstance(receipt, dict) else None
            if not isinstance(email_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,120}", email_id):
                raise ValueError("Invalid email receipt.")
            return email_id

    try:
        if client is None:
            async with httpx.AsyncClient(timeout=8, follow_redirects=False) as active:
                email_id = await submit(active)
        else:
            email_id = await submit(client)
    except (httpx.HTTPError, TimeoutError, ValueError):
        logger.warning("usage_email_attempt_unconfirmed")
        try:
            await store.release_delivery(week, owner)
        except UsageStoreUnavailable:
            pass  # The short lease expires, but the durable pending guard remains.
        return {**base, "status": "retry_pending", "reason": "email_attempt_unconfirmed"}
    try:
        saved = await store.finish_delivery(week, owner, email_id)
    except UsageStoreUnavailable:
        saved = False
    if not saved:
        logger.warning("usage_email_receipt_pending")
        return {**base, "status": "receipt_pending", "reason": "delivery_receipt_unconfirmed"}
    return {**base, "status": "sent", "email_id": email_id}


def create_usage_delivery_router(store: UpstashUsageRecorder | None | Callable[[], UpstashUsageRecorder | None],
                                 secret: str | None | Callable[[], str | None], *,
                                 now: Callable[[], datetime] | None = None,
                                 client: httpx.AsyncClient | None = None) -> APIRouter:
    router = APIRouter()
    headers = {"Cache-Control": "no-store, private", "Vary": "Authorization"}

    @router.get("/api/internal/mcp-usage-report/send", include_in_schema=False)
    async def deliver(request: Request):
        configured = secret() if callable(secret) else secret
        if not configured:
            raise HTTPException(status_code=404, detail="Not found", headers=headers)
        supplied = request.headers.get("authorization", "")
        if not hmac.compare_digest(supplied.encode(), f"Bearer {configured}".encode()):
            raise HTTPException(status_code=401, detail="Unauthorized", headers=headers)
        result = await send_weekly_report(store() if callable(store) else store,
                                          now=now() if now else None, client=client)
        failed = result["status"] in {"unavailable", "retry_pending", "receipt_pending", "reconcile"}
        return JSONResponse(result, status_code=503 if failed else 200, headers=headers)

    return router
