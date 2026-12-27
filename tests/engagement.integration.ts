/**
 * Integration tests against a real PostgreSQL instance.
 * Creates and removes a unique schema, never edits existing demo data.
 * Run: TEST_DATABASE_URL=postgresql://... node --import tsx tests/engagement.integration.ts
 * Groq calls are explicitly mocked; no real API requests or quota consumed.
 */
import assert from 'node:assert/strict'
import express from 'express'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import request from 'supertest'
import { migrateCore } from '../server/src/db.js'
import { requireAuth } from '../server/src/auth.js'
import { createCore } from '../server/src/core.js'
import { createEngagement, migrateEngagement } from '../server/src/engagement.js'
const url=process.env.TEST_DATABASE_URL
if(!url)throw new Error('Set TEST_DATABASE_URL to a disposable PostgreSQL instance')
const schema='engagement_test_'+randomUUID().replaceAll('-','')
const control=new pg.Pool({connectionString:url})
await control.query('CREATE SCHEMA '+schema)
const pool=new pg.Pool({connectionString:url,options:'-c search_path='+schema})
const app=express();app.use(express.json())
const server=createServer(app)
const originalFetch=globalThis.fetch,originalKey=process.env.GROQ_API_KEY
let core:Awaited<ReturnType<typeof createCore>>|undefined
const events:any[]=[]
let checks=0
function check(value:unknown,reason:string){assert(value,reason);checks++}
try{
  await migrateCore(pool);await migrateEngagement(pool)
  const engagement=createEngagement({pool,app,requireAuth:requireAuth(pool),broadcast:(id,event)=>{events.push(event);core?.hub.broadcast(id,event)}})
  core=await createCore(app,server,pool,{onBall:engagement.onBall})
  const fan=async(n:number)=>{const response=await request(app).post('/api/auth/signup').send({email:`test${n}@example.test`,name:`Test ${n}`,password:'TestOnlyPassword!'});assert.equal(response.status,201);return response.body.token as string}
  const tokens=await Promise.all([fan(1),fan(2),fan(3),fan(4)])
  const predict=(token:string,over:number,bucket:string)=>request(app).post('/api/matches/demo/predictions').set('Authorization','Bearer '+token).send({innings:1,over,bucket})
  const results=await Promise.all([predict(tokens[0],1,'0-5'),predict(tokens[1],1,'6-10'),predict(tokens[2],1,'11+')])
  check(results.every(r=>r.status===201),'all initial predictions accepted')
  const wide={runs:1,batRuns:0,extras:1,extraType:'wide' as const,legal:false,wicket:false}
  const single={runs:1,batRuns:1,extras:0,extraType:null,legal:true,wicket:false}
  await core.simulate('demo',wide)
  check((await predict(tokens[3],1,'6-10')).status===409,'wide locks current over')
  const dup=await Promise.all([predict(tokens[3],2,'6-10'),predict(tokens[3],2,'11+')])
  check(dup.map(r=>r.status).sort().join(',')==='201,409','concurrent duplicate prediction rejected')
  for(let i=0;i<6;i++)await core.simulate('demo',single)
  const leaderboard=await request(app).get('/api/matches/demo/leaderboard')
  check(leaderboard.status===200,'leaderboard available')
  const scores=leaderboard.body.leaderboard.filter((row:any)=>row.predictions===1).map((row:any)=>row.points).sort((a:number,b:number)=>a-b)
  check(scores.join(',')==='3,3,10','settlement includes wide; correct 7-run bucket')
  const settled=await pool.query('SELECT status,actual_bucket,points FROM predictions WHERE "over"=1')
  check(settled.rows.every(r=>r.status==='settled'&&r.actual_bucket==='6-10'),'settlement stored atomically')
  // Actual Groq network not exercised. Mock strict response shapes precisely.
  process.env.GROQ_API_KEY='integration-fixture-not-a-real-key'
  globalThis.fetch=async(_input:any,init:any)=>{
    const payload=JSON.parse(String(init.body))
    const data=JSON.parse(payload.messages[1].content)
    const result=data.deliveries?{choices:data.deliveries.map((d:any)=>({seq:d.seq,style:'compact'}))}:
      data.question?{intent:'top_scorer'}:{decision:'allow',reason:'safe'}
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}),{status:200})
  }
  const chat=(text:string)=>request(app).post('/api/matches/demo/chat').set('Authorization','Bearer '+tokens[3]).send({text})
  check((await chat('What a great match!')).status===201,'mock moderated approved message accepted')
  check((await chat('you idiot')).status===422,'abusive chat denied')
  for(let i=0;i<3;i++)check((await chat('Great cricket '+i)).status===201,'approved chat under rate limit')
  check((await chat('Another message')).status===429,'rolling sixth attempt blocked')
  const chatHistory=await request(app).get('/api/matches/demo/chat')
  check(chatHistory.body.messages.length===4&&chatHistory.body.messages.every((m:any)=>!m.text.includes('idiot')),'only approved messages persisted')
  await engagement.processJobs()
  const stored=await pool.query("SELECT count(*)::int AS total FROM balls WHERE payload->>'commentarySource'='groq'")
  check(stored.rows[0].total>0,'commentary worker updates persisted balls')
  check(events.some(e=>e.type==='commentary'&&e.commentarySource==='groq'),'commentary updates broadcast')
  const answer=await request(app).post('/api/matches/demo/ask').set('Authorization','Bearer '+tokens[3]).send({question:'Who is the top scorer?'})
  check(answer.status===200&&answer.body.source==='deterministic'&&answer.body.answer.includes('runs'),'canonical grounded Q&A bypasses provider')
  const paraphrase=await request(app).post('/api/matches/demo/ask').set('Authorization','Bearer '+tokens[3]).send({question:'Who leads the batting?'})
  check(paraphrase.status===200&&paraphrase.body.source==='groq'&&paraphrase.body.answer===answer.body.answer,'Groq paraphrase uses identical grounded facts')
  console.log(JSON.stringify({checks,provider:'mocked',database:'PostgreSQL'},null,2))
}finally{
  globalThis.fetch=originalFetch
  if(originalKey===undefined)delete process.env.GROQ_API_KEY;else process.env.GROQ_API_KEY=originalKey
  await core?.stop()
  await pool.end()
  await control.query('DROP SCHEMA '+schema+' CASCADE')
  await control.end()
}
