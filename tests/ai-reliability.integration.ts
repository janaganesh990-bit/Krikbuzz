/** Independent AI reliability regression against disposable loopback PostgreSQL.
 * No provider network, credentials, or production records are used. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import express from 'express';
import pg from 'pg';
import request from 'supertest';
import {migrateCore} from '../server/src/db.js';
import {createCore} from '../server/src/core.js';
import {requireAuth} from '../server/src/auth.js';
import {createEngagement,migrateEngagement} from '../server/src/engagement.js';
import {createGroqBudget,migrateGroqBudget,GroqBudgetError} from '../server/src/groq-budget.js';
import {registerAiStatus} from '../server/src/ai-status.js';

const url=process.env.TEST_DATABASE_URL;
if(!url||!['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname))
  throw new Error('Set TEST_DATABASE_URL to disposable loopback PostgreSQL');
const schema='ai_test_'+randomUUID().replaceAll('-','');
const control=new pg.Pool({connectionString:url});
await control.query('CREATE SCHEMA '+schema);
const poolOptions={connectionString:url,options:'-c search_path='+schema,max:8};
const pool=new pg.Pool(poolOptions),otherPool=new pg.Pool(poolOptions);
const keys=['GROQ_API_KEY','GROQ_REQUESTS_PER_MINUTE','GROQ_REQUESTS_PER_DAY','GROQ_COMMENTARY_REQUESTS_PER_MINUTE','GROQ_COMMENTARY_REQUESTS_PER_DAY','GROQ_COMMENTARY_MIN_INTERVAL_MS','COMMENTARY_QUEUE_LIMIT','COMMENTARY_BATCH_SIZE','COMMENTARY_MAX_AGE_SECONDS','COMMENTARY_MAX_ATTEMPTS','EVENT_BUS','SCORING_WRITER','SIMULATION_MATCH_IDS','ADMIN_EMAIL','ADMIN_PASSWORD','NODE_ENV','JWT_SECRET'] as const;
const oldEnv=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
Object.assign(process.env,{GROQ_API_KEY:'test-fixture-not-real',GROQ_REQUESTS_PER_MINUTE:'3',GROQ_REQUESTS_PER_DAY:'5',GROQ_COMMENTARY_REQUESTS_PER_MINUTE:'2',GROQ_COMMENTARY_REQUESTS_PER_DAY:'3',GROQ_COMMENTARY_MIN_INTERVAL_MS:'0',COMMENTARY_QUEUE_LIMIT:'5',COMMENTARY_BATCH_SIZE:'2',COMMENTARY_MAX_AGE_SECONDS:'120',COMMENTARY_MAX_ATTEMPTS:'2',SIMULATION_MATCH_IDS:'demo',NODE_ENV:'test',JWT_SECRET:'test-only-secret-'+randomUUID()});
for(const k of ['EVENT_BUS','SCORING_WRITER','ADMIN_EMAIL','ADMIN_PASSWORD'] as const)delete process.env[k];
const originalFetch=globalThis.fetch;
const calls:{type:string;seqs:number[]}[]=[];
let failure:429|503|null=null;
globalThis.fetch=async(input,init)=>{
  assert.equal(String(input),'https://api.groq.com/openai/v1/chat/completions','only mocked provider can be called');
  const payload=JSON.parse(String(init?.body));
  const data=JSON.parse(payload.messages[1].content);
  calls.push({type:data.deliveries?'commentary':data.question?'ask':'moderation',seqs:data.deliveries?.map((b:any)=>Number(b.seq))??[]});
  if(failure===429)return new Response('{}',{status:429,headers:{'Retry-After':'120'}});
  if(failure===503)return new Response('{}',{status:503});
  const answer=data.deliveries?{choices:data.deliveries.map((b:any)=>({seq:b.seq,style:'compact'}))}:
    data.question?{intent:'top_scorer'}:{decision:'allow',reason:'safe'};
  return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)}}]}),{status:200});
};
let checks=0;
const check=(value:unknown,reason:string)=>{assert(value,reason);checks++};
const denied=async(fn:()=>Promise<unknown>,reason?:string)=>{
  await assert.rejects(fn,e=>e instanceof GroqBudgetError&&(!reason||e.reason===reason));checks++;
};
const resetBudget=()=>pool.query("UPDATE groq_budget_state SET requests='[]'::jsonb,blocked_until_ms=0 WHERE id='global'");
const state=async()=>{const r=await pool.query("SELECT requests,blocked_until_ms FROM groq_budget_state WHERE id='global'");assert.equal(r.rowCount,1);return r.rows[0]};
const app=express(),server=createServer(app);app.use(express.json());
let core:Awaited<ReturnType<typeof createCore>>|undefined;
const events:any[]=[];
const dot={runs:1,batRuns:1,extras:0,extraType:null,legal:true,wicket:false};
const jobs=async()=> (await pool.query('SELECT seq::int,status,attempts,fallback_reason FROM ai_jobs ORDER BY seq')).rows;
const ballRows=async()=> (await pool.query('SELECT seq::int,payload FROM balls ORDER BY seq')).rows;
try{
  await migrateCore(pool);await migrateEngagement(pool);await migrateGroqBudget(pool);
  const budget=createGroqBudget(pool),anotherBudget=createGroqBudget(otherPool);
  // Atomic, shared rolling limits and reserved interactive capacity.
  const simultaneous=await Promise.allSettled(Array.from({length:8},(_,i)=>(i%2?budget:anotherBudget).reserve('commentary')));
  check(simultaneous.filter(r=>r.status==='fulfilled').length===2,'exactly two concurrent commentary requests allowed across independent pools');
  check(simultaneous.filter(r=>r.status==='rejected').every(r=>r.reason instanceof GroqBudgetError),'excess parallel requests explicitly denied');
  await anotherBudget.reserve('interactive');
  check((await state()).requests.length===3,'interactive reservation preserved after commentary limit');
  await denied(()=>budget.reserve('interactive'),'minute-limit');
  check((await state()).requests.length===3,'denied requests do not consume budget');
  const before=await state();
  await pool.query("UPDATE groq_budget_state SET requests=$1::jsonb WHERE id='global'",[JSON.stringify(before.requests.map((r:any)=>({...r,at:Date.now()-61_000})))]);
  await budget.reserve('commentary');
  await denied(()=>anotherBudget.reserve('commentary'),'commentary-reserve');
  await anotherBudget.reserve('interactive');
  await denied(()=>budget.reserve('interactive'),'day-limit');
  check((await state()).requests.length===5,'rolling minute resets without resetting daily consumption');
  await resetBudget();
  process.env.GROQ_COMMENTARY_MIN_INTERVAL_MS='5000';
  await budget.reserve('commentary');
  await denied(()=>createGroqBudget(otherPool).reserve('commentary'),'commentary-pace');
  await anotherBudget.reserve('interactive');
  check((await state()).requests.length===2,'pacing persists across budget objects without blocking reserved interactive capacity');
  process.env.GROQ_COMMENTARY_MIN_INTERVAL_MS='0';
  await resetBudget();
  // Cooldown identity persists through a separate object and DB connection pool.
  const started=Date.now();
  await budget.record429(new Headers({'Retry-After':'120'}));
  const blocked=Number((await state()).blocked_until_ms);
  check(blocked>=started+119_000,'provider Retry-After persisted');
  await denied(()=>anotherBudget.reserve('interactive'),'cooldown');
  await denied(()=>createGroqBudget(otherPool).reserve('commentary'),'cooldown');
  await anotherBudget.record429(new Headers({'Retry-After':'1'}));
  check(Number((await state()).blocked_until_ms)>=blocked,'shorter later cooldown cannot reduce existing block');
  check((await state()).requests.length===0,'cooldown denials do not reserve provider calls');
  // Reset through local fixture only; production code may not bypass cooldown.
  await resetBudget();
  const closedPool=new pg.Pool(poolOptions);await closedPool.end();
  await denied(()=>createGroqBudget(closedPool).reserve('interactive'),'storage-unavailable');
  // Worker tests use normal conservative production-equivalent upper bounds.
  Object.assign(process.env,{GROQ_REQUESTS_PER_MINUTE:'6',GROQ_REQUESTS_PER_DAY:'80',GROQ_COMMENTARY_REQUESTS_PER_MINUTE:'4',GROQ_COMMENTARY_REQUESTS_PER_DAY:'40'});
  process.env.ADMIN_EMAIL='admin-fixture@example.test';process.env.ADMIN_PASSWORD='TestOnlyAdminPassword!';
  registerAiStatus(app,pool);
  const engagement=createEngagement({pool,app,requireAuth:requireAuth(pool),broadcast:(_id,event)=>events.push(event)});
  core=await createCore(app,server,pool,{onBall:engagement.onBall});
  for(let i=0;i<9;i++)await core.simulate('demo',dot);
  // Make ordering deterministic independently of workstation timer granularity.
  await pool.query("UPDATE ai_jobs SET created_at=clock_timestamp()-(10-seq)*interval '1 second'");
  await pool.query("UPDATE ai_jobs SET created_at=clock_timestamp()-interval '3 minutes' WHERE seq=1");
  await pool.query('UPDATE ai_jobs SET attempts=2 WHERE seq=2');
  await engagement.processJobs();
  check(calls.length===1&&calls[0].type==='commentary','worker makes one bounded provider request');
  check(calls[0].seqs.slice().sort((a,b)=>a-b).join(',')==='8,9','newest available deliveries selected first');
  const firstJobs=await jobs();
  check(firstJobs.find(j=>j.seq===1)?.status==='fallback'&&firstJobs.find(j=>j.seq===1)?.fallback_reason==='stale','stale pending job terminalized');
  check(firstJobs.find(j=>j.seq===2)?.status==='fallback'&&firstJobs.find(j=>j.seq===2)?.fallback_reason==='attempts_exhausted','retry-exhausted job terminalized');
  check(firstJobs.filter(j=>j.fallback_reason==='superseded').length>=2,'queue cap terminalizes superseded work');
  check(firstJobs.filter(j=>['pending','running'].includes(j.status)).length<=5,'bounded active queue');
  check(firstJobs.filter(j=>j.status==='done').map(j=>j.seq).join(',')==='8,9','selected successful jobs completed');
  const firstBalls=await ballRows();
  check(firstBalls.map(b=>b.seq).join(',')==='1,2,3,4,5,6,7,8,9','all deliveries retained in exact sequence');
  check(firstBalls.filter(b=>b.payload.commentarySource==='groq').map(b=>b.seq).join(',')==='8,9','only successful provider-generated labels applied');
  check(events.filter(e=>e.type==='commentary').map(e=>Number(e.seq)).sort((a,b)=>a-b).join(',')==='8,9','no false AI commentary broadcasts');
  failure=429;
  await engagement.processJobs();
  check(calls.length===2&&calls[1].type==='commentary','actual mocked 429 reaches provider once');
  check(Number((await state()).blocked_until_ms)>Date.now(),'real provider response updates shared cooldown');
  check((await ballRows()).filter(b=>b.payload.commentarySource==='groq').length===2,'429 preserves deterministic fallback labels');
  const restartedApp=express(),restarted=createEngagement({pool:otherPool,app:restartedApp,requireAuth:requireAuth(otherPool),broadcast:(_id,event)=>events.push(event)});
  // Simulate continued match traffic during a provider-wide cooldown.
  for(let i=0;i<12;i++)await core.simulate('demo',dot);
  await restarted.processJobs();await engagement.processJobs();
  check(calls.length===2,'parallel/restarted workers obey persisted provider cooldown, no duplicate request');
  check((await jobs()).filter(j=>['pending','running'].includes(j.status)).length<=5,'queue remains bounded during cooldown');
  const api=request(app);
  const fan=await api.post('/api/auth/signup').send({name:'AI fixture',email:'fixture@example.test',password:'TestOnlyPassword!'});
  assert.equal(fan.status,201);const auth='Bearer '+fan.body.token;
  const statusRoute='/api/admin/ai/status';
  check((await api.get(statusRoute)).status===401,'AI diagnostics require authentication');
  check((await api.get(statusRoute).set('Authorization',auth)).status===403,'AI diagnostics require admin role');
  const admin=await api.post('/api/auth/login').send({email:process.env.ADMIN_EMAIL,password:process.env.ADMIN_PASSWORD});
  assert.equal(admin.status,200);const adminAuth='Bearer '+admin.body.token;
  await pool.query("UPDATE ai_jobs SET last_error='sensitive-provider-error-fixture' WHERE seq=1");
  const admissions=JSON.stringify((await state()).requests),callCount=calls.length;
  const diagnostic=await api.get(statusRoute).set('Authorization',adminAuth);
  check(diagnostic.status===200&&diagnostic.body.configured===true&&diagnostic.body.budget.blockedUntil&&Array.isArray(diagnostic.body.queue),'admin sees sanitized cooldown/queue diagnostics');
  check(diagnostic.headers['cache-control']==='no-store'&&!JSON.stringify(diagnostic.body).includes('sensitive-provider-error-fixture')&&!JSON.stringify(diagnostic.body).includes('test-fixture-not-real'),'diagnostics do not expose raw provider errors or credentials');
  check(JSON.stringify((await state()).requests)===admissions&&calls.length===callCount,'diagnostics do not consume provider budget');
  const answer=await api.post('/api/matches/demo/ask').set('Authorization',auth).send({question:'Who is the top scorer?'});
  check(answer.status===200&&answer.body.source==='deterministic'&&/runs/.test(answer.body.answer),'known Ask remains grounded and labeled deterministic during cooldown');
  const unsafe=await api.post('/api/matches/demo/chat').set('Authorization',auth).send({text:'A fine cricket match!'});
  const abuse=await api.post('/api/matches/demo/chat').set('Authorization',auth).send({text:'You idiot'});
  check(unsafe.status===503&&abuse.status===422,'provider moderation unavailable fails closed; obvious abuse remains blocked');
  check(calls.length===2,'cooldown-safe Ask and moderation never call provider');
  check((await api.get('/api/matches/demo/chat')).body.messages.length===0,'unmoderated message not persisted');
  const preset=await api.post('/api/matches/demo/chat').set('Authorization',auth).send({text:'Great shot!'});
  check(preset.status===201&&preset.body.message.text==='Great shot!','exact pre-approved reaction works when AI is unavailable');
  check((await pool.query("SELECT moderation_source FROM chat_messages WHERE id=$1",[preset.body.message.id])).rows[0].moderation_source==='preset','reaction explicitly recorded as preset not AI');
  const altered=await api.post('/api/matches/demo/chat').set('Authorization',auth).send({text:'Great shot! extra unmoderated text'});
  check(altered.status===503,'adding arbitrary text cannot bypass AI moderation');
  check((await api.get('/api/matches/demo/chat')).body.messages.length===1&&calls.length===2,'only fixed reaction persisted without provider calls');
  // Recover from provider outage without waiting 120 seconds in CI.
  await resetBudget();failure=null;
  await pool.query("UPDATE ai_jobs SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE status='pending'");
  await restarted.processJobs();
  check(calls.length===3&&(await ballRows()).filter(b=>b.payload.commentarySource==='groq').length>2,'fresh AI jobs recover after cooldown expiration');
  const numbersBefore=(await ballRows()).map(b=>[b.seq,b.payload.runs,b.payload.legalBalls]);
  delete process.env.GROQ_API_KEY;
  await core.simulate('demo',dot);await engagement.processJobs();
  check(calls.length===3,'disabled provider consumes no requests');
  check((await jobs()).filter(j=>['pending','running'].includes(j.status)).length===0,'disabled provider does not accumulate queued work after housekeeping');
  const last=await ballRows();
  check(last.length===22&&last.every((r,i)=>r.seq===i+1),'continued scoring persists all 22 balls across AI failures');
  check(JSON.stringify(last.slice(0,-1).map(b=>[b.seq,b.payload.runs,b.payload.legalBalls]))===JSON.stringify(numbersBefore),'commentary never changes scoring facts');
  await resetBudget();
  process.env.GROQ_API_KEY='test-fixture-not-real';
  await core.simulate('demo',dot);
  process.env.NODE_ENV='production';
  let viewers=false;
  const audienceWorker=createEngagement({pool,app:express(),requireAuth:requireAuth(pool),broadcast:()=>{},hasAudience:()=>viewers});
  await audienceWorker.processJobs();
  check(calls.length===3,'idle single-server production does not spend Groq budget on commentary');
  viewers=true;await audienceWorker.processJobs();
  check(calls.length===4&&(await ballRows()).at(-1)?.payload.commentarySource==='groq','connected audience triggers actual provider enrichment');
  console.log(JSON.stringify({checks,provider:'mocked (no requests)',database:'PostgreSQL',queue:'bounded, fresh-first',budget:'persisted, shared, interactive reserved'},null,2));
}finally{
  globalThis.fetch=originalFetch;
  await core?.stop();
  await otherPool.end();await pool.end();await control.query('DROP SCHEMA '+schema+' CASCADE');await control.end();
  for(const k of keys){const v=oldEnv[k];if(v===undefined)delete process.env[k];else process.env[k]=v;}
}
