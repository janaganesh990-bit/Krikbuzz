# Zero-cost evaluation deployment

**Target:** one Render Free web service (Express API + React build + native WebSockets) and existing Supabase Postgres. No Render database, paid add-ons, or second instance. Render Free sleeps after 15 minutes without inbound traffic; wake-up may take roughly a minute. It is an evaluation deployment, not a guaranteed 24/7 service. On a continuous local machine, the same app can run via Docker/local Node. Avoid artificial keep-alive traffic.

## Database

The Krikbuzz project `taynwlbydgdspskiesqo` was migrated on 23 December 2026: 8 tables, RLS enabled on all, `anon` and `authenticated` have no direct SELECT privilege. The Express API is the only browser interface. No RLS policies are intentional; authenticated website users use our server auth, not Supabase Auth. The Supabase postgres owner connection retains table access. Never enable public policies to fix backend connection failures.

In Supabase dashboard > Connect > Session pooler, copy the actual connection URI, replace the password placeholder privately with the URL-encoded database password, and preserve the exact host/user. Use session mode port 5432; not the REST API project URL or public API key. Our backend verifies TLS by default for Supabase connections. If certificate verification fails, download the project's root CA from Database Settings and set `DATABASE_SSL_CA` to its PEM content in Render's environment settings; never disable verification.

## Deploy

1. Open https://dashboard.render.com/ and sign in via GitHub. Authorize the private `janaganesh990-bit/Krikbuzz` repo. Choose New > Blueprint, select the repo and main. `render.yaml` defines one free Node web service, no add-on DB.
2. Enter `DATABASE_URL`, `GROQ_API_KEY`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` in Render's secret fields. `JWT_SECRET` is generated automatically. If a value requires a paid plan, stop; don't enter billing details. Keep all secrets off GitHub and out of chat. `ADMIN_PASSWORD` must be a strong unique password.
3. Use the default Free plan; confirm the estimate is $0 before clicking deploy. Inspect build/start logs. Use the exact service URL returned by Render. Verify `/api/health` then `/api/matches` and the match UI. Do not run another simulator against this hosted database.
4. Run a 50-client WebSocket test against the actual public URL and check ordered replay, login/permissions and Groq-backed commentary/moderation. Review limitations before declaring mandatory completion.

## Quota and data growth

At a 2.5 s ball cadence there are ~34,560 events/day if continuous. Batching 6 per request still implies at least 5,760 commentary requests/day plus chat/Ask; check account-specific Groq limits before enabling public traffic. Current worker retries failures, never blocks ball delivery, and transparently labels deterministic fallback. Use the Groq console Limits dashboard and Render/Supabase usage dashboards. Event history is retained for required replay; as data grows, monitor database size. Do not delete ball history or use a paid upgrade without approval.

## References
- https://render.com/docs/free
- https://render.com/docs/blueprint-spec
- https://supabase.com/docs/guides/database/connecting-to-postgres
- https://supabase.com/docs/guides/database/psql
- https://console.groq.com/docs/rate-limits
