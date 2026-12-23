# Security and credential setup

Never commit .env, Groq keys, database passwords, JWT signing secrets or personal tokens. On Windows use PowerShell or a hosting secret manager. Generate JWT_SECRET with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Set ADMIN_EMAIL and a unique ADMIN_PASSWORD. Use an isolated database. Only signup fan roles; verify role on server. Public score streams contain no personal credentials. Use TLS in deployment. Keep AI prompts structured and redact provider errors. No real-money betting.
