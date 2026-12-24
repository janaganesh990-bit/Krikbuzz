# Krikbuzz Live V2 — latency-first implementation

## Scope and safeguards

The existing REST/WS contract remains enabled by default. The React app requests
`/ws?matchId=demo&since=N&protocol=compact`; the first frame and innings/cycle
resets include full state, subsequent frames carry a base sequence and row/field
patches. Only contiguous frames are applied. An invalid delta falls back to the
legacy stream from the last successfully applied sequence. Ball state and AI jobs
commit before broadcasts; the live stream does not wait for Groq. No historical
balls are deleted. PostgreSQL remains authoritative.

Optimizations:
- Routine scoring: four statements (BEGIN, row lock read, batched CTE, COMMIT).
  Over settlement may add work, but leaderboard aggregation is post-commit.
- Dedicated scoring advisory-lock session (Supabase **session** pooler required).
- Per-match subscriptions, one serialization per encoding, bounded cache,
  coalesced replay queries, ordered DB fallback, slow-consumer reconnect.
- Compact score events, memoized React rendering and bounded history handling.
- Aggregate per-stage latency histograms, counters, event-loop and memory stats.
  No payloads, credentials or user IDs in performance logs. Expose optional
  `/api/performance` by setting PERFORMANCE_METRICS=true for evaluation only;
  `/api/performance/time` provides a clock sample for external tests.
- Optional durable PostgreSQL outbox + Redis pub/sub. One ordered relay at a
  time; retry duplicates are deduplicated, disconnected gateway clients reconnect
  and replay from DB. Published relay bookkeeping can be pruned after 24 hours;
  the durable balls table is not pruned. Local mode does not accumulate outbox rows.

## Verified region mismatch and controlled cutover

2026-12-24: Render service krikbuzz-live is currently FREE in Oregon; existing
Supabase project is in Frankfurt. Render does not permit in-place region changes.
The new release runs on the current service while a replacement is prepared.
Do NOT create a paid instance or make a second simulator live against the same DB.

1. Create a **new** Render Free web service in Frankfurt, connected to
   janaganesh990-bit/Krikbuzz main. Node 22, build
   `npm ci --include=dev && npm run build`, start `npm start`, health `/api/health`.
2. Privately copy the existing DATABASE_URL, DATABASE_SSL_CA, JWT_SECRET,
   GROQ_API_KEY, ADMIN_EMAIL and ADMIN_PASSWORD environment values through
   Render Dashboard (never paste into chat or Git). Preserve GROQ_MODEL,
   NODE_ENV=production, NODE_VERSION=22, BALL_INTERVAL_MS=2500.
   Set EVENT_BUS=local, SCORING_WRITER=false, PERFORMANCE_METRICS=true initially.
3. Verify new service build/health and DB access. Gateway-only mode has no
   local live publication without Redis; do not share its URL as the live match.
4. In a controlled cutover disable the old simulation (SCORING_WRITER=false
   and wait for deployment/old writer release), then enable the new
   simulation (SCORING_WRITER=true). Advisory lock prevents concurrent optimized
   scoring writers. Verify monotonic seq, login, predictions, chat, replay, and
   50-client test. Share the new URL only after verification. Keep old config
   for rollback; restore old writer only after disabling the new.
5. Suspend the obsolete service after approval and verification, to avoid
   consuming the shared free allowance. Do not perform a database migration.

## Local V2 topology — no cloud costs

```sh
docker compose -f docker-compose.yml -f docker-compose.distributed.yml up --build
```

Gateway endpoints 127.0.0.1:3000 and :3001; nginx load balancer :8080.
Writer also acts as one gateway. Redis and Postgres are local. Admin simulation
is routed to the writer by nginx. For a hosted multi-instance system, use
verified quotas, one scoring writer, durable outbox, multiple gateways, Redis
with a production persistence/availability plan and secured networking.
No multi-instance resources are provisioned in Render.

Benchmark (direct individual gateways to verify each receives events):
```sh
TEST_BASE_URLS=http://localhost:3000,http://localhost:3001 TEST_CLIENTS=50 TEST_BALLS=100 TEST_PROTOCOL=compact npm run test:benchmark
```
External direct benchmark: TEST_BASE_URL=https://... TEST_PROTOCOL=legacy
TEST_CLIENTS=50 TEST_BALLS=100 npm run test:benchmark. On Windows PowerShell set
variables with `$env:TEST_BASE_URL='https://...'` etc. This harness warms two common
events, enforces sequence continuity, reports payload size, creation-to-receipt,
generation-to-receipt (new events), fan-out spread, and approximate clock offset
from minimum RTT. Clock calibration still has uncertainty up to network RTT;
do not treat proxy-based results as direct-region measurements.

## Tests and results (local, 24 Dec 2026)

- Same original legacy load test, 50 clients x 10 deliveries:
  restored baseline 500/500, 0 errors, 47ms max fan-out spread, 71ms p95 and
  104ms max creation-to-receipt. Optimized 500/500, 0 errors, 29ms spread,
  179ms p95 and 180ms max (local CPU contention; no claim of latency improvement).
- Optimized compact, 50 clients x 10 after warmup: 500/500; zero errors;
  824-byte median; 17ms spread; 124ms max creation-to-receipt;
  376ms max generation-to-receipt.
- Two actual Node processes, real Redis 6.2 and PostgreSQL 16: 50 clients split
  across both gateways, 10 live deliveries, 500/500; zero errors; 812-byte median;
  150ms max fan-out spread; 443ms max creation-to-receipt; 503ms maximum
  generation-to-receipt. A subsequent run with an explicit replay-ready boundary
  delivered 500/500 with 0 sequence errors, 803-byte median payload, 35ms
  spread, 137ms p95 and 146ms max generation-to-receipt; 34ms p95 and 48ms
  max publication-to-receipt. Cross-gateway disconnect/reconnect replay was
  contiguous (3–5 missed on gateway A, 6–8 on gateway B). These are local tests,
  not a public deployment.
- 400-event deterministic delta reconstruction benchmark, including generated and
  published timestamps: mean 779.3 bytes compact vs 4462.2 bytes full for
  non-reset deltas (82.5% reduction; full reset messages excluded).
- Contract 23/23, engagement SQL integration 16/16, database performance 19/19,
  unit and focused tests 33/33; audit zero vulnerabilities.
- Isolated built browser smoke test: compact replay, live delta, legacy
  fallback, AI text patch, no repeated chat history request, zero exceptions.
  390px viewport passed without overflow; eight local receipt-to-visible-frame samples, P50 21.3ms, P95/max 117.2ms. Not production field data.

Do not claim sub-second production acceptance until the co-located service is
deployed and tested from a direct client network. Free web service cold starts
and quota restrictions remain. nginx compose topology configuration is supplied;
the verification above ran two real gateway processes directly, not Docker/nginx.
