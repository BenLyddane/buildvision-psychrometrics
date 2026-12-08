# Security review: December 7, 2026

## Scope and release status

Reviewed the public FastAPI REST routes, MCP transport and tools, chart tokens, SVG/PNG/PDF/PPTX exports, SQLite queries, browser DOM sinks, pinned Python dependencies, and the Vercel project configuration. This is a focused code and configuration review, not a guarantee that all vulnerabilities have been found.

Application changes are tested in the local checkout and have not been deployed by this review. Existing unrelated work was preserved. Vercel has three reviewed firewall rules in an unpublished draft. Their initial action is logging, so neither the draft nor its initial publication enforces a rate limit. Billing settings were left unchanged.

## Findings addressed in code

| Finding | Evidence | Change |
| --- | --- | --- |
| Unused MCP SSE connections retain function resources | GET /mcp returned 200 text/event-stream and remained open despite stateless JSON mode | Reject GET and HEAD on /mcp and /mcp/ before session dispatch, returning 405. POST initialization, tools and resources remain supported. |
| Deep JSON triggers parser failures and error logging | A roughly 20 KiB request containing 10,000 nested arrays caused a parser RecursionError | Reject JSON deeper than 32 levels before downstream parsing. Preserve the SDK 64 KiB byte limit for streamed and falsely declared request sizes. Bound body reading to 5 seconds. |
| Concurrent image and report work can exhaust a worker | Each full-resolution embedded export takes significant CPU and memory; equivalent work is available through MCP | Limit active calculation requests to 8 per worker and reject excess work with 503 and Retry-After. This is an instance memory safeguard, not distributed rate limiting. |
| Pillow has published advisories | Dependency audit reported advisories affecting pinned Pillow 12.3.0 | Upgrade to Pillow 13.0.0. Current image input comes from server-generated PNGs, so arbitrary attacker image decoders were not directly exposed. |
| Missing browser isolation headers | CSP, anti-framing and feature permissions were absent | Add restrictive scripts, connection and object policies, anti-framing, no-referrer and disabled unused browser permissions. Preserve Swagger and ReDoc through narrowly scoped script allowances. |
| XML control characters can fail PPTX export | Accepted title and label text containing XML-invalid characters raised lxml errors | Normalize invalid XML text before export serialization. |
| Shared raster renderer lacked its own scale check | REST and MCP enforced limits, but internal direct calls did not | Enforce integer scale 1 through 3 at the shared renderer boundary. |

## Checks with no confirmed exploit

- SQLite connections are read-only and queries use parameters.
- Static file resolution stays inside public/ and rejects traversal.
- Chart tokens are bounded base64 JSON, not compressed or executable data. Decoded payloads are validated again.
- State counts, process steps, physical inputs and raster scales are bounded.
- User text is escaped in SVG and PDF; browser text sinks were inspected and hostile SVG text remained inert.
- Runtime tools do not accept arbitrary URLs, filesystem paths, code, SQL or uploaded images.
- No exposed credentials were found in the reviewed frontend files.
- Public CORS is intentional for a read-only, unauthenticated API. It is not relied on as an abuse control.

## Vercel configuration and pending rollout

Project: `buildvision-psychrometrics`, team: `specfrog`.

- Default platform firewall remains active. No custom firewall configuration was active when inspected.
- No system bypasses were configured. Attack Mode was off.
- Deployment authentication protects non-custom-domain deployments (`all_except_custom_domains`).
- Last 24 hours at inspection: 864 allowed requests and 6 platform-denied requests; no attack annotations. This limited snapshot is not proof of no attacks.

The unpublished, log-only draft contains:

| Rule | Scope | Threshold per IP |
| --- | --- | --- |
| Psychrometrics API requests | POST /api/* | 300 per 60 seconds |
| Psychrometrics MCP requests | POST /mcp and /mcp/ | 120 per 60 seconds |
| Psychrometrics chart requests | GET/HEAD /charts/* | 120 per 60 seconds |

Review and publish from https://vercel.com/specfrog/buildvision-psychrometrics/firewall . Publishing this draft starts observation only. After representative traffic is reviewed, test HTTP 429 enforcement in preview, then enable it in production. Keep the MCP endpoint in scope because its embedded file exports would otherwise bypass chart-route limits. Avoid browser challenge pages for machine API clients. Account for shared IP addresses and normal 300 ms UI calculation debounce before tightening thresholds.

Reviewed draft export: `artifacts/security/firewall-draft.json` (local ignored artifact). The Vercel firewall skill requires the user to publish staged rules. No live firewall enforcement was claimed or enabled.

Rate counters are per region and per IP, so these controls reduce abuse without guaranteeing a financial ceiling. Per-instance concurrency also cannot stop horizontal scaling. The user requested security work rather than a billing change.

## Verification

- Full test suite: 382 passed.
- Python dependency compatibility: pip check passed.
- Final dependency audit: all 42 pins checked, zero skipped, no known vulnerabilities reported.
- Browser smoke check: calculator, equation output, Swagger and ReDoc rendered under the new CSP with no captured console errors or warnings.
- Regression tests cover JSON depth, byte limits, streamed bodies, read timeout, MCP method rejection and interoperability, malicious export text, token validation, raster scale, concurrency overload/recovery, and CSP script hashes.

## References

- https://github.com/python-pillow/Pillow/security/advisories/GHSA-4558-3h8r-v8xp
- https://pillow.readthedocs.io/en/stable/releasenotes/13.0.0.html
- https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-11-25/basic/transports.mdx
- https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting
