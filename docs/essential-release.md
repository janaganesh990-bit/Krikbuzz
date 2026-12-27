# Krikbuzz Live — essential submission release

Release scope: original mandatory M1–M7, one always-simulated fictional T20 match, the existing Matchday interface, guest access and optional lazy analytics. No amateur scoring/tournaments, new hosting, data migration, or paid resources. The app is a simulated match centre; do not represent simulated scores as real cricket.

## How to run
- Node 22+, PostgreSQL or Docker Compose. Run npm ci, create private .env from .env.example, set DATABASE_URL and stable JWT_SECRET (at least 32 characters), and set GROQ_API_KEY privately if available.
- docker compose up -d db; npm run dev; open http://127.0.0.1:5173. If another DB uses 5432 on Windows, change only the host mapping to 127.0.0.1:5433:5432 and the local .env URI port to 5433.
- For a production-like local run: npm run build; npm start; open http://127.0.0.1:3000.
- Existing public link: https://krikbuzz-live-1qqs.onrender.com. Existing Oregon Render free service, one Node instance, Supabase Postgres; no region migration or paid resources.

## Essential fan flow
Watch live as guest; create account or sign in for predictions/chat/Ask. Live feed, scorecard, prediction windows, virtual points and leaderboard are the main workflows. Optional analytics remains lazy and available. Invalid stored login sessions are cleared only on authoritative 401; transient offline errors do not erase sessions. AI moderation checks free text; explicit abuse is blocked with 422, five attempts/10s enforced. If Groq cannot be reached, only an exact fixed pre-approved reaction can be posted, clearly recorded as preset (not AI). Arbitrary text remains fail-closed.

Score events: simulator -> PostgreSQL transaction (durable sequence and prediction settlement) -> WebSocket fan-out -> client; last seen seq on reconnect -> ordered replay -> live. Numeric answers use stored facts plus evidence sequence, never generated numbers. Each delivery receives immediate deterministic data commentary; Groq selects grounded phrasing asynchronously. Single-instance production now prioritizes active viewing, with default 30s commentary pacing and no provider commentary calls with zero viewers. The existing rolling caps remain at 6 total requests/min and 80/day, of which at most 40/day commentary. Multi-instance Redis retains conservative default pacing. Free provider limits mean full-day every-ball LLM commentary is NOT guaranteed; fallback is explicitly labeled. No limit is bypassed, and unsupported questions are refused.

## Verified before this release change (live deployment 37c8ea9, Dec 27)
- HTTP health 200, matches and ordered replay 200; signup 201, login/me 200, invalid login 401, fan simulation 403.
- Prediction 201, duplicate 409, leaderboard 200. A normal chat was accepted 201 after real moderation, targeted abuse rejected 422.
- Real Ask classification source groq, evidence present; unsupported question refused.
- 50 public concurrent WebSocket clients, 10 balls each: 500/500, p95 485 ms, max 497 ms, max fanout spread 137 ms, zero anomalies (client timestamps from the test network, not a capacity guarantee). Reconnect from seq 10257 received missed 10258–10260 then live 10261 without gaps, in order.
- The recent 34-ball window contained only deterministic fallback because the conservative old pace was budget deferred. AI coverage is an explicit limitation, not a successful per-ball LLM claim.

## Candidate local release verification
- Build succeeded; 65/65 unit tests; 156/156 isolated PostgreSQL integration checks (16,19,28,51,14,28). Added tests for audience gating, no increase in provider caps, allowed fixed reaction, rejection of altered phrase and provenance.
- Real application/Vite/PostgreSQL/Chromium 25 steps/checks, zero uncaught JavaScript errors: actual signup/login, wrong password, real bearer session, live WS, reload, expired-session recovery, chat outage feedback and safe reaction acceptance.
- Built frontend and analytics browser fixture regressions passed; mobile 320/390, cached score/reconnect, history and error isolation. Receipt-to-frame p95 35.4ms in eight local fixture samples.
- The local Windows configuration fix remains necessary when 5432 is occupied. Free Render may sleep or exhaust monthly quota; public service timing is geographically dependent. No production credentials copied or new infrastructure created. Release gate: successful GitHub CI, existing Render deploy live and smoke tests before presenting as final.
