/** Isolated real PostgreSQL regression: batched score transaction, atomicity and writer fencing.
 * TEST_DATABASE_URL=postgresql://... node --import tsx tests/database-performance.integration.ts
 * Uses a unique schema, never touches pre-existing match data.
 */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import express from 'express';
import pg from 'pg';
import {migrateCore} from '../server/src/db.js';
import {createCore} from '../server/src/core.js';
import {createEngagement,migrateEngagement} from '../server/src/engagement.js';
import {requireAuth} from '../server/src/auth.js';

const url=process.env.TEST_DATABASE_URL;
if(!url)throw new Error('Set TEST_DATABASE_URL to a disposable PostgreSQL instance');
const schema='perf_test_'+randomUUID().replaceAll('-','');
const control=new pg.Pool({connectionString:url});
await control.query('CREATE SCHEMA '+schema);
const pool=new pg.Pool({connectionString:url,options:'-c search_path='+schema,max:8});
const oldEnv={EVENT_BUS:process.env.EVENT_BUS,SCORING_WRITER:process.env.SCORING_WRITER,BALL_INTERVAL_MS:process.env.BALL_INTERVAL_MS};
delete process.env.EVENT_BUS;delete process.env.SCORING_WRITER;process.env.BALL_INTERVAL_MS='3000';
let measured=false;
const captured:string[]=[];
const wrapped=new WeakSet<object>();
pool.on('acquire',client=>{
  if(wrapped.has(client))return;
  wrapped.add(client);
  const query=client.query.bind(client);
  (client as any).query=(...args:any[])=>{
    if(measured)captured.push(typeof args[0]==='string'?args[0]:args[0].text);
    return (query as any)(...args);
  };
});
const app=express(),server=createServer(app);app.use(express.json());
const dot={runs:0,batRuns:0,extras:0,extraType:null,legal:true,wicket:false};
const wide={runs:1,batRuns:0,extras:1,extraType:'wide' as const,legal:false,wicket:false};
const wicket={...dot,wicket:true};
let core:Awaited<ReturnType<typeof createCore>>|undefined;
let other:Awaited<ReturnType<typeof createCore>>|undefined;
let fail=false;
const broadcasts:any[]=[];
let checks=0;
const check=(v:unknown,label:string)=>{assert(v,label);checks++};
const seq=async()=>Number((await pool.query("SELECT seq FROM matches WHERE id='demo'")).rows[0].seq);
const waitFor=async(test:()=>Promise<boolean>,timeout=8000)=>{
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline){if(await test())return;await new Promise(r=>setTimeout(r,40))}
  throw new Error('Timed out waiting for writer');
};
try{
  await migrateCore(pool);await migrateEngagement(pool);
  const engagement=createEngagement({pool,app,requireAuth:requireAuth(pool),broadcast:(_id,event)=>broadcasts.push(event)});
  core=await createCore(app,server,pool,{
    onBall:async(c,context)=>{if(fail)throw new Error('Injected pre-commit failure');return engagement.onBall(c,context)},
    publishCommitted:(_id,events)=>{broadcasts.push(...events)}
  });
  measured=true;const first=await core.simulate('demo',dot);measured=false;
  check(captured.length===3,'ordinary ball uses three DB round trips including BEGIN and COMMIT');
  check(captured[0].startsWith('BEGIN; SELECT')&&captured[0].includes('FOR UPDATE')&&captured[1].includes('WITH current_over')&&captured[2]==='COMMIT','transaction retains row lock and batched write');
  check(typeof first.generatedAt==='string'&&Date.parse(first.generatedAt)<=Date.parse(first.createdAt),'generation and ball timestamps ordered');
  check((await pool.query("SELECT count(*)::int AS n FROM ai_jobs WHERE match_id='demo' AND seq=1")).rows[0].n===1,'AI job created atomically');
  check((await pool.query('SELECT count(*)::int AS n FROM event_outbox')).rows[0].n===0,'zero-cost local mode does not duplicate history into outbox');
  const overRows=async()=> (await pool.query('SELECT innings,"over",status,runs FROM overs ORDER BY innings,"over"')).rows;
  check((await overRows()).map(r=>r.status).join(',')==='locked,open','first delivery locks current and opens next over');
  await core.simulate('demo',wide);
  for(let i=0;i<5;i++)await core.simulate('demo',dot);
  check((await overRows()).find(r=>r.innings===1&&r.over===1)?.runs===1,'wide included in completed over runs');
  check((await overRows()).find(r=>r.innings===1&&r.over===1)?.status==='completed','six legal balls settle current over');
  check(broadcasts.some(e=>e.type==='prediction_settled'&&e.over===1&&e.bucket==='0-5'),'settlement emitted after commit');
  const before=await seq();const beforeEvents=broadcasts.length;
  fail=true;await assert.rejects(core.simulate('demo',dot),/Injected pre-commit failure/);fail=false;
  check(await seq()===before&&broadcasts.length===beforeEvents,'rollback neither advances score nor publishes');
  check((await pool.query('SELECT count(*)::int AS n FROM balls WHERE seq>$1',[before])).rows[0].n===0,'rollback removes ball row');
  check((await pool.query('SELECT count(*)::int AS n FROM ai_jobs WHERE seq>$1',[before])).rows[0].n===0,'rollback removes AI job');
  for(let i=0;i<10;i++)await core.simulate('demo',wicket);
  const overs=await overRows();
  check(overs.filter(r=>r.innings===1&&r.status==='open').length===0,'innings completion voids future old windows');
  check(overs.some(r=>r.innings===2&&r.over===1&&r.status==='open'),'new innings prediction window created');
  const next=await core.simulate('demo',dot);
  check(next.innings===2&&next.score.runs===0&&next.score.wickets===0&&next.score.overs==='0.1','next innings starts with correct score');
  const prior=await seq();
  // Enable distributed event persistence. Scoring writer now requires its session
  // lease; an otherwise identical second gateway cannot produce a competing ball.
  process.env.EVENT_BUS='redis';
  core.start();
  await waitFor(async()=>await seq()===prior+1);
  const outbox=(await pool.query('SELECT event FROM event_outbox ORDER BY id')).rows.map(r=>r.event);
  check(outbox.some(e=>e.type==='ball'&&e.seq===prior+1),'committed distributed ball is recoverable from outbox');
  const otherApp=express(),otherServer=createServer(otherApp);
  other=await createCore(otherApp,otherServer,pool,{onBall:engagement.onBall,publishCommitted:()=>{}});
  other.start();
  // Wait for the competing ticker to attempt acquisition.
  await new Promise(r=>setTimeout(r,500));
  await assert.rejects(other.simulate('demo',dot),/writer is not ready/);checks++;
  check(await seq()===prior+1,'only lease holder advances score');
  await core.stop();core=undefined;
  await waitFor(async()=>await seq()>prior+1);
  check(await seq()===prior+2,'new writer takes over without a sequence gap');
  console.log(JSON.stringify({checks,ordinaryBallSqlStatements:4,ordinaryBallDbRoundTrips:captured.length,writerFencing:'passed',database:'PostgreSQL'},null,2));
}finally{
  await core?.stop();await other?.stop();await pool.end();
  await control.query('DROP SCHEMA '+schema+' CASCADE');await control.end();
  for(const [k,v] of Object.entries(oldEnv)){if(v===undefined)delete process.env[k];else process.env[k]=v}
}
