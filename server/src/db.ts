import pg from 'pg';
import type { Pool, PoolClient, QueryResult } from 'pg';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { recordCount,recordTiming } from './performance.js';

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
/** The caller can supply a checked-out writer connection holding the advisory lock. */
export async function tx<T>(pool: Pool, fn: (client: PoolClient, lockedMatch?:QueryResult) => Promise<T>,
    options:{client?:PoolClient,label?:string,lockMatchId?:string}={}): Promise<T> {
  const label=options.label||'db';
  const start=performance.now(), acquire=performance.now();
  const c = options.client??await pool.connect();
  recordTiming(label+'.pool_wait_ms',performance.now()-acquire);
  try {
    let lockedMatch:QueryResult|undefined;
    if(options.lockMatchId!==undefined){
      // Simple-protocol batch: two SQL commands, one network round trip. The
      // explicit transaction keeps the row lock until COMMIT, including on a
      // pooled session; escapeLiteral safely quotes the match ID.
      const lockStarted=performance.now();
      const results=await c.query('BEGIN; SELECT seq,state FROM matches WHERE id='+pg.escapeLiteral(options.lockMatchId)+' FOR UPDATE') as unknown as QueryResult[];
      if(!Array.isArray(results)||results.length!==2||results[0].command!=='BEGIN'||results[1].command!=='SELECT')throw new Error('Unexpected score lock response');
      lockedMatch=results[1];
      recordTiming(label+'.read_lock_ms',performance.now()-lockStarted);
    }else await c.query('BEGIN');
    const out = await fn(c,lockedMatch);
    const beforeCommit=performance.now();
    await c.query('COMMIT');
    recordTiming(label+'.commit_ms',performance.now()-beforeCommit);
    return out;
  } catch (error) {
    recordCount(label+'.transaction_failed');
    await c.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    recordTiming(label+'.transaction_ms',performance.now()-start);
    if(!options.client)c.release();
  }
}

export const distributedEvents=()=>process.env.EVENT_BUS==='redis';

/** All members of one batch are appended with the corresponding durable write in one transaction.
 * Local mode intentionally does not retain a redundant copy of every published payload.
 */
export async function appendOutboxEvents(c:PoolClient,matchId:string,events:any[]):Promise<void>{
  if(!distributedEvents()||events.length===0)return;
  await c.query(`INSERT INTO event_outbox(match_id,event)
    SELECT $1,value FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS e(value,ord)
    ORDER BY ord`,[matchId,JSON.stringify(events)]);
}
