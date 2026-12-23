# Initial local verification — 23 December 2026

Environment: Node 24, PostgreSQL 16.16, isolated local TCP server. No live Groq key configured, no public hosting deployed. This is not a public-link benchmark.

- Unit tests: 16 passed (8 core, 8 engagement; provider requests mocked for selected tests).
- REST/socket contract smoke test: 23 checks passed, including persistence sequence, signup/login, fan/admin restriction, duplicate prediction rejection, data-backed Ask fallback, unsupported question refusal, rule-based abuse denial, rate limit, and ordered WebSocket replay.
- Load test: 50 concurrent native WebSocket clients, 10 consecutive live ball events, 500/500 deliveries; sequences 4–13; no anomalies. Max local fan-out receipt spread 14 ms; max ball timestamp-to-client latency 23 ms, p95 19 ms. Timestamp created on the backend before commit. Run occurred before final replay hardening; rerun on final build and live public link.

Remaining: actual Groq moderation (approved chat path), commentary and intent classification with quota; frontend interaction and accessibility verification; restart and transactional edge cases; public host deployment and external load test. No claim of all mandatory marks until verified.

## Repeat verification after replay hardening

- Build and 16 unit tests passed again.
- Built frontend HTML served by the same API origin.
- Contract checks: 23/23 passed again.
- Native WebSocket: 50 clients, 10 consecutive deliveries, 500/500 receipts, no sequence anomalies; maximum receipt spread 8 ms; max ball timestamp-to-client latency 29 ms; p95 23 ms.
- Backend restart: sequence before restart 13; after restart and next ticks 15, persistent DB retained.
- These are localhost results. Live provider and public deployment remain pending.

## Specialist engagement integration

The engagement agent ran 16 PostgreSQL integration checks with a mocked Groq provider: first-delivery wide lock, duplicate concurrency, correct 7-run settlement outcomes, allowed/blocked chat, rate limit and history, persisted commentary broadcast, and grounded Ask. Passed 16/16. A real Groq connection remains unverified.

Browser smoke attempt: built UI served successfully; installed Chromium launcher lacked the actual executable, so no real browser visual/interaction verification is claimed.
