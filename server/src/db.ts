import pg from 'pg';
import type { Pool, PoolClient } from 'pg';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

/** Validate before connecting so a Supabase API URL never produces a misleading socket timeout. */
export function parseDatabaseUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value.trim()); }
  catch { throw new Error('DATABASE_URL is invalid. Copy the PostgreSQL URI from Supabase Connect > Session pooler.'); }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must begin with postgresql:// or postgres://, not https://. In Supabase use Connect > Session pooler (port 5432), then set the database password in the URI.');
  }
  let password: string;
  try { password = decodeURIComponent(url.password); }
  catch { throw new Error('DATABASE_URL password must be URL-encoded. Encode reserved characters before setting the URI.'); }
  if (!url.hostname || !url.username || !password || /YOUR[-_ ]*PASSWORD|YOUR_DATABASE_PASSWORD|\[.*?PASSWORD.*?\]/i.test(password)) {
    throw new Error('DATABASE_URL lacks valid connection parameters. Use the actual Session pooler URI and replace its password placeholder.');
  }
  return url;
}

export function createPool(): Pool {
  const configured = process.env.DATABASE_URL;
  if (process.env.NODE_ENV === 'production' && !configured) throw new Error('DATABASE_URL required in production');
  const url = parseDatabaseUrl(configured || 'postgresql://krikbuzz:local_dev_only@localhost:5432/krikbuzz');
  const hosted = url.hostname.endsWith('.supabase.co') || url.hostname.endsWith('.pooler.supabase.com');
  if (hosted) {
    // Explicit TLS config: pg connection-string parameters otherwise override the ssl object.
    for (const key of ['sslmode','sslrootcert','sslcert','sslkey','uselibpqcompat']) url.searchParams.delete(key);
  }
  const pool = new pg.Pool({
    connectionString: url.toString(),
    ...(hosted ? {ssl:{rejectUnauthorized:true,...(process.env.DATABASE_SSL_CA ? {ca:process.env.DATABASE_SSL_CA.replace(/\\n/g,'\n')} : {})}} : {}),
    max: Number(process.env.PG_POOL_MAX ?? 10),
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 30000
  });
  pool.on("error", () => console.warn("An idle database connection was lost; pool will reconnect on the next query"));
  return pool;
}
export async function migrateCore(pool: Pool): Promise<void> {
  const sql = await readFile(fileURLToPath(new URL('./schema.sql', import.meta.url)), 'utf8');
  await pool.query(sql);
}
export async function tx<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (error) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    c.release();
  }
}
