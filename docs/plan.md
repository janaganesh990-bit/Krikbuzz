# Krikbuzz Live — approved execution scope

- Sprint: 23–26 December 2026. Budget zero. Mandatory M1–M7 first.
- Stack: React/TypeScript/Vite, Express, PostgreSQL, native ws, Groq.
- Demo: fictional T20 teams, immutable sequence across match cycles, ~2.5 s tick.
- Ownership: lead integration/devops/tests; backend cricket/auth/ws/database; engagement AI/chat/predictions; frontend matching actual contracts.
- Zero-cost hosting and Groq quota are release constraints, not proven claims. No paid resources without user approval. No fake metrics or AI outputs.
- Tests: exact REST contract, valid legal-ball rules, replay during concurrent deliveries, prediction locks and uniqueness, rate limit/moderation, grounded stats, 50 independent sockets, restart recovery.

## Implementation choices

Direct parameterized `pg` SQL rather than Drizzle manages scoring/prediction locks; Node's scrypt (N=32768, r=8, p=3) and signed JWT replace the originally proposed Argon2id dependency. The frontend uses native React state and custom responsive CSS rather than optional Zustand, Tailwind and Radix to keep initial implementation simpler. These preserve mandatory behavior; no claim is made that optional libraries are used.
