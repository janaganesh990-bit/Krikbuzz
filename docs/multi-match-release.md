# Two-fixture release / stress gates

Default app fixtures: `demo` (existing Chennai Falcons / Mumbai Wolves, all data preserved) and `south-derby` (fictional Bengaluru Strikers / Hyderabad Titans). Each owns independent stored sequence, innings, predictions, leaderboard, chat, evidence, analytics, and a WS room. The shared score writer serializes durable writes, and the shared AI budget still limits commentary enrichment and moderation. A previous-room preference penalty rotates commentary batches across eligible matches.

To pause the added fixture without deleting history, set SIMULATION_MATCH_IDS=demo. No new infrastructure and no DB migration. Additional active fixtures consume additional free storage and quota; monitor usage before adding a third.

## Gates
- CI build, unit and six disposable PostgreSQL integration suites.
- Expanded multi-match integration: 100 simultaneous mixed legacy/compact subscribers, 12 paired deliveries; 20 offline subscribers replay six missed deliveries each; compare reconstructed state to committed ball state; check all 21 canonical Ask intents in the featured fixture, separate chat and predictions, over settlement, roster persistence through innings/cycle, and restart. Provider mocked for quota fairness; no external AI requests in integration.
- Live: two benchmark processes concurrently, each TEST_CLIENTS=50 TEST_BALLS=10, TEST_MATCH_ID=demo and south-derby, respectively. TEST_BASE_URL=<live-service> TEST_USE_ENV_PROXY=1 if proxy required. Run npm run test:benchmark. Legacy protocol verifies evaluator compatibility; compact protocol is independently covered by integration.
- Read-only reconnect soak: TEST_BASE_URL=<live-service> TEST_MATCH_IDS=demo,south-derby TEST_RECONNECT_CLIENTS=10 TEST_MISSED_BALLS=4 node --import tsx tests/reconnect-stress.ts.

The one-second target is tested for both live rooms; network/geographic variability and cold starts are not eliminated. Replayed balls are older by intentional disconnection; replay latency is measured separately. No claims beyond the measured samples.
