import type { Application, Request, RequestHandler, Response } from 'express'
import type { Pool, PoolClient } from 'pg'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { answerFromFacts, classifyQuestion, generateCommentaryBatch, hasGroq, moderate, renderCommentary } from './ai.js'
import { appendOutboxEvents, distributedEvents, tx } from './db.js'
import { recordCount,recordTiming } from './performance.js'

export type Bucket='0-5'|'6-10'|'11+'
const buckets:Bucket[]=['0-5','6-10','11+']
export const runsBucket=(total:number):Bucket=>total<=5?'0-5':total<=10?'6-10':'11+'
export function predictionPoints(prediction:Bucket, actual:Bucket):number {
  const delta=Math.abs(buckets.indexOf(prediction)-buckets.indexOf(actual))
  return delta===0?10:delta===1?3:0
}
type User={id:string,name:string,email:string,role:string}
const userOf=(req:Request)=>(req as Request & {user:User}).user
type Queryable=Pick<Pool,'query'>|Pick<PoolClient,'query'>
type Context={matchId:string,innings:number,over:number,ball:any,overComplete:boolean,inningsComplete:boolean,overRuns:number,voidOver:boolean}
type Options={pool:Pool,app:Application,requireAuth:RequestHandler,broadcast:(matchId:string,event:any)=>void,
  publishCommitted?:(matchId:string,events:any[])=>void|Promise<void>}
class APIError extends Error { constructor(readonly status:number,message:string){super(message)} }
export async function migrateEngagement(pool:Pool){
  await pool.query(await readFile(new URL('./engagement.sql',import.meta.url),'utf8'))
}
const route=(fn:(req:Request,res:Response)=>Promise<unknown>):RequestHandler=>async(req,res,next)=>{
  try{await fn(req,res)}catch(e){if(e instanceof APIError)res.status(e.status).json({error:e.message});else next(e)}
}
const match=(req:Request)=>String(req.params.id)
const prediction=(row:any)=>({id:row.id,innings:Number(row.innings),over:Number(row.over),bucket:row.bucket,status:row.status,points:Number(row.points),actualBucket:row.actual_bucket,createdAt:row.created_at})
const chatMessage=(row:any)=>({id:row.id,userId:row.user_id,name:row.name,text:row.text,createdAt:row.created_at})
async function getLeaderboard(db:Queryable,matchId:string){
  const r=await db.query(`
    SELECT p.user_id,u.name,COALESCE(SUM(p.points),0)::int AS points,
      COUNT(*) FILTER (WHERE p.status='settled')::int AS predictions,
      COUNT(*) FILTER (WHERE p.status='settled' AND p.points=10)::int AS correct
    FROM predictions p JOIN users u ON p.user_id=u.id WHERE p.match_id=$1
    GROUP BY p.user_id,u.name ORDER BY points DESC,correct DESC,u.name ASC,p.user_id ASC LIMIT 100
  `,[matchId])
  return r.rows.map((p:any,i:number)=>({userId:p.user_id,name:p.name,points:Number(p.points),predictions:Number(p.predictions),correct:Number(p.correct),rank:i+1}))
}
async function exists(db:Queryable,matchId:string){
  const r=await db.query('SELECT 1 FROM matches WHERE id=$1',[matchId])
  if(!r.rowCount)throw new APIError(404,'Match not found')
}
async function getOpenOver(db:Queryable,matchId:string){
  const r=await db.query('SELECT innings,"over" FROM overs WHERE match_id=$1 AND status=\'open\' ORDER BY innings,"over" LIMIT 1',[matchId])
  return r.rows[0]?{innings:Number(r.rows[0].innings),over:Number(r.rows[0].over)}:null
}
export function createEngagement({pool,app,requireAuth,broadcast,publishCommitted}:Options){
  async function publish(id:string,events:any[]){
    if(!events.length)return
    try{
      if(publishCommitted)await publishCommitted(id,events)
      else for(const event of events)broadcast(id,event)
    }catch(e){recordCount('engagement.publish_failed');console.warn('Committed engagement notification failed',e instanceof Error?e.message:'unknown')}
  }
  // Short bounded local cache + single-flight aggregation: a settlement fan-out
  // can cause many clients to request rankings at the same moment. Distributed
  // gateways currently use DB reads to avoid stale ranks across process caches.
  type Leaderboard=Awaited<ReturnType<typeof getLeaderboard>>
  const leaderCache=new Map<string,{expires:number,rows?:Leaderboard,flight?:Promise<Leaderboard>}>()
  function invalidateLeaderboard(id:string){leaderCache.delete(id)}
  async function leaderboard(id:string):Promise<Leaderboard>{
    if(distributedEvents())return getLeaderboard(pool,id)
    const existing=leaderCache.get(id)
    if(existing?.rows&&existing.expires>Date.now()){recordCount('leaderboard.cache_hit');return existing.rows}
    if(existing?.flight){recordCount('leaderboard.coalesced');return existing.flight}
    const entry:{expires:number,rows?:Leaderboard,flight?:Promise<Leaderboard>}={expires:0}
    if(leaderCache.size>=128)leaderCache.delete(leaderCache.keys().next().value!)
    leaderCache.set(id,entry)
    entry.flight=getLeaderboard(pool,id).then(rows=>{
      entry.rows=rows;entry.expires=Date.now()+750
      return rows
    }).finally(()=>{entry.flight=undefined})
    return entry.flight
  }
  app.post('/api/matches/:id/predictions',requireAuth,route(async(req,res)=>{
    const id=match(req),user=userOf(req), {innings,over,bucket}=req.body??{}
    if(!Number.isInteger(innings)||innings<1||!Number.isInteger(over)||over<1||!buckets.includes(bucket))throw new APIError(400,'Valid innings, over and bucket are required')
    const row=await tx(pool,async c=>{
      // Same row as scoring engine: lock serializes first delivery and submission.
      const lock=await c.query('SELECT 1 FROM matches WHERE id=$1 FOR UPDATE',[id])
      if(!lock.rowCount)throw new APIError(404,'Match not found')
      const existing=await c.query('SELECT 1 FROM predictions WHERE user_id=$1 AND match_id=$2 AND innings=$3 AND "over"=$4',[user.id,id,innings,over])
      if(existing.rowCount)throw new APIError(409,'You have already predicted this over')
      const open=await getOpenOver(c,id)
      if(!open||open.innings!==innings||open.over!==over)throw new APIError(409,'Predictions for this over are locked or unavailable')
      const insert=await c.query(`INSERT INTO predictions(id,user_id,match_id,innings,"over",bucket)
       VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,[randomUUID(),user.id,id,innings,over,bucket])
      return prediction(insert.rows[0])
    })
    invalidateLeaderboard(id)
    res.status(201).json({prediction:row})
  }))
  app.get('/api/matches/:id/predictions/me',requireAuth,route(async(req,res)=>{
    const id=match(req);await exists(pool,id)
    const rows=await pool.query('SELECT * FROM predictions WHERE match_id=$1 AND user_id=$2 ORDER BY innings DESC,"over" DESC LIMIT 100',[id,userOf(req).id])
    res.json({predictions:rows.rows.map(prediction),openOver:await getOpenOver(pool,id)})
  }))
  app.get('/api/matches/:id/leaderboard',route(async(req,res)=>{
    const id=match(req);await exists(pool,id)
    res.json({leaderboard:await leaderboard(id)})
  }))
  app.get('/api/matches/:id/chat',route(async(req,res)=>{
    const id=match(req);await exists(pool,id)
    const messages=await pool.query(`SELECT * FROM (
      SELECT c.id,c.user_id,u.name,c.text,c.created_at FROM chat_messages c JOIN users u ON c.user_id=u.id
      WHERE c.match_id=$1 ORDER BY c.created_at DESC,c.id DESC LIMIT 100
    ) history ORDER BY created_at,id`,[id])
    res.json({messages:messages.rows.map(chatMessage)})
  }))
  app.post('/api/matches/:id/chat',requireAuth,route(async(req,res)=>{
    const id=match(req),user=userOf(req),raw=req.body?.text
    if(typeof raw!=='string'||raw.trim().length<1||raw.trim().length>500)throw new APIError(400,'Message length must be 1–500 characters')
    const text=raw.trim();await exists(pool,id)
    // Global per-user rolling attempt limit, atomic across workers; no network call inside lock.
    const attempt=await tx(pool,async c=>{
      await c.query('SELECT 1 FROM users WHERE id=$1 FOR UPDATE',[user.id])
      await c.query("DELETE FROM chat_rate_limits WHERE user_id=$1 AND attempted_at <= clock_timestamp() - interval '10 seconds'",[user.id])
      const r=await c.query('SELECT count(*)::int AS total FROM chat_rate_limits WHERE user_id=$1',[user.id])
      if(Number(r.rows[0].total)>=5)return false
      await c.query('INSERT INTO chat_rate_limits(user_id) VALUES($1)',[user.id]);return true
    })
    if(!attempt){res.setHeader('Retry-After','10');throw new APIError(429,'Rate limit: five messages per ten seconds')}
    let decision
    try{decision=await moderate(text)}catch{throw new APIError(503,'AI moderation is temporarily unavailable. Please try again later.')}
    if(decision.decision==='block')throw new APIError(422,'Message was blocked by moderation')
    const insertSql=`INSERT INTO chat_messages(id,user_id,match_id,text,moderation_source) VALUES($1,$2,$3,$4,$5)
      RETURNING id,user_id,text,created_at`
    const params=[randomUUID(),user.id,id,text,decision.source]
    const message=distributedEvents()?await tx(pool,async c=>{
      const insert=await c.query(insertSql,params)
      const message=chatMessage({...insert.rows[0],name:user.name})
      await appendOutboxEvents(c,id,[{type:'chat',message}])
      return message
    },{label:'chat'}):chatMessage({...((await pool.query(insertSql,params)).rows[0]),name:user.name})
    await publish(id,[{type:'chat',message}]);res.status(201).json({message})
  }))
  app.post('/api/matches/:id/ask',requireAuth,route(async(req,res)=>{
    const id=match(req),question=req.body?.question
    if(typeof question!=='string'||!question.trim()||question.length>500)throw new APIError(400,'Question must contain 1–500 characters')
    await exists(pool,id)
    const classification=await classifyQuestion(question.trim())
    // Snapshot state then bound historic queries to its seq (read committed snapshots cannot see later data).
    const result=await tx(pool,async c=>{
      await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
      const m=await c.query('SELECT state,seq FROM matches WHERE id=$1',[id])
      if(!m.rowCount)throw new APIError(404,'Match not found')
      const state=m.rows[0].state,seq=Number(m.rows[0].seq)
      let previousOver=null
      if(classification.intent==='previous_over'){
        const o=await c.query(`SELECT o."over",o.runs,count(b.seq)::int AS deliveries,
           count(b.seq) FILTER (WHERE b.payload->>'wicket'='true')::int AS wickets
           FROM overs o JOIN balls b ON (o.match_id=b.match_id AND o.innings=b.innings AND o."over"=b."over")
           WHERE o.match_id=$1 AND o.innings=$2 AND o.status='completed' AND b.seq<=$3
           GROUP BY o."over",o.runs ORDER BY o."over" DESC LIMIT 1`,[id,state.innings,seq])
        if(o.rowCount)previousOver={over:Number(o.rows[0].over),runs:Number(o.rows[0].runs),deliveries:Number(o.rows[0].deliveries),wickets:Number(o.rows[0].wickets)}
      }
      return {answer:answerFromFacts(classification.intent,state,previousOver),source:classification.source,asOfSeq:seq}
    })
    res.json(result)
  }))

  /** Called inside the same scoring transaction; publish returned events only after commit. */
  async function onBall(client:PoolClient,ctx:Context):Promise<any[]>{
    const {matchId,innings,over,overComplete,inningsComplete,overRuns,voidOver}=ctx
    // The score SQL already inserted the AI job atomically with the ball.
    // The ordinary delivery incurs zero extra engagement round trips.
    const events:any[]=[]
    if(overComplete||voidOver||inningsComplete){
      const actual=runsBucket(overRuns)
      const settlesCurrent=overComplete&&!voidOver
      await client.query(`
        UPDATE predictions SET status=CASE WHEN "over"=$3 AND $4::boolean THEN 'settled' ELSE 'void' END,
          actual_bucket=CASE WHEN "over"=$3 AND $4::boolean THEN $5 ELSE NULL END,
          points=CASE WHEN "over"<>$3 OR NOT $4::boolean THEN 0 WHEN bucket=$5 THEN 10
            WHEN abs(array_position(ARRAY['0-5','6-10','11+'],bucket)-array_position(ARRAY['0-5','6-10','11+'],$5))=1 THEN 3 ELSE 0 END,
          settled_at=clock_timestamp()
        WHERE match_id=$1 AND innings=$2 AND status='open' AND ("over"=$3 OR $6::boolean)
      `,[matchId,innings,over,settlesCurrent,actual,inningsComplete])
      events.push({type:'prediction_settled',innings,over,bucket:settlesCurrent?actual:null,status:settlesCurrent?'settled':'void'})
    }
    return events
  }

  /** Ranking aggregation after the score commits. Keep legacy leaderboard push
   * alongside the settlement signal; failures cannot delay or undo a delivery. */
  const leaderboardChains=new Map<string,Promise<void>>()
  async function afterBall(ball:any,events:any[]){
    if(!events.some(e=>e.type==='prediction_settled'))return
    const id=String(ball.matchId)
    invalidateLeaderboard(id)
    const previous=leaderboardChains.get(id)??Promise.resolve()
    const task=previous.catch(()=>undefined).then(async()=>{
      const started=performance.now()
      const event={type:'leaderboard',leaderboard:await leaderboard(id)}
      if(distributedEvents())await tx(pool,c=>appendOutboxEvents(c,id,[event]),{label:'leaderboard'})
      await publish(id,[event])
      recordTiming('leaderboard.refresh_ms',performance.now()-started)
    })
    leaderboardChains.set(id,task)
    try{await task}finally{if(leaderboardChains.get(id)===task)leaderboardChains.delete(id)}
  }

  let timer:ReturnType<typeof setInterval>|undefined,working=false
  const maxBatch=Math.min(20,Math.max(1,Number(process.env.COMMENTARY_BATCH_SIZE)||6))
  async function processJobs(){
    if(working||!hasGroq())return
    working=true
    try{
      const jobs=await tx(pool,async c=>{
        const r=await c.query(`
          WITH chosen AS (
            SELECT match_id,seq FROM ai_jobs WHERE
              (status='pending' AND next_attempt_at<=clock_timestamp()) OR (status='running' AND lease_until<=clock_timestamp())
            ORDER BY seq LIMIT $1 FOR UPDATE SKIP LOCKED
          )
          UPDATE ai_jobs j SET status='running',attempts=j.attempts+1,lease_until=clock_timestamp()+interval '45 seconds',updated_at=clock_timestamp()
          FROM chosen c WHERE j.match_id=c.match_id AND j.seq=c.seq
          RETURNING j.match_id,j.seq,j.attempts
        `,[maxBatch])
        return r.rows
      })
      if(!jobs.length)return
      for(const matchId of new Set(jobs.map(j=>String(j.match_id)))){
        const group=jobs.filter(j=>j.match_id===matchId)
        try{
          const found=await pool.query('SELECT seq,payload FROM balls WHERE match_id=$1 AND seq=ANY($2::bigint[]) ORDER BY seq',[matchId,group.map(j=>j.seq)])
          const balls=found.rows.map((r:any)=>({...r.payload,seq:Number(r.seq)}))
          if(balls.length!==group.length)throw new Error('Missing ball payload')
          const result=await generateCommentaryBatch(balls)
          const emitted=await tx(pool,async c=>{
            const out:any[]=[]
            for(const job of group){
              const seq=Number(job.seq),commentary=result.get(seq)
              if(!commentary)throw new Error('Missing generated commentary')
              // Lease generation guard: stale workers cannot overwrite a completed or newer claim.
              const done=await c.query(`WITH leased AS (
                UPDATE ai_jobs SET status='done',lease_until=NULL,last_error=NULL,updated_at=clock_timestamp()
                WHERE match_id=$1 AND seq=$2 AND attempts=$3 AND status='running' RETURNING match_id,seq
              ) UPDATE balls b SET payload=b.payload||jsonb_build_object('commentary',$4::text,'commentarySource','groq')
                FROM leased l WHERE b.match_id=l.match_id AND b.seq=l.seq`,[matchId,seq,job.attempts,commentary])
              if(!done.rowCount)continue
              out.push({type:'commentary',seq,matchId,commentary,commentarySource:'groq'})
            }
            await appendOutboxEvents(c,matchId,out)
            return out
          })
          await publish(matchId,emitted)
        }catch(err){
          // Back off on provider failure; the correct fallback line remains in the ball feed.
          const message=err instanceof Error?err.message:'AI provider failed'
          for(const job of group){
            const wait=Math.min(900,30*2**Math.min(Number(job.attempts)-1,5))
            await pool.query(`UPDATE ai_jobs SET status='pending',lease_until=NULL,last_error=$4,next_attempt_at=clock_timestamp()+($5::int*interval '1 second'),updated_at=clock_timestamp()
               WHERE match_id=$1 AND seq=$2 AND attempts=$3 AND status='running'`,[matchId,job.seq,job.attempts,message.slice(0,200),wait])
          }
        }
      }
    }catch(error){console.warn('Commentary worker failed:',error instanceof Error?error.message:'unknown')}
    finally{working=false}
  }
  function startWorker(){
    if(timer||!hasGroq())return
    const cadence=Math.max(1000,Number(process.env.COMMENTARY_BATCH_INTERVAL_MS)||8000)
    timer=setInterval(()=>void processJobs(),cadence);timer.unref()
    void processJobs()
  }
  function stopWorker(){if(timer){clearInterval(timer);timer=undefined}}
  return {onBall,afterBall,startWorker,stopWorker,processJobs}
}
export {renderCommentary}
