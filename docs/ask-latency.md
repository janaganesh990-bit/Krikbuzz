# Ask the Match reliability and latency checkpoint

## Behaviour
The shared catalogue contains 21 canonical T20 questions. The match-phase-aware UI shows chase questions only during a chase, match results only after completion, and previous-over questions to authenticated fans when at least an over is completed. The current-innings scope is explicit. If a statistic does not exist yet the answer says why; no numerical guesses.

Exact catalogue prompts and conservative aliases use deterministic classification, then calculate an answer from an authoritative stored snapshot. Natural-language questions outside those patterns can use Groq intent classification; its output is validated against the allowed intents, and it never supplies scores or numerical facts. Unsupported requests are refused. Guest sample answers are local scoreboard calculations and marked as not AI. Groq is still used for asynchronous commentary and moderation.

For authenticated Ask, the previous over and match sequence are read in one PostgreSQL statement under a consistent MVCC snapshot. It removes an existence query and transaction setup/commit round trips, without weakening grounding or auth. Previous-over evidence is linked to the recorded delivery sequence range.

## Scoring
The normal delivery uses three network round trips instead of four; the explicit BEGIN and locked score read share one simple-protocol request. The row lock, single batched persistence command, commit, and publication order are unchanged. The score.read_lock_ms metric now includes BEGIN latency. Prediction settlement can require additional statements. No schema or hosting changes.

## Baseline: existing production service
50 clients, 10 shared deliveries, legacy WS protocol, clock calibration via /api/performance/time:
- 500/500 deliveries, zero sequence errors.
- Created-to-receipt p95 522 ms, maximum 527 ms.
- Generation-to-receipt p95 812 ms, maximum 817 ms.
- Publish-to-receipt p95 90 ms.
- Fan-out spread maximum 85 ms.
- Four individual canonical Ask requests: top scorer 5346 ms, run rate 2272 ms, most wickets 2047 ms, previous over 1896 ms (incorrectly refused). These are a small warm-production baseline sample, not a statistically robust percentile.
- Benchmark after deployment using the same client location, protocol and sample size. Network variation and cold starts may affect measurements.

## Verification
Run npm run build, npm test, the six PostgreSQL integration programs in .github/workflows/ci.yml and tests/auth-browser.mjs against an isolated PostgreSQL-backed local app with TEST_EXPECT_GROQ_DISABLED=true. Test the actual public service after deployment with npm run test:benchmark (TEST_CLIENTS=50, TEST_BALLS=10, TEST_PROTOCOL=legacy), and repeat the four Ask prompts.
