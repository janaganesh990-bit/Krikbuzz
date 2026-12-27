/** Real PostgreSQL regression: multi-match scoring, WebSocket rooms, replay,
 * prediction settlement and chat isolation. Test-only local DB + unique schema.
 * Run: TEST_DATABASE_URL=postgresql://...@127.0.0.1/... node --import tsx tests/multi-match.integration.ts
 * No actual Groq requests or production mutations. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import pg from 'pg';
import request from 'supertest';
import { WebSocket } from 'ws';
import { migrateCore } from '../server/src/db.js';
import { requireAuth } from '../server/src/auth.js';
import { createCore } from '../server/src/core.js';
import { createEngagement, migrateEngagement } from '../server/src/engagement.js';
import {decodeBall} from '../web/src/liveProtocol.js';
import type {Ball} from '../web/src/types.js';
import {ASK_QUESTIONS} from '../shared/ask-questions.js';

const url=process.env.TEST_DATABASE_URL;
if(!url||!['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname))
  throw new Error('Set TEST_DATABASE_URL to a disposable local PostgreSQL database');
const schema='multi_test_'+randomUUID().replaceAll('-','');
const control=new pg.Pool({connectionString:url});
await control.query('CREATE SCHEMA '+schema);
const pool=new pg.Pool({connectionString:url,options:'-c search_path='+schema,max:8});
const keys=['EVENT_BUS','SCORING_WRITER','BALL_INTERVAL_MS','SIMULATION_MATCH_IDS','GROQ_API_KEY','GROQ_COMMENTARY_MIN_INTERVAL_MS','NODE_ENV','JWT_SECRET','ADMIN_EMAIL','ADMIN_PASSWORD'] as const;
const envBefore=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
for(const k of ['EVENT_BUS','SCORING_WRITER','ADMIN_EMAIL','ADMIN_PASSWORD'] as const)delete process.env[k];
process.env.SIMULATION_MATCH_IDS='demo,south-derby,qa-beta';
process.env.BALL_INTERVAL_MS='3000';
process.env.NODE_ENV='test';
process.env.JWT_SECRET='test-only-secret-'+randomUUID();
process.env.GROQ_API_KEY='test-only-fixture-not-real';
process.env.GROQ_COMMENTARY_MIN_INTERVAL_MS='0';
const fetchBefore=globalThis.fetch;
globalThis.fetch=async (_input:any,init:any)=>{
  const payload=JSON.parse(String(init?.body));
  const input=JSON.parse(payload.messages[1].content);
  const result=input.deliveries?{choices:input.deliveries.map((d:any)=>({seq:d.seq,style:'compact'}))}:
    input.question?{intent:'top_scorer'}:{decision:'allow',reason:'safe'};
  return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}),{status:200});
};
const app=express(),server=createServer(app);app.use(express.json());
let core:Awaited<ReturnType<typeof createCore>>|undefined;
const sockets=new Set<WebSocket>();
let checks=0;
const check=(value:unknown,why:string)=>{assert(value,why);checks++};
const dot={runs:0,batRuns:0,extras:0,extraType:null,legal:true,wicket:false};
const single={...dot,runs:1,batRuns:1};
const four={...dot,runs:4,batRuns:4};
const waitFor=async(fn:()=>boolean|Promise<boolean>,why:string,timeout=10000)=>{
  const end=Date.now()+timeout;
  while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,25));}
  assert.fail('Timed out: '+why);
};
function subscribe(id:string,since:number,protocol='legacy'){
  const ws=new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws?matchId=${encodeURIComponent(id)}&since=${since}&protocol=${protocol}`);
  const messages:any[]=[];
  sockets.add(ws);
  ws.on('message',raw=>messages.push(JSON.parse(raw.toString())));
  ws.on('error',()=>{}); // await assertions carry failures without an unhandled error
  return {ws,messages};
}
const balls=(messages:any[])=>messages.filter(m=>m.type==='ball');
const ids=['demo','south-derby','qa-beta'];
try{
  await migrateCore(pool);await migrateEngagement(pool);
  const engagement=createEngagement({pool,app,requireAuth:requireAuth(pool),broadcast:(id,event)=>core?.hub.broadcast(id,event)});
  core=await createCore(app,server,pool,{onBall:engagement.onBall});
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
  const api=request(app);
  const listing=await api.get('/api/matches');
  check(listing.status===200&&listing.body.matches.map((m:any)=>m.id).sort().join(',')===ids.slice().sort().join(','),'configured matches provisioned independently');
  check(listing.body.matches.every((m:any)=>m.seq===0&&m.state.runs===0),'all initial match states start independently');
  check(listing.body.matches.every((m:any)=>m.simulationActive===true),'scheduled matches advertised as active');
  check(listing.body.matches.find((m:any)=>m.id==='south-derby').state.teams.map((t:any)=>t.id).join(',')==='BS,HT','featured fixture has unique rosters');
  const fan=await api.post('/api/auth/signup').send({email:'test@example.test',name:'Test Fan',password:'TestOnlyPassword!'});
  assert.equal(fan.status,201);
  const auth='Bearer '+fan.body.token;
  const predict=(id:string,bucket:string)=>api.post(`/api/matches/${id}/predictions`).set('Authorization',auth).send({innings:1,over:1,bucket});
  const openPredictions=await Promise.all([predict('demo','0-5'),predict('south-derby','6-10'),predict('qa-beta','11+')]);
  check(openPredictions.every(p=>p.status===201),'same fan can independently predict first over in three different matches');
  check((await predict('demo','6-10')).status===409,'duplicate prediction blocked only within same match');
  const streams=ids.map(id=>subscribe(id,0));
  await waitFor(()=>streams.every((s,i)=>s.messages.some(m=>m.type==='ready'&&m.matchId===ids[i])),'three initial subscriptions');
  await Promise.all([core.simulate('south-derby',single),core.simulate('qa-beta',four),core.simulate('demo',dot)]);
  await waitFor(()=>streams.every(s=>balls(s.messages).length===1),'one delivery in each subscription');
  check(streams.every((s,i)=>balls(s.messages).every(b=>b.matchId===ids[i]&&b.seq===1)), 'rooms do not receive other room deliveries');
  check(streams.map(s=>balls(s.messages)[0].score.runs).join(',')==='0,1,4','individual score states diverge correctly');
  for(let i=0;i<5;i++)await core.simulate('south-derby',single);
  await waitFor(()=>balls(streams[1].messages).length===6,'alpha over replay');
  check(balls(streams[0].messages).length===1&&balls(streams[2].messages).length===1,'unrelated matches do not advance when alpha is advanced');
  const predictions=await Promise.all(ids.map(id=>api.get(`/api/matches/${id}/predictions/me`).set('Authorization',auth)));
  check(predictions.every(r=>r.status===200&&r.body.predictions.length===1),'only own-match predictions returned');
  check(predictions.map(r=>r.body.predictions[0].status).join(',')==='open,settled,open','over settlement confined to alpha');
  check(predictions[1].body.predictions[0].actualBucket==='6-10'&&predictions[1].body.predictions[0].points===10,'alpha settles correct six-run bucket');
  const leaders=await Promise.all(ids.map(id=>api.get(`/api/matches/${id}/leaderboard`)));
  check(leaders.every(r=>r.status===200)&&leaders.map(r=>r.body.leaderboard[0].points).join(',')==='0,10,0','leaderboards do not leak alpha points across rooms');
  const histories=await Promise.all(ids.map(id=>api.get(`/api/matches/${id}/balls?since=0`)));
  check(histories.every((r,i)=>r.status===200&&r.body.balls.every((b:any)=>b.matchId===ids[i])),'REST histories are isolated');
  check(histories.map(r=>r.body.balls.length).join(',')==='1,6,1','each match maintains independent sequence history');
  check((await api.get('/api/matches/qa-beta/balls?since=2')).status===400,'cursor from faster match rejected in slower match');
  check((await api.get('/api/matches/nonexistent/balls?since=0')).status===404,'unknown REST match rejected');
  check((await api.post('/api/matches/demo/simulate').set('Authorization',auth)).status===403,'fan still cannot manually score');
  // A reconnect to alpha exclusively gets its missed 3-6, then live #7.
  const replay=subscribe('south-derby',2);
  await waitFor(()=>replay.messages.some(m=>m.type==='ready'),'alpha reconnect');
  check(balls(replay.messages).map(b=>b.seq).join(',')==='3,4,5,6','alpha missed deliveries replay in exact sequence');
  await core.simulate('south-derby',dot);
  await waitFor(()=>balls(replay.messages).length===5,'post-replay live delivery');
  check(balls(replay.messages).every(b=>b.matchId==='south-derby')&&balls(replay.messages).map(b=>b.seq).join(',')==='3,4,5,6,7','no cross-room or duplicate delivery on reconnect');
  for(const id of ids)check((await api.post(`/api/matches/${id}/chat`).set('Authorization',auth).send({text:'Room '+id})).status===201,'mock-moderated message accepted for '+id);
  await waitFor(()=>streams.every(s=>s.messages.filter(m=>m.type==='chat').length===1),'room chat fanout');
  const chats=await Promise.all(ids.map(id=>api.get(`/api/matches/${id}/chat`)));
  check(chats.every((r,i)=>r.status===200&&r.body.messages.length===1&&r.body.messages[0].text==='Room '+ids[i]),'persisted chat histories isolated');
  check(streams.every((s,i)=>s.messages.filter(m=>m.type==='chat').every(m=>m.message.text==='Room '+ids[i])),'realtime chat fanout isolated');
  // Hard gate: 100 simultaneously subscribed clients, mixed legacy/compact.
  // Twenty intentionally disconnect; missed deliveries must replay exactly once.
  const stressIds=['demo','south-derby'];
  const heads=new Map<string,number>((await pool.query('SELECT id,seq FROM matches')).rows.map(r=>[r.id,Number(r.seq)]));
  const stress=stressIds.flatMap(id=>Array.from({length:50},(_,i)=>({id,i,protocol:i%2?'compact':'legacy',...subscribe(id,heads.get(id)!,i%2?'compact':'legacy')})));
  await waitFor(()=>stress.every(s=>s.messages.some(m=>m.type==='ready'&&m.matchId===s.id)),'100 clients ready',20000);
  const wide={runs:1,batRuns:0,extras:1,extraType:'wide' as const,legal:false,wicket:false};
  const outcomes=[wide,four,single,dot,single,four,dot,wide,dot,single,four,dot];
  const expected=new Map<string,any[]>(stressIds.map(id=>[id,[]]));
  const maxReceiptMs:number[]=[];
  for(let n=0;n<outcomes.length;n++){
    const started=Date.now();
    const produced=await Promise.all(stressIds.map(id=>core!.simulate(id,outcomes[n])));
    for(const b of produced)expected.get(b.matchId)!.push(b);
    const online=stress.filter(s=>n<6||s.i>=10);
    await waitFor(()=>online.every(s=>balls(s.messages).length===n+1),'all online clients get paired delivery '+n,3000);
    maxReceiptMs.push(Date.now()-started);
    if(n===5)for(const s of stress.filter(s=>s.i<10))s.ws.terminate();
  }
  const reconnect=stress.filter(s=>s.i<10).map(s=>({...s,...subscribe(s.id,heads.get(s.id)!+6,s.protocol)}));
  await waitFor(()=>reconnect.every(s=>s.messages.some(m=>m.type==='ready')),'20 clients recover',15000);
  function verifyFrames(s:{id:string,messages:any[]},offset:number){
    let prev:Ball|null=null;
    const events=balls(s.messages);
    const wanted=expected.get(s.id)!.slice(offset);
    assert.equal(events.length,wanted.length);
    events.forEach((raw,i)=>{
      assert.equal(raw.matchId,s.id);assert.equal(raw.seq,wanted[i].seq);
      const decoded=decodeBall(raw,prev);assert(decoded,'valid full/compact frame');
      assert.deepEqual(decoded.state,wanted[i].state,'decoded authoritative score');
      prev=decoded;
    });
  }
  for(const s of stress){
    if(s.i<10){
      const frames=balls(s.messages);assert.equal(frames.length,6);
      verifyFrames({...s,messages:[...s.messages,...reconnect.find(r=>r.id===s.id&&r.i===s.i)!.messages]},0);
    }else verifyFrames(s,0);
  }
  check(true,'100 clients received every one of 12 deliveries, including 120 replayed deliveries, with exact reconstructed score');
  check(Math.max(...maxReceiptMs)<1000,'local concurrent generation/receipt under 1 second');
  for(const q of ASK_QUESTIONS){
    const r=await api.post('/api/matches/south-derby/ask').set('Authorization',auth).send({question:q.question});
    check(r.status===200&&r.body.source==='deterministic'&&r.body.evidence?.intent===q.intent,'featured match grounded: '+q.intent);
  }
  const newHistory=await api.get('/api/matches/south-derby/balls?since='+heads.get('south-derby'));
  check(newHistory.body.balls.length===12&&newHistory.body.balls.every((b:any,i:number)=>b.seq===expected.get('south-derby')![i].seq&&b.matchId==='south-derby'),'durable REST delivery history matches live stress window');
  await engagement.processJobs();
  await engagement.processJobs();
  const enriched=await pool.query("SELECT DISTINCT match_id FROM balls WHERE payload->>'commentarySource'='groq'");
  check(stressIds.every(id=>enriched.rows.some(row=>row.match_id===id)),'shared commentary worker enriches both rooms instead of favoring newest room');
  // Force innings/cycle transitions without replacing the fixture roster.
  const wicket={...dot,wicket:true};
  for(let i=0;i<10;i++)await core.simulate('south-derby',wicket);
  const chase=await core.simulate('south-derby',single);
  check(chase.state.teams.map((t:any)=>t.id).join(',')==='BS,HT'&&chase.innings===2&&chase.state.battingTeam.id==='HT','second innings keeps the distinct fixture');
  for(let i=0;i<10;i++)await core.simulate('south-derby',wicket);
  const cycle=await core.simulate('south-derby',dot);
  check(cycle.state.teams.map((t:any)=>t.id).join(',')==='BS,HT'&&cycle.state.cycle===2&&cycle.state.battingTeam.id==='HT','new match cycle keeps the distinct fixture');
  for(const s of [...stress,...reconnect])s.ws.terminate();
  console.log(JSON.stringify({stressClients:100,expectedDeliveries:1200,replayedDeliveries:120,maxLocalPairedReceiptMs:Math.max(...maxReceiptMs)}));
  const snapshot=await pool.query('SELECT id,seq FROM matches ORDER BY id');
  const before=new Map<string,number>(snapshot.rows.map(r=>[r.id,Number(r.seq)]));
  core.start();
  await waitFor(async()=>{const rows=(await pool.query('SELECT id,seq FROM matches')).rows;return rows.every(r=>Number(r.seq)>before.get(r.id)!);},'all three matches automatically advance');
  check(true,'one automatic tick advances all configured matches independently');
  // A deployment reverting to the zero-cost default must preserve history and
  // advertise the extra simulations as inactive, not silently keep scoring them.
  await core.stop();core=undefined;
  const finalBefore=new Map<string,number>((await pool.query('SELECT id,seq FROM matches')).rows.map(r=>[r.id,Number(r.seq)]));
  delete process.env.SIMULATION_MATCH_IDS;
  const defaultApp=express(),defaultServer=createServer(defaultApp);
  core=await createCore(defaultApp,defaultServer,pool,{onBall:engagement.onBall});
  const afterRestart=await request(defaultApp).get('/api/matches');
  check(afterRestart.status===200&&afterRestart.body.matches.length===3&&afterRestart.body.matches.every((m:any)=>m.seq===finalBefore.get(m.id)),'restart preserves all match history and independent sequence watermarks');
  check(afterRestart.body.matches.filter((m:any)=>m.simulationActive).map((m:any)=>m.id).join(',')==='demo','zero-cost default schedules only demo; prior data remains available');
  core.start();
  await waitFor(async()=>Number((await pool.query("SELECT seq FROM matches WHERE id='demo'")).rows[0].seq)>finalBefore.get('demo')!,'demo resumes after config reversion');
  const ended=(await pool.query("SELECT id,seq FROM matches WHERE id<>'demo'")).rows;
  check(ended.every(r=>Number(r.seq)===finalBefore.get(r.id)),'unscheduled historical simulations stay unchanged');
  console.log(JSON.stringify({checks,matches:ids,provider:'mocked',database:'PostgreSQL',websocket:'isolated, ordered reconnect'},null,2));
}finally{
  globalThis.fetch=fetchBefore;
  await core?.stop();
  for(const ws of sockets)ws.terminate();
  if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
  await pool.end();await control.query('DROP SCHEMA '+schema+' CASCADE');await control.end();
  for(const k of keys){const v=envBefore[k];if(v===undefined)delete process.env[k];else process.env[k]=v;}
}
