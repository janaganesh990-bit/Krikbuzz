# Friend frontend integration checkpoint

The supplied `forntend.zip` is an older, full Krikbuzz project snapshot, not a standalone frontend. It contains the Phase 1 server/client, a redesigned landing page, full-page authentication, navigation transitions and illustration assets. It also contains `node_modules`, generated `web/dist`, and a `.env` file. None of those dependency, build or environment files were imported. No archive secrets were read, copied or committed; use the repository's own lockfile and private deployment configuration.

The authoritative base is Phase 3A candidate `b0f4a5f560a70c1847bf8611bfa72b9745b2108d`. The archive predates the shared Groq quota, AI admin diagnostics, historical analytics, trained T20 model, and evidence-linked Ask. Replacing its complete `main.tsx` and server source would remove those features. The merge therefore adopts the supplied visual direction and authentication/navigation design while retaining all newer backend modules, database schema, event replay, analytics, predictions, chat, and grounded answers. No production migration, provider call, hosting changes, or new paid resources are required.

## Release gate

This is an isolated frontend-only candidate stacked on Phase 3A. Keep it out of `main` until the preceding release gates pass and the owner reviews the resulting design. Local tests use disposable PostgreSQL, fixture users and disabled or mocked Groq. Browser screenshots and local timing are not evidence that this frontend is deployed at the existing public link. The previously approved amateur scoring/tournament work is paused for the design integration.

## Baseline regression

The pre-merge Phase 3A build and 61/61 unit tests passed. Independent disposable PostgreSQL run: 150/150 existing integration checks, original HTTP contract 23/23; 50 clients × 10 deliveries = 500/500 with no anomalies (local p95 9 ms, max 11 ms, max spread 6 ms). These demonstrate that the backend being retained works locally; the final UI build and browser tests are recorded below separately.

## Integration and final results

The new homepage uses the contributor's split hero, headline, navigation, match cards and separate login/signup screens. The original Matchday match centre and newer analytics/AI views remain in place. Direct match entry is available at `/?view=match&match=demo` and `/match?match=demo`. Refresh, browser back and guest entry are supported. Unverified third-party illustration assets were not imported; the hero instead displays a real catalog snapshot of the simulated match with a clear label.

Independent verification after integration:
- TypeScript and production Vite build: pass; initial JS 292.19 kB (89.03 kB gzip), lazy analytics chunk 19.21 kB (5.99 kB gzip).
- Unit tests: 64/64 across 14 files.
- Real Chromium against disposable PostgreSQL: 21/21 checks passed, including signup/login, guest entry, direct match link, refresh, back, scoreboard, analytics, authenticated Ask with evidence, responsive 320px and 390px layouts, no uncaught browser exceptions or external browser requests.
- Existing frontend and analytics browser regression scripts passed after updating their direct match entry routes. Frontend receipt-to-frame p95 35.5 ms across eight local samples; this is not end-to-end production latency.

No production deploy or real Groq credential/quota test took place. The independent local WebSocket and database results above are not a guarantee of public hosting latency or large-scale capacity.
