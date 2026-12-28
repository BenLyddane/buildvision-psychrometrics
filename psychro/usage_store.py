"""Atomic MCP usage aggregates and short-lived failure diagnostics in Upstash Redis."""
from __future__ import annotations

import json
import math
import os
import re
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from typing import TYPE_CHECKING, Awaitable, Callable
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

import httpx

if TYPE_CHECKING:
    from .usage import UsageEvent

REPORT_ZONE = ZoneInfo("America/New_York")
RETENTION_DAYS = 90
FAILURE_RETENTION_DAYS = 14
FAILURES_PER_DAY = 100
FAILURE_MAX_BYTES = 8192
LATENCY_BOUNDS_MS = (10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000, 60000)

# All keys are declared for Upstash routing. Preflight types and the HLL before
# writes, so an incompatible key cannot leave a partially applied event.
RECORD_SCRIPT = """
local expected = {'hash', 'string', 'set', 'string', 'string'}
for i = 1, #expected do
  local kind = redis.call('TYPE', KEYS[i]).ok
  if kind ~= 'none' and kind ~= expected[i] then return redis.error_reply('Invalid usage key type') end
end
redis.call('PFCOUNT', KEYS[2])
if redis.call('SISMEMBER', KEYS[3], ARGV[1]) == 1 then return 0 end
local fields = cjson.decode(ARGV[5])
for field, amount in pairs(fields) do
  local existing = redis.call('HGET', KEYS[1], field)
  if existing and not tonumber(existing) then return redis.error_reply('Invalid usage counter') end
end
redis.call('SADD', KEYS[3], ARGV[1])
for field, amount in pairs(fields) do redis.call('HINCRBY', KEYS[1], field, amount) end
if ARGV[4] ~= '' then redis.call('PFADD', KEYS[2], ARGV[4]) end
for i = 1, 3 do redis.call('EXPIREAT', KEYS[i], ARGV[2]) end
redis.call('SET', KEYS[4], ARGV[3], 'NX')
local latest = redis.call('GET', KEYS[5])
if not latest or latest < ARGV[3] then redis.call('SET', KEYS[5], ARGV[3]) end
-- An optional diagnostic shares the aggregate's dedupe check. Keep storage
-- errors local to this list and undo the insert if its bounds cannot be set.
if KEYS[6] and type(redis.pcall('LPUSH', KEYS[6], ARGV[6])) == 'number' then
  if redis.pcall('EXPIREAT', KEYS[6], ARGV[7]) ~= 1 or redis.pcall('LTRIM', KEYS[6], 0, ARGV[8]).err then
    redis.pcall('LPOP', KEYS[6])
  end
end
return 1
"""

SNAPSHOT_SCRIPT = """
local days = tonumber(ARGV[1])
local result = {redis.call('GET', KEYS[1]) or '', redis.call('GET', KEYS[2]) or '', {}, {}, {}}
for i = 1, days do
  result[3][i] = redis.call('HGETALL', KEYS[2 + i])
  result[4][i] = redis.call('PFCOUNT', KEYS[2 + days + i])
end
local ranges = cjson.decode(ARGV[2])
for index, range in ipairs(ranges) do
  local sources = {}
  for i = range[1], range[2] do sources[#sources + 1] = KEYS[2 + days + i] end
  result[5][index] = redis.call('PFCOUNT', unpack(sources))
end
return result
"""

# The small guard is permanent. Email content expires, but losing the payload
# must never turn an old ambiguous attempt into a fresh, eligible delivery.
PREPARE_DELIVERY_SCRIPT = """
local expected = {'hash', 'string', 'string'}
for i = 1, #KEYS do
  local kind = redis.call('TYPE', KEYS[i]).ok
  if kind ~= 'none' and kind ~= expected[i] then return redis.error_reply('Invalid delivery key type') end
end
local first = redis.call('HGET', KEYS[1], 'first_attempt_at') or ''
local status = redis.call('HGET', KEYS[1], 'status')
local receipt = redis.call('HGET', KEYS[1], 'email_id') or ''
if status == 'sent' then return {'sent', first, '', receipt} end
if status == 'reconcile' then return {'reconcile', first, '', receipt} end
if not status then
  first = ARGV[2]
  redis.call('HSET', KEYS[1], 'status', 'pending', 'first_attempt_at', first, 'first_attempt_unix', ARGV[3])
  redis.call('SET', KEYS[2], ARGV[4], 'EX', ARGV[7])
end
local epoch = tonumber(redis.call('HGET', KEYS[1], 'first_attempt_unix'))
local payload = redis.call('GET', KEYS[2])
if not epoch or not payload or tonumber(ARGV[3]) - epoch >= tonumber(ARGV[6]) then
  redis.call('HSET', KEYS[1], 'status', 'reconcile')
  return {'reconcile', first, '', receipt}
end
if not redis.call('SET', KEYS[3], ARGV[1], 'NX', 'EX', ARGV[5]) then
  return {'busy', first, '', receipt}
end
redis.call('HINCRBY', KEYS[1], 'attempts', 1)
return {'claimed', first, payload, receipt}
"""

FINISH_DELIVERY_SCRIPT = """
if redis.call('HGET', KEYS[1], 'status') == 'sent' then
  if redis.call('HGET', KEYS[1], 'email_id') == ARGV[2] and redis.call('HGET', KEYS[1], 'receipt_owner') == ARGV[1] then return 1 end
  return 0
end
if redis.call('GET', KEYS[2]) ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[1], 'status', 'sent', 'email_id', ARGV[2], 'receipt_owner', ARGV[1], 'sent_at', ARGV[3])
redis.call('DEL', KEYS[2])
return 1
"""

RELEASE_DELIVERY_SCRIPT = """
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('DEL', KEYS[1])
return 1
"""


class UsageStoreUnavailable(RuntimeError):
    """Safe public error; never contains credentials or a Redis response."""


def utc_iso(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def parse_timestamp(value: str) -> datetime:
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("Usage timestamps require a timezone.")
    return parsed.astimezone(timezone.utc)


def counter_key(kind: str, *parts: str) -> str:
    return json.dumps([kind, *parts], separators=(",", ":"), ensure_ascii=True)


def _failure_record(event: UsageEvent, stamp: datetime) -> str | None:
    """Bound the handler's sanitized fields separately from the aggregate write."""
    diagnostic = event.diagnostic
    if not isinstance(diagnostic, dict) or not diagnostic:
        return None
    record = {"timestamp": utc_iso(stamp), "event_id": event.event_id,
              "tool": event.tool or "unknown", "reason": event.error_kind or "unspecified",
              "arguments": diagnostic.get("arguments", {}), "issues": diagnostic.get("issues", [])}
    if diagnostic.get("truncated") is True:
        record["truncated"] = True
    try:
        if isinstance(record["arguments"], dict) and isinstance(record["issues"], list):
            encoded = json.dumps(record, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
            if len(encoded.encode("utf-8")) <= FAILURE_MAX_BYTES:
                return encoded
    except (TypeError, ValueError, RecursionError, OverflowError):
        pass
    # Never return partial JSON or block the aggregate on a malformed diagnostic.
    return json.dumps({**record, "arguments": {}, "issues": [], "truncated": True}, separators=(",", ":"))


@dataclass(frozen=True)
class UsageSnapshot:
    days: dict[str, dict[str, int]]
    daily_sources: dict[str, int]
    distinct_sources: dict[tuple[str, str], int]
    coverage_started_at: str | None
    last_recorded_at: str | None


class UpstashUsageRecorder:
    """One EVAL per event; retries of the same event ID never add twice."""

    def __init__(self, url: str, token: str, *, prefix: str = "psychro:usage:v1:{mcp-usage}",
                 execute: Callable[[list], Awaitable[object]] | None = None,
                 now: Callable[[], datetime] | None = None):
        parsed = urlsplit(url)
        if parsed.scheme != "https" or not parsed.netloc or parsed.username or parsed.query or parsed.fragment:
            raise ValueError("Usage storage requires an HTTPS REST endpoint.")
        if not token or not re.fullmatch(r"[A-Za-z0-9:{}_-]{1,120}", prefix):
            raise ValueError("Usage storage configuration is invalid.")
        self._url, self._token, self.prefix = url.rstrip("/"), token, prefix
        self._execute_override, self._client = execute, None
        self._now = now or (lambda: datetime.now(timezone.utc))

    @classmethod
    def from_env(cls) -> UpstashUsageRecorder | None:
        url = os.getenv("UPSTASH_REDIS_REST_URL") or os.getenv("KV_REST_API_URL")
        token = os.getenv("UPSTASH_REDIS_REST_TOKEN") or os.getenv("KV_REST_API_TOKEN")
        if not url or not token:
            return None
        return cls(url, token)

    async def execute(self, command: list):
        if self._execute_override is not None:
            return await self._execute_override(command)
        try:
            if self._client is None:
                self._client = httpx.AsyncClient(timeout=.6, follow_redirects=False)
            response = await self._client.post(self._url, json=command,
                                               headers={"Authorization": f"Bearer {self._token}"})
            response.raise_for_status()
            body = response.json()
            if not isinstance(body, dict) or "error" in body or "result" not in body:
                raise UsageStoreUnavailable("Usage storage is unavailable.")
            return body["result"]
        except (httpx.HTTPError, ValueError, TypeError):
            raise UsageStoreUnavailable("Usage storage is unavailable.") from None

    async def aclose(self):
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def mark_started(self, timestamp: datetime | None = None):
        """Call when production instrumentation starts, even before its first call."""
        await self.execute(["SET", f"{self.prefix}:coverage", utc_iso(timestamp or self._now()), "NX"])

    async def record(self, event: UsageEvent) -> None:
        if event.internal:
            return
        stamp = parse_timestamp(event.timestamp)
        day = stamp.astimezone(REPORT_ZONE).date()
        today = self._now().astimezone(REPORT_ZONE).date()
        if day < today - timedelta(days=RETENTION_DAYS - 1) or stamp > self._now() + timedelta(minutes=5):
            raise ValueError("Usage event timestamp is outside the retention window.")
        if event.channel != "mcp" or event.outcome not in {"success", "error"}:
            raise ValueError("Unsupported usage event.")
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", event.event_id):
            raise ValueError("Invalid usage event identifier.")
        if not math.isfinite(event.duration_ms) or event.duration_ms < 0:
            raise ValueError("Usage duration must be nonnegative and finite.")
        for label in (event.method, event.tool, event.error_kind, event.client_family):
            if label is not None and (not isinstance(label, str) or not re.fullmatch(r"[A-Za-z0-9_./-]{1,80}", label)):
                raise ValueError("Usage categories must be bounded identifiers.")
        source = event.source_hash or ""
        if source and not re.fullmatch(r"[a-fA-F0-9]{16,128}", source):
            raise ValueError("Usage source must be an anonymous hash.")
        monday = day - timedelta(days=day.weekday())
        if source and event.source_week != monday.isoformat():
            raise ValueError("Usage source hash must use the reporting week.")
        fields = {"requests": 1, counter_key("method", event.method): 1,
                  counter_key("request_outcome", event.outcome): 1}
        if event.method == "tools/call":
            tool = event.tool or "unknown"
            bucket = next((str(bound) for bound in LATENCY_BOUNDS_MS if event.duration_ms <= bound), "inf")
            fields.update({"tool_calls": 1, counter_key("tool", tool): 1,
                           counter_key("tool_outcome", tool, event.outcome): 1,
                           counter_key("outcome", event.outcome): 1,
                           counter_key("client", event.client_family): 1,
                           counter_key("latency", bucket): 1,
                           "duration_us_sum": round(event.duration_ms * 1000)})
            if event.outcome == "error":
                fields[counter_key("error", event.error_kind or "unspecified")] = 1
            if not source:
                fields["unattributed_tool_calls"] = 1
        else:
            source = ""  # Distinct sources describe tool use, not discovery traffic.
        expiry = int(datetime.combine(day + timedelta(days=RETENTION_DAYS), time.min, REPORT_ZONE).timestamp())
        day_key = f"{self.prefix}:day:{day.isoformat()}"
        keys = [day_key, day_key + ":sources", day_key + ":seen", f"{self.prefix}:coverage", f"{self.prefix}:latest"]
        args = [event.event_id, expiry, utc_iso(stamp), source, json.dumps(fields, separators=(",", ":"))]
        if (event.method == "tools/call" and event.outcome == "error"
                and 0 <= (today - day).days < FAILURE_RETENTION_DAYS):
            diagnostic = _failure_record(event, stamp)
            if diagnostic is not None:
                expires = datetime.combine(day + timedelta(days=FAILURE_RETENTION_DAYS), time.min, REPORT_ZONE)
                keys.append(day_key + ":failures")
                args.extend([diagnostic, int(expires.timestamp()), FAILURES_PER_DAY - 1])
        await self.execute(["EVAL", RECORD_SCRIPT, len(keys), *keys, *args])

    async def failures(self, day: date) -> list[dict]:
        """Read one bounded local day, newest writes first."""
        key = f"{self.prefix}:day:{day.isoformat()}:failures"
        raw = await self.execute(["LRANGE", key, 0, FAILURES_PER_DAY - 1])
        try:
            if not isinstance(raw, list) or len(raw) > FAILURES_PER_DAY:
                raise ValueError
            records = []
            for row in raw:
                if not isinstance(row, str) or len(row.encode("utf-8")) > FAILURE_MAX_BYTES:
                    raise ValueError
                record = json.loads(row)
                if (not isinstance(record, dict)
                        or record.keys() - {"truncated"} != {"timestamp", "event_id", "tool", "reason", "arguments", "issues"}
                        or not isinstance(record["arguments"], dict) or not isinstance(record["issues"], list)):
                    raise ValueError
                records.append(record)
            # Reject malformed stored numbers or Unicode before the HTTP response.
            json.dumps(records, ensure_ascii=False, allow_nan=False).encode("utf-8")
            return records
        except (ValueError, TypeError, RecursionError):
            raise UsageStoreUnavailable("Failure diagnostics are unavailable.") from None

    async def snapshot(self, start: date, end: date, *, distinct_ranges: list[tuple[date, date]] | None = None) -> UsageSnapshot:
        if not 0 <= (end - start).days <= 30:
            raise ValueError("Usage snapshots support one to 31 days.")
        days = [start + timedelta(days=i) for i in range((end - start).days + 1)]
        ranges = distinct_ranges or [(start, end)]
        if any(a < start or b > end or a > b for a, b in ranges):
            raise ValueError("Distinct-source ranges must fit the snapshot.")
        keys = [f"{self.prefix}:coverage", f"{self.prefix}:latest"]
        keys += [f"{self.prefix}:day:{day.isoformat()}" for day in days]
        keys += [f"{self.prefix}:day:{day.isoformat()}:sources" for day in days]
        bounds = [[(a - start).days + 1, (b - start).days + 1] for a, b in ranges]
        raw = await self.execute(["EVAL", SNAPSHOT_SCRIPT, len(keys), *keys, len(days), json.dumps(bounds)])
        try:
            counts = {day.isoformat(): {str(field): int(value) for field, value in zip(raw[2][i][::2], raw[2][i][1::2])}
                      for i, day in enumerate(days)}
            return UsageSnapshot(counts, {day.isoformat(): int(raw[3][i]) for i, day in enumerate(days)},
                                 {(a.isoformat(), b.isoformat()): int(raw[4][i]) for i, (a, b) in enumerate(ranges)},
                                 raw[0] or None, raw[1] or None)
        except (ValueError, TypeError, IndexError, KeyError):
            raise UsageStoreUnavailable("Usage storage returned an invalid summary.") from None

    def _delivery_keys(self, week_start: date) -> list[str]:
        if week_start.weekday() != 0:
            raise ValueError("Delivery weeks begin on Monday.")
        base = f"{self.prefix}:delivery:{week_start.isoformat()}"
        return [base + ":guard", base + ":payload", base + ":lease"]

    async def prepare_delivery(self, week_start: date, owner: str, payload: dict,
                               now: datetime | None = None) -> dict:
        """Freeze the first email and lease a send within its 23-hour retry window.

        A pending guard is deliberately never cleared on send failure. After the
        safe provider-idempotency window, only manual reconciliation is allowed.
        """
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", owner) or not isinstance(payload, dict) or not payload:
            raise ValueError("Invalid delivery owner or payload.")
        encoded = json.dumps(payload, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
        if len(encoded.encode("utf-8")) > 200_000:
            raise ValueError("Delivery payload exceeds the allowed size.")
        instant = now or self._now()
        if instant.tzinfo is None:
            raise ValueError("Delivery timestamps require a timezone.")
        keys = self._delivery_keys(week_start)
        raw = await self.execute(["EVAL", PREPARE_DELIVERY_SCRIPT, 3, *keys, owner, utc_iso(instant),
                                  int(instant.timestamp()), encoded, 300, 23 * 3600, RETENTION_DAYS * 86400])
        try:
            status, first, saved, receipt = raw
            if status not in {"claimed", "busy", "sent", "reconcile"}:
                raise ValueError("Unknown delivery state.")
            frozen = json.loads(saved) if saved else None
            if status == "claimed" and not isinstance(frozen, dict):
                raise ValueError("Missing delivery payload.")
            return {"status": status, "payload": frozen, "first_attempt_at": first or None, "email_id": receipt or None}
        except (ValueError, TypeError):
            raise UsageStoreUnavailable("Usage delivery state is unavailable.") from None

    async def finish_delivery(self, week_start: date, owner: str, email_id: str) -> bool:
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", owner) or not re.fullmatch(r"[A-Za-z0-9_-]{1,120}", email_id):
            raise ValueError("Invalid delivery receipt.")
        guard, _, lease = self._delivery_keys(week_start)
        return bool(await self.execute(["EVAL", FINISH_DELIVERY_SCRIPT, 2, guard, lease, owner, email_id,
                                       utc_iso(self._now())]))

    async def release_delivery(self, week_start: date, owner: str, *, ambiguous: bool = True) -> bool:
        """Release only this owner's lease; retain pending status and first payload."""
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", owner):
            raise ValueError("Invalid delivery owner.")
        lease = self._delivery_keys(week_start)[2]
        return bool(await self.execute(["EVAL", RELEASE_DELIVERY_SCRIPT, 1, lease, owner]))
