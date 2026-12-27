# Submission-day authentication hotfix

Windows report: frontend opens, backend starts and delivers balls but signup/signin fail. The original dev proxy targets localhost while the API explicitly listens on 0.0.0.0 (IPv4); localhost may resolve to ::1 on Windows. This is a plausible cause, not a reproduced diagnosis on the owner's Windows PC. The fix pins HTTP and WS proxies to 127.0.0.1, binds the development UI to loopback, validates non-JSON successful responses and auth session payloads, and makes incorrect-password feedback explicit. Production static serving, database, API contracts and app design are unchanged.

Local startup: keep the Windows Docker mapping 127.0.0.1:5433:5432 and .env DATABASE_URL on 127.0.0.1:5433 if 5432 is occupied. Open http://127.0.0.1:5173 when running npm run dev. Production-style npm run build && npm start serves the UI and API together on port 3000.

## Verification
- GitHub original integration CI passed and main includes the prior candidate, with no content differences.
- Fresh TypeScript/Vite production build and 64/64 unit checks passed.
- Real PostgreSQL 16 isolated integration suite: 150/150 checks across six files (16/19/28/45/14/28).
- Real API through Vite development proxy: original contract 23/23, including signup, login, role enforcement, durable score, prediction, moderation fallback, rate limit, replay and grounded answers.
- Chromium 158 real application and database: 17 browser steps/checks including signup, valid bearer session, live WS, wrong password feedback, login and refresh; zero uncaught browser exceptions. Test generated a unique example.test account in a disposable local database only.
- 50 concurrent WebSocket clients through Vite, ten deliveries each: 500/500, zero anomalies, p95 73 ms, max 74 ms, max fanout spread 16 ms (local loopback; simultaneous tests).
- Built frontend and analytics Chromium fixture suites passed, 320px and 390px, replay and offline/cache behavior, zero exceptions.
- First integration run shared the app DB writer lock and timed out; rerun with separate database/no app passed all 150. Browser test retried transient CDP navigation during initial setup; final run passed.

No paid resources, production writes, actual Groq calls or actual hosted latency checks. User's logs show commentary.fallback.provider_disabled; AI credentials and quota still need verification for M6. Public deployment must be smoke tested and 50-client replay verified before submission. The initial Windows symptom requires confirmation on the owner's machine.
