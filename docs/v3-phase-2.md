# V3 Phase 2 — AI reliability checkpoint

Base `748a03e2aa07fce285ec53051aa861816a8ca337` is the verified Phase 1 merge. Render reported that exact commit live, and public `/api/health` returned `{"status":"ok"}`. This branch is isolated from `main`. No real provider requests, production mutations, secrets changes, paid upgrades or new cloud resources during implementation/testing.

## Failure and recovery design

Phase 1 diagnosed Groq HTTP 429 errors and a large oldest-first retry backlog. In Phase 2 the live scoring path still persists a correct fallback with each delivery and queues commentary in the same four-statement ordinary scoring transaction. A shared PostgreSQL ledger reserves provider requests atomically before network I/O, using database time. The bounded JSON ledger contains no prompt, user ID, token or key; the table has RLS enabled and direct public/anon/authenticated privileges revoked. Rolling limits persist across process restarts and independent gateways. HTTP 429 sets a durable provider-wide cooldown using valid Retry-After and rate-limit reset headers. Calls already admitted before a response may still be in flight; admission is stopped for subsequent calls. Failure to read/write the quota store fails closed. A local cooldown fence is a supplemental safeguard if persistence fails.

All production Groq calls are metered, including moderation and Ask. Commentary cannot exhaust the full interactive reservation. Supported factual answers remain deterministic during quota exhaustion; unsupported questions are refused. Chat remains fail-closed (503 when provider unavailable, 422 for obvious abuse), not silently approved. Groq is still chosen for healthy, supported classification; text/numbers are rendered from stored facts, not invented output.

## Conservative defaults (application-side, not account limits)

| Env variable | Default | Meaning |
|---|---:|---|
| `GROQ_REQUESTS_PER_MINUTE` | 6 | Rolling total request ceiling |
| `GROQ_REQUESTS_PER_DAY` | 80 | Rolling 24-hour total ceiling |
| `GROQ_COMMENTARY_REQUESTS_PER_MINUTE` | 4 | Commentary subset ceiling |
| `GROQ_COMMENTARY_REQUESTS_PER_DAY` | 40 | Commentary subset; leaves at least 40 total slots for interactive use at default caps |
| `GROQ_COMMENTARY_MIN_INTERVAL_MS` | 2160000 | Default pacing from 24h/commentary day cap (36 min at 40/day); tests may override |
| `COMMENTARY_BATCH_SIZE` | 12 | Hard upper bound 20 |
| `COMMENTARY_MAX_AGE_SECONDS` | 180 | Fresh delivery window |
| `COMMENTARY_QUEUE_LIMIT` | 48 | Eligible active queue target after sweep; active leases excluded |
| `COMMENTARY_MAX_ATTEMPTS` | 3 | Per-job actual attempt bound |
| `COMMENTARY_BATCH_INTERVAL_MS` | 8000 | Housekeeping cadence |

Request limits can only be reduced from the conservative ceilings. Provider usage outside this app, organization/project/model limits, token limits and paid-account billing are not controlled by this app. Keep the Groq account on its free plan and confirm the actual account quota. The public docs explain organization-wide limits: https://console.groq.com/docs/rate-limits. Do not claim every ball will receive LLM output on a free provider. At a nominal 40 calls/day × 12 balls, up to 480 balls/day can be selected for Groq under default continuous operation; the actual success count may be substantially smaller. Every ball still receives accurate deterministic commentary immediately.

## Queue, migration, and operational visibility

Newest eligible jobs take priority, one match per batch. Old, superseded, exhausted, or disabled-provider jobs transition to explicit terminal `fallback` with reason; no ball or job record is deleted. Maintenance closes at most 500 backlog rows per pass, so existing backlog and active leases may temporarily exceed the queue target. Only successful validated provider output receives `commentarySource=groq`; stale lease tokens cannot overwrite newer claims. Migration is additive/idempotent and permits terminal fallback in the existing status constraint. Previous code can still read old records; no production migration applied in this checkpoint. Terminal jobs continue occupying storage; a long-term retention/archival policy remains a separate approved gate.

An administrator can sign in and use the **AI service** panel → **Check status** or `GET /api/admin/ai/status`. It exposes current app-side limits, rolling usage, cooldown, and job status totals; it is authenticated and admin-only, no-store, read-only, does not call the provider, and excludes raw provider errors, prompts and credentials. No background polling is added to the fan UI.

## Verification and rollout gate

Run `npm run build`, `npm test`, the original real PostgreSQL integrations, new `tests/ai-reliability.integration.ts`, the HTTP contract and optional local WebSocket/browser regressions. The provider is mocked in local tests. CI uses disposable PostgreSQL. Verify clean CI on this branch and review before merging. The existing Render service's auto-deploy follows main. After a controlled merge, check exact live commit, health, real authorized admin diagnostics and a small quota-aware Groq success sample. No actual production Groq recovery is claimed before that verification. Do not artificially keep the free service alive, do not raise free quota by upgrading or by creating extra accounts.

### Verified checkpoint results

Local production build and all 41 unit tests passed. An independent QA agent ran PostgreSQL 16.16 integrations: 16 engagement, 19 database-performance, 28 multi-match, and 45 AI-reliability checks (108 total). Provider calls were mocked; no production data or secrets were used. Independent quota and worker code reviews found no release-blocking defect. The global interactive budget is shared: per-user Ask quota protection is not yet implemented. The diagnostics show app-side eligibility, not actual provider/key health; a temporary in-process cooldown fence is not reflected in the separate diagnostic budget object if cooldown persistence fails.


The independent HTTP contract passed 23 checks. The local WebSocket load test delivered all 500 events (50 clients × 10 balls), with zero sequence anomalies, maximum fan-out spread 7 ms, p95 timestamp latency 9 ms and maximum timestamp latency 11 ms. This is a local disposable PostgreSQL and loopback test, not an Oregon deployment or internet latency benchmark. No real Groq request was made.
