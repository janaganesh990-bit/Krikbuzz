# Krikbuzz Live — Architecture

## 1. Scope and deployment

Krikbuzz Live is a mobile-first, real-time **simulated** cricket match centre. The two default fixtures are `demo` (Chennai Falcons vs Mumbai Wolves) and `south-derby` (Bengaluru Strikers vs Hyderabad Titans). Both are fictional T20 fixtures; scores do not represent real sporting events. The public deployment is [krikbuzz-live-1qqs.onrender.com](https://krikbuzz-live-1qqs.onrender.com).

- Frontend: React 19, TypeScript, Vite; responsive scoreboard, scorecard, commentary, analytics, predictions, chat and Ask the Match. Static build served by the same Node process.
- Backend: Node.js 22, Express 5, native WebSocket (`ws`), PostgreSQL via `pg`. One application instance on Render Free (Oregon) uses Supabase PostgreSQL (Frankfurt) with verified TLS and a pooled session connection.
- AI: Groq for structured intent classification, commentary wording and chat moderation. Numerical answers are calculated from stored match facts. Optional statistical models use local coefficients in TypeScript.
- Infrastructure: no Redis or second gateway in the current hosted service. Optional Redis outbox/pub-sub mode exists for a future distributed topology. No paid resources or live sports-feed dependency.

```mermaid
flowchart LR
    Client["React fan client"] <-->|"HTTPS REST + WSS"| API["Node / Express + WS hub"]
    Simulator["T20 simulator"] --> Writer["Serialized scoring writer"]
    Writer --> DB[("Supabase PostgreSQL")]
    DB -->|"Committed score and ordered replay"| API
    API -->|"Authenticated writes / grounded reads"| DB
    Worker["Async commentary worker"] <-->|"Job claims and result patches"| DB
    Worker -->|"Quota-gated requests"| Groq["Groq"]
    API -->|"Optional intent / moderation"| Groq
    API -->|"Local statistical models"| ML["TS / model coefficients"]
    Writer -->|"Only after commit"| API
```

## 2. Code map

| Responsibility | Source |
|---|---|
| App entry, routes, static serving, shutdown | `server/src/index.ts` |
| T20 scoring rules and rosters | `server/src/scoring.ts` |
| Match seeding, writer lease, transactions, simulator/API | `server/src/core.ts`, `server/src/db.ts`, `server/src/schema.sql` |
| Auth and role enforcement | `server/src/auth.ts` |
| WebSocket rooms, replay, buffer, compact protocol | `server/src/realtime.ts`, `server/src/compact.ts`, `web/src/liveProtocol.ts` |
| Predictions, chat, Ask, commentary job worker | `server/src/engagement.ts`, `server/src/engagement.sql` |
| Grounded AI and shared quota | `server/src/ai.ts`, `server/src/groq-budget.ts`, `shared/ask-questions.ts`, `shared/ask-facts.ts` |
| Evidence, analytics and local ML | `server/src/evidence.ts`, `server/src/analytics.ts`, `server/src/insights.ts`, `server/src/ml.ts` |
| Optional distributed events, instrumentation | `server/src/event-bus.ts`, `server/src/performance.ts` |
| React application and live client | `web/src/main.tsx`, `web/src/LandingPage.tsx`, `web/src/` |
| Contract, unit, stress and browser tests | `tests/`, `.github/workflows/ci.yml` |

## 3. Persistence and scoring (M2)

PostgreSQL is authoritative. Match state, balls, users, overs, predictions and chat survive process restarts. Important keys:

| Table | Purpose / key |
|---|---|
| `matches` | `id`, current sequence and JSON score state |
| `balls` | composite primary key `(match_id, seq)`, immutable scoring payload with commentary enrichment |
| `overs` | `(match_id, innings, over)`, open/locked/completed/void, runs |
| `users` | unique email, password hash, fan/admin |
| `predictions` | unique fan/match/innings/over, bucket, status and points |
| `chat_messages` | match-scoped approved messages |
| `ai_jobs` | one queued enrichment job per recorded delivery |
| `groq_budget_state` | persisted shared admission/cooldown state |
| `event_outbox` | optional committed event relay in Redis mode |

A session advisory lock fences the simulator writer. Each delivery locks the match row, applies the scoring rules, inserts its increasing sequence, updates the state and over windows, records an AI job, settles predictions where applicable, and commits. Only after commit does the hub publish. Legal balls alone count toward overs; wides and no-balls add extras, and free-hit rules are respected. The next innings starts with the previous total + 1 as target; new match cycles preserve their fixture's roster and sequence. Each active fixture is advanced on the configurable 2.5-second tick while the service is running.

Ordinary score persistence groups BEGIN and the locked read into one database round trip, uses one batched SQL write, then COMMIT: three network round trips for an ordinary ball (settlement may take additional statements). Failed transactions roll back with no score event broadcast.

## 4. Realtime and reconnect (M3)

The contract endpoint is `/ws?matchId=demo&since=123`. Clients retain a match-specific last contiguous sequence. On connect, the server registers the room session in buffering mode before obtaining the high-water mark. It replays durable balls after the cursor in sequence order (cached recent events where safe, otherwise indexed PostgreSQL history). It buffers concurrent live events, drains them in order, then sends `ready` with the current watermark. Clients reject gaps or duplicates, obtain the missing history if necessary, and reconnect with the last processed sequence.

```mermaid
sequenceDiagram
    participant C as Fan client
    participant H as WebSocket hub
    participant D as PostgreSQL
    participant S as Simulator
    C->>H: Reconnect with matchId and last seq
    H->>D: Read high-water mark and missed balls
    S->>D: Commit next sequenced delivery
    S->>H: Publish committed ball (buffer)
    D-->>H: Ordered durable history
    H-->>C: Replay missed balls
    H-->>C: Drain live buffer in order
    H-->>C: ready with last seq
    S->>D: Commit future delivery
    S->>H: Publish
    H-->>C: Live delivery
```

Unversioned/legacy messages contain complete state. The browser opts into compact deltas with an explicit base sequence; first frames and innings transitions use full snapshots. The hub serializes reusable frames once, sends only to the relevant room, bounds replay/cache and slow-client buffers, and pings clients. Replay latency and live delivery latency are separate metrics.

## 5. Auth, predictions and chat (M1, M4, M5)

- Signup always creates a fan; passwords use salted scrypt. Login issues a signed expiring HS256 bearer token. On authenticated operations the API verifies the token and reads the current role from PostgreSQL. Only server-authorized admins can manually simulate. Provider credentials and database URL are server environment secrets.
- A prediction uses one of three run buckets: 0–5, 6–10, 11+. A transaction checks the specified over is open and unique. The first delivery, even an illegal delivery, locks that over. Completed over awards 10 points for correct/3 for adjacent/0 otherwise. Incomplete abandoned overs are voided. The leaderboard is match-specific.
- Chat authenticates the fan, applies a persisted global per-user attempt limit across rooms (five attempts/10s), rejects clear abuse, and uses Groq structured moderation on free text. Abuse returns 422. During provider unavailability, arbitrary unmoderated text fails closed; fixed approved reactions may be accepted as explicitly labelled presets. Approved messages are persisted before fan-out. Rate limits and budgets are not bypassed.

## 6. AI and analytics (M6)

- Every committed ball immediately has grounded deterministic commentary. It never waits on AI. A background worker claims bounded per-match jobs, rotates eligible rooms, batches requests, applies validated Groq phrasing and sends a commentary patch. Expired claims, provider errors and quota/cooldown are handled without modifying score facts. With free-tier quotas, not every ball receives model-generated phrasing; source is explicitly labelled fallback or Groq.
- Ask has a shared catalogue of 21 supported intents. Recognized questions bypass the provider and retrieve authoritative facts in one consistent SQL statement. Custom language uses Groq only to classify an allowed intent. Numeric computation and evidence are deterministic; unsupported questions are refused or explained, not guessed. Evidence carries an as-of sequence, and previous-over evidence identifies the recorded range.
- Optional analytics derives historical fictional match statistics from recorded balls. Local statistical models were trained on historical Cricsheet T20I data; simulated-match probability estimates are not guaranteed forecasts and cannot replace observed scoring facts. See [model provenance](docs/v3-phase-3a.md).

## 7. Required API contract

| Method | Path |
|---|---|
| GET | `/api/health` → `{"status":"ok"}` |
| POST | `/api/auth/signup`, `/api/auth/login` → token and user |
| GET | `/api/matches`, `/api/matches/:id/balls?since=<seq>` |
| WS | `/ws?matchId=<id>&since=<seq>` → ball messages with increasing seq |
| POST | `/api/matches/:id/predictions` (authenticated) |
| GET | `/api/matches/:id/leaderboard` |
| POST | `/api/matches/:id/chat`, `/api/matches/:id/ask` (authenticated) |
| POST | `/api/matches/:id/simulate` (admin only) |

## 8. Verified results and reproducibility

The two-fixture code release (merge `b43f9657`, 27 Dec 2026) passed 67 unit tests, 211 isolated PostgreSQL checks, 23 local API contract checks and 39 real-browser checks. Its production test used 50 concurrent fans in each room and 10 ball samples per room:

| Metric | demo | south-derby |
|---|---:|---:|
| Events received | 500/500 | 500/500 |
| Sequence errors | 0 | 0 |
| Generation-to-receipt p95 | 678.5 ms | 689.5 ms |
| Generation-to-receipt max | 684.5 ms | 701.5 ms |
| Maximum generation interval | 2.531 s | 2.653 s |

An additional read-only production reconnect test recovered 120/120 missed deliveries across 20 fans and verified next live delivery and authoritative score. Slowest complete connection/replay readiness was 5.578s. All 21 canonical Ask intents were checked on the new match; observed median response latency 398 ms. These are sample measurements, not a guarantee under arbitrary load or a 100,000-user benchmark.

See [README](README.md), [two-match test commands](docs/multi-match-release.md), [Ask latency design](docs/ask-latency.md), [deployment](docs/deployment.md) and [security](docs/security.md).

## 9. Availability, limits and scaling

The existing free host can spin down when idle, causing cold starts; the simulator only runs when the application process is running, and resumes its persisted state at startup. Supabase free storage and activity limits and shared Groq request quotas must be monitored. Continuous uptime through 31 January is not guaranteed by this deployment; no extra compute has been provisioned. A read-only database snapshot on 27 December showed approximately 40.3 MB of total database size and 11,432 stored balls; 7,239 balls had been recorded in the prior 24 hours. Growth varies with active viewers and time awake. Storage capacity must be monitored; no old deliveries were deleted or truncated.

At much higher concurrency, one Node process's connections, memory, event-loop scheduling and outbound bandwidth become bottlenecks. Database growth and geographically remote write RTTs also become important. Scale the read/fan-out tier separately from a fenced scorer, use the optional committed outbox/Redis transport for multi-instance delivery, index and page history, and use explicit capacity tests. No claim is made that this free service supports 100,000 fans. The current two-match scope prioritizes correctness and verified delivery under the measured load.
