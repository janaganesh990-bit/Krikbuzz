# V3 Phase 1 foundation — release checkpoint

Base: `94e7b004df1e68c69f1ae16f86a226fa34f63942` (main). Work is isolated on `v3/phase-1-foundation`; merging/deploying is a separate gate. No production data, region, secrets or resources changed. Existing Oregon Render free service, Frankfurt Supabase database and `demo` contract remain unchanged.

## Scope

- The default still creates and ticks `demo` only. Opt-in `SIMULATION_MATCH_IDS=demo,practice-a,practice-b` seeds three independent matches without resetting any rows. At most three lowercase IDs (1–32 chars); demo always present. One leased scoring session serializes delivery transactions and broadcasts; demo is first on every tick. Optional games use the same fictional teams and independent match state. Extra games are not enabled in production and may lengthen ticks on slow DB connections. No claim of 3-second delivery cadence under optional load until measured.
- Match list and match detail carry additive `simulationActive` metadata; legacy score/sequence fields and auth contract remain intact. The web client selects match rooms and remounts match-local UI, preventing old responses from contaminating a new selection. Scorecard batting status distinguishes players not yet entered; local snapshot Q&A is deterministic, explicitly not LLM, and does not bypass authenticated Ask API. Data commentary and AI commentary are labeled separately.
- Render cold-start remains a platform constraint; no artificial keep-alive traffic. A bounded browser localStorage cache preserves at most three public score snapshots (96k characters total, write throttled to 15 seconds). It is display-only, with a cached timestamp; authoritative network boot always establishes the replay cursor. It stores no chat, predictions, or authentication. It mitigates late API responses once the page shell loads, not a first-visit or blocked navigation cold start. Full installable/offline app-shell and further bundle optimization are later gates.
- Test-account removal is not part of this branch: no deletion of production users or rankings. An explicit future test-data isolation mechanism is needed.

## Read-only AI diagnosis (2026-12-26)

The production database sampling showed 4,882 demo deliveries, of which 2,056 were Groq commentary (42.1%) and 2,826 fallback. Latest 100 sampled deliveries all had fallback. A near-contemporaneous AI job snapshot recorded 2,056 done jobs, 180 pending jobs with `Groq HTTP 429`, and 2,639 never attempted. Counts are from separate observations of a running simulator, not a single atomic snapshot. This verifies rate-limit pressure and backlog, not a failed or compromised API key. Earlier successful provider calls occurred. No secret rotation or production configuration change is justified by this evidence alone.

The existing oldest-first worker and per-job retry backoff lack a shared provider cooldown or freshness bound; old jobs compete with new balls. One ball at 2.5 seconds means 34,560 daily arrivals if continuously active. Free-account quota is organization/model-specific; nominal provider limits do not imply enough capacity for perpetual one-call-per-ball output, even with the existing batches. Preserve deterministic, fact-grounded commentary when provider unavailable. Phase 2 should implement provider-wide cooldown honoring Retry-After/reset, persist quota budget/cooldown, prioritize a bounded fresh window, cap attempts, reserve budget for moderation and Ask, and use explicit non-AI terminal outcomes without deleting balls. Test with mock 429 and restart recovery. Official quota reference: https://console.groq.com/docs/rate-limits. Do not claim AI recovery until actual production Groq successes are measured.

## Production baseline (read-only, 26 Dec 2026)

At 18:55:47 IST the database total was 24,630,963 bytes (24.63 MB, approximately 4.93% of the documented 500 MB free quota; dashboard billing may differ); `balls` table including indexes/TOAST was 11,255,808 B, `ai_jobs` 1,171,456 B. One health check returned HTTP 200 `{"status":"ok"}`; 4.785 seconds wall time includes client/proxy/network and is not server latency. No production mutation.

## Gates not yet completed

- Predictive trained ML model and calibrated historical test metrics.
- Historical ingestion, replay and analytics.
- Larger local concurrency and public latency benchmarks.
- Full product differentiation (scorekeeper/tournament features).
- Provider recovery implementation, production verification, and any retention/archival policy. Retain original ball replay guarantee; no deleting historical records to avoid free storage limits without an approved accessible archive strategy.

## Test procedure

Use isolated PostgreSQL, never the production Supabase URL. `npm run build`, `npm test`, existing engagement/database performance integration scripts, new `tests/multi-match.integration.ts`, then existing contract/load tests against a disposable server. Check CI on the branch before merging. Ensure no secrets in logs. Record actual results separately; targets are not measured proof.

Independent QA ran isolated PostgreSQL 16.16 using temporary local tooling: engagement integration 16 checks, database performance 19 checks (4 SQL statements per ordinary delivery; writer fencing passed), multi-match integration 28 checks (3 isolated matches, individual score histories, predictions, chat, ordered WebSocket replay and automatic ticks). AI was mocked in the integration tests; this is not proof of actual Groq recovery.

Additional local evidence (independent QA): 35/35 unit tests; TypeScript and Vite build passed; 23/23 original HTTP contract checks against a disposable real PostgreSQL server (Groq mocked); 50 WebSocket clients × 10 balls = 500/500 expected deliveries, no anomalies, timestamp-to-receipt p95 10 ms/max 12 ms and max fan-out spread 10 ms on loopback. Actual Chromium 158 browser fixture passed match switching, stale chat/rank isolation, paused predictions, nine yet-to-bat labels, anonymous snapshot answer, cached cursor never used for replay, 390px/320px viewport and zero uncaught browser exceptions. Browser receipt-to-frame (n=8) p95/max 32.8 ms. These are local results, not claims of public latency or live-provider recovery. Browser fixture is reproducible via `CHROME_PATH=/path/to/chromium node --import tsx tests/frontend-browser.mjs` after build.
