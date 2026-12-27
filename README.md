# Krikbuzz Live

Real-time simulated T20 cricket match centre for the Accio Job full-stack developer challenge. Original fictional teams, no live sports-data feed. See [architecture and current release](ARCHITECTURE.md) and [approved plan](docs/plan.md).

**Live demo:** https://krikbuzz-live-1qqs.onrender.com — two independent fictional T20 matches.

**Latest verified release (27 Dec 2026):** 100 simultaneous fans (50 per room), 1,000/1,000 live receipts, zero sequence errors, maximum generation-to-receipt latency 701.5 ms; 120/120 missed deliveries recovered across 20 reconnecting fans. Tests are measured samples, not an uptime or unlimited-capacity guarantee. See [test commands](docs/multi-match-release.md).

## Local development

Requirements: Node.js 22+, Git, Docker Desktop with Compose. From repository root:

```powershell
npm ci
Copy-Item .env.example .env
# Edit .env locally. Generate a signing secret and set the admin credentials.
docker compose up -d db
npm run dev
```

Open http://localhost:5173 (development frontend). API: http://localhost:3000/api/health. Demo WebSocket: `ws://localhost:3000/ws?matchId=demo&since=0`.

For production-style local runs: `npm run build`, then `npm start` and open http://localhost:3000.

## Required configuration

- `DATABASE_URL`: PostgreSQL connection URI (local Compose defaults shown in `.env.example`).
- `JWT_SECRET`: random stable signing secret, at least 32 characters; never share it.
- `ADMIN_EMAIL`, `ADMIN_PASSWORD`: initial admin user. Leave both unset if you do not need administrative simulation controls. Use a strong private password.
- `GROQ_API_KEY`: your own Groq API key. No key means degraded mode, not fully compliant AI operation. Do not commit it.
- `GROQ_MODEL`: structured-output capable model, default `openai/gpt-oss-20b`.
- `BALL_INTERVAL_MS`: defaults to 2500.
- `SIMULATION_MATCH_IDS`: optional comma-separated lowercase match IDs; `demo` is always included, at most three total. The app defaults to `demo,south-derby` (two active fictional T20 fixtures) when unset. Set `SIMULATION_MATCH_IDS=demo` to pause the extra fixture while preserving history. Use `demo,practice-a,practice-b` locally to exercise three isolated matches. Each simulated match owns its score, event sequences, prediction windows and chat. Extra simulations increase resource use and AI demand.

See [Security](docs/security.md). Use an isolated database for tests; simulation continuously writes records.

## Verification

`npm run build` and `npm test`; `npm run test:contract` and `npm run test:load` against a running server (override `TEST_BASE_URL`, `TEST_CLIENTS`, `TEST_BALLS`). Do not present desired targets as measured results.

## Deployment

A single long-running Node process serves API, native WebSocket and built static assets. Configure a persistent PostgreSQL database and environment secrets in a host supporting continuous processes and WebSocket upgrades. Free cloud plans may sleep or exhaust quota; no continuous availability or paid deployment is assumed. Set `NODE_ENV=production` and use HTTPS/WSS through the hosting gateway. Deployment is not complete until the hosted URL passes actual tests.

See [zero-cost evaluation deployment](docs/deployment.md) for the Render Blueprint and secure Supabase connection setup.

## Performance V2

Read [latency instrumentation, distributed local topology, benchmark evidence and historical Frankfurt cutover proposal](docs/performance-v2.md).
`npm run test:benchmark` compares legacy or compact WebSocket events; `TEST_BASE_URLS` supports two gateways.


## V3 foundation checkpoint

[Scope, AI production diagnosis, test gates and limitations](docs/v3-phase-1.md). This is a historical checkpoint; production remains the existing Oregon service and now enables two fixtures by default.

## V3 AI reliability

[Shared Groq budget, queue recovery, admin diagnostics, and release gates](docs/v3-phase-2.md). All provider calls in production use conservative app-side request caps and a persisted 429 cooldown; deterministic fallback stays available under budget pressure. Do not upgrade the provider or hosting plan.

## V3 Phase 3A — Cricket intelligence

[Training, analytics, evidence and release checkpoint](docs/v3-phase-3a.md). The model is trained on historical Cricsheet T20I data and runs in Node.js without external model calls. Predictions on fictional teams are estimates, not empirically validated for the simulator.
