# MCP usage reporting

Production MCP tool use is summarized in a dedicated Upstash Redis store. The repository schedules and sends the weekly report through Vercel and Resend, without a desktop automation. The email goes to `ben@buildvision.io` and covers the previous completed Monday through Sunday in `America/New_York`, with a separate comparison week.

## Configuration and application integration

Set these secrets only in the production deployment:

- `USAGE_ENABLED=true` and `VERCEL_ENV=production` enable collection.
- `USAGE_SECRET` is a random HMAC secret for anonymous weekly source hashes.
- `USAGE_INTERNAL_TOKEN` marks authorized smoke checks through `X-Psychro-Internal-Usage`. Internal events do not enter report totals.
- `USAGE_REPORT_SECRET` protects the read-only report route with `Authorization: Bearer ...`.
- `CRON_SECRET` protects the cloud send endpoint. Vercel sends it as a Bearer token.
- `RESEND_API_KEY` authorizes sending the weekly email.
- `USAGE_REPORT_FROM` optionally selects the verified sender. The default is `BuildVision Psychrometrics <reports@benlyddane.com>`; the recipient remains fixed.
- `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` configure Redis. The Vercel integration aliases `KV_REST_API_URL` and `KV_REST_API_TOKEN` are also accepted.

`UpstashUsageRecorder.from_env()` returns the store, or `None` if configuration is missing. At startup, call `await store.mark_started()` independently of the first tool call, then `configure_recorder(store)`. Close its pooled HTTP client with `await store.aclose()` at shutdown. The router accepts store and secret getters so startup-created state can be resolved on each request:

```python
app.include_router(create_usage_report_router(
    lambda: getattr(app.state, "usage_store", None),
    lambda: os.getenv("USAGE_REPORT_SECRET") if usage_enabled() else None,
))
```

The recorder uses one cancellable HTTP request with a 600 ms client timeout. The instrumentation wrapper applies a 750 ms overall deadline. Collection failures are logged without request details or secret-bearing exception text and do not fail the user's calculation. Failed writes can leave gaps; reports do not claim complete historical reconstruction.

## What is counted

Tool-call totals, success/error outcomes, failure categories, tool ranking, client families, latency, and anonymous source estimates refer only to `tools/call`. Instrumented discovery methods are counted separately. `instrumented_mcp_requests` is the sum of those instrumented methods; it does not include initialization or all HTTP traffic.

The recorder receives a bounded `UsageEvent` from the MCP handler. It stores daily aggregate counters and a daily set of random event IDs for deduplication. Successful calls and discovery requests have no argument log. Weekly emails include aggregate failure categories, with no individual arguments or results.

## Debug a failed tool call

Search the project's Vercel runtime logs for `mcp_tool_failure`. Each warning includes the registered tool, random event ID, reason, bounded issues and selected calculation arguments. Use the deployment on the log entry when matching a source file and line. HTTP 200 can carry an MCP `isError` result. GET and HEAD return 405 deliberately because the service does not open standalone streams.

Search for `mcp_request_rejected` to diagnose malformed JSON, duplicate fields, and misplaced query or JSON-RPC parameters. These requests stop before tool dispatch. Only a reason code and, when available, recognized field names are logged. These entries stay out of the tool archive and call counts. Send calculation fields inside `params.arguments`.

The production recorder also keeps the last 100 failed tool calls per New York calendar day for 14 calendar days, including today. To read one day with the existing report credential, run `python scripts/mcp_usage_report.py --failures YYYY-MM-DD`. The underlying Bearer-protected route is `GET /api/internal/mcp-usage-report/failures?date=YYYY-MM-DD`. Omitting the date on the API selects today. The route is excluded from OpenAPI and returns private, non-cacheable responses. An unavailable archive returns 503. Older failures cannot be reconstructed from historical counters.

Use `arguments` as the starting point for a local reproduction. The allowlist retains numeric air properties and process settings, known options and units, booleans and nulls. It omits titles, labels, unrecognized keys, free text, search strings, client headers, raw exception messages and tool output. A question mark in an issue path represents an unrecognized key. Records exceeding the size budget are marked `truncated` and omit arguments. Redacted or shortened inputs may need to be completed locally. Never replay customer data against production for debugging.

The categories distinguish invalid arguments, rejected physical calculations, unknown tools, output validation, internal failures and unclassified tool errors. Every failure still counts. Internal smoke checks are excluded. The archive is separate from Vercel's runtime logs, which follow hosting retention settings. Both paths require production usage reporting to be enabled. If Redis is unavailable, the application still attempts to emit the Vercel warning.

An anonymous source hash is based on the trusted Vercel address and a coarse client family. Its HMAC key rotates each Monday in New York. Daily HyperLogLogs estimate distinct sources; a week's estimate is the union of its seven daily HLLs, never the sum of daily estimates. These are anonymous source estimates, not people, accounts, or authenticated users. Calls without a source hash remain in the call totals and are identified by `unattributed_tool_calls`.

Daily counters, event-ID dedupe sets, and source HLLs expire at the start of the local calendar day 90 days after the event's day. The nonidentifying coverage-start and latest-observation markers persist so an idle service is distinguishable from one never instrumented. A frozen email body is retained for 90 days. A small delivery guard containing the week, first-attempt time, status, owner identifiers, and provider receipt persists to prevent old ambiguous sends from becoming eligible again. It contains no email body or raw source identity.

Counters use integer increments. Latency sums use integer microseconds; histogram buckets have upper bounds of 10, 25, 50, 100, 250, 500, 1,000, 2,500, 5,000, 10,000, 30,000, and 60,000 milliseconds, followed by overflow. p95 is the first bucket containing the 95th-percentile observation. It is an upper-bound estimate, and overflow is reported as greater than 60 seconds.

## Atomic writes and retries

The sink submits a single Lua `EVAL` with every Redis key declared. The script checks key types, verifies the HLL, deduplicates the event ID, increments all daily counters, updates the source HLL, and sets expirations in one atomic execution. Concurrent calls cannot overwrite each other's counts. Retrying the same event ID does not count it again. The application does not retry a failed write automatically.

The design uses the documented [Upstash REST JSON command interface](https://upstash.com/docs/redis/features/restapi) and [atomic Lua EVAL execution](https://upstash.com/docs/redis/commands/scripting/eval). Keep this namespace exclusively for the recorder, so other writers cannot corrupt counter types or values.

## Private report API

The report routes require the report Bearer secret, return `Cache-Control: no-store, private`, vary on Authorization, and are omitted from OpenAPI. Authentication happens before input parsing. Missing route configuration returns 404 and invalid authentication returns 401. Only failure diagnostics expose their random event IDs. No route exposes source hashes.

- `GET /api/internal/mcp-usage-report` returns the last completed week and the previous week.
- `GET /api/internal/mcp-usage-report?week_start=YYYY-MM-DD` selects a completed Monday-starting week. Both that week and its comparison must fit retention.
- `GET /api/internal/mcp-usage-report?current_week=true` returns a clearly incomplete current week for setup verification. It must not be emailed as the normal completed weekly report.

Report statuses have different meanings:

- `ok`: recorded tool calls exist in the selected week.
- `no_data`: no tool calls are recorded. Read `coverage` and `message` before describing this as zero use. Coverage `none` or `unknown` does not support that conclusion; `partial` covers only the time after collection began.
- `unavailable` with HTTP 503: storage is unconfigured or could not be read. No zero totals are substituted.

Week-over-week percentages are supplied only for two fully covered, completed weeks and a nonzero previous total. Coverage records the start of collection, not proof that every telemetry write succeeded. There is no backfill for earlier traffic.

## Cloud delivery and duplicate prevention

`vercel.json` schedules `GET /api/internal/mcp-usage-report/send` at `0 13,14,15 * * 1` UTC. The handler accepts production runs only on New York Mondays at or after 9 a.m. The first eligible slot is 9 a.m. in either standard or daylight time; later Monday slots provide retries. The endpoint authenticates `CRON_SECRET`, not the read-only report secret. If storage is unavailable, the sender fails without fabricating an email containing zero activity.

Weeks entirely before collection began are skipped before creating an outbox entry or sending email. An unknown collection start returns an unavailable status for investigation. Covered weeks with zero tool calls still produce a report, including partially covered weeks with the collection period clearly explained.

`psychro/usage_delivery.py` generates the aggregate email, then uses the single durable outbox in `UpstashUsageRecorder`:

1. `prepare_delivery(week_start, owner, payload, now=...)` atomically persists the first complete Resend payload and the first-attempt time, then leases the send for five minutes. Only a `claimed` response permits sending. Other responses are `busy`, `sent`, or `reconcile`.
2. Every retry receives the original stored payload, even if late usage, a deployment, or a new generated-at timestamp would change a regenerated report. The sender uses the stable `mcp-usage:YYYY-MM-DD` idempotency key.
3. `finish_delivery(week_start, owner, email_id)` records a confirmed provider receipt only for the active lease owner. Repeating the same owner's receipt acknowledgment is safe.
4. On an unconfirmed attempt, `release_delivery(week_start, owner)` releases only that owner's lease. The pending guard, first-attempt time, and frozen body remain. If a receipt write fails after provider acceptance, a later run safely replays the original request.

Automatic retries stop 23 hours after the first persisted attempt. This stays inside [Resend's 24-hour idempotency window](https://resend.com/changelog/idempotency-keys), which also requires the same payload for the same key. An older ambiguous attempt becomes `reconcile`, and a missing expired payload also becomes `reconcile`. The guard never expires merely because the email body does, so an uncertain send cannot later become a fresh automatic delivery.

Reconciliation requires checking the provider's send history and receipt before any manual recovery. Do not delete an ambiguous guard to force another send. There are no separate manual claim/sent routes or alternate delivery ledger that can bypass the outbox. `scripts/mcp_usage_report.py` remains a read-only diagnostic helper; its ignored local configuration contains only the report secret.

## Verification

Focused checks are in `tests/test_usage.py`, `tests/test_usage_store.py`, `tests/test_usage_report.py`, and `tests/test_usage_delivery.py`. They cover production gating and event reduction, local week boundaries including daylight saving changes, privacy at the persistence boundary, correct tool-only denominators, coverage and unavailable states, latency aggregation, secret authentication, frozen delivery payloads, and safe sender retries.

A dedicated temporary Redis namespace can be used for live concurrency verification. Submit concurrent events, repeat an event ID, and read the report. For delivery, verify competing-owner rejection, frozen-body reuse, owner-checked completion, duplicate receipt acknowledgment, sent-state suppression, and permanent reconciliation after the 23-hour window. Delete only that test namespace. Mark production endpoint smoke checks as internal so they do not become customer activity.
