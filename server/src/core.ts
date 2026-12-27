import type { Express } from 'express';
import type { Server } from 'node:http';
import type { Pool,PoolClient } from 'pg';
import { appendOutboxEvents,distributedEvents,tx } from './db.js';
import { recordCount,recordTiming } from './performance.js';
import { setupAuth,provisionAdmin,requireAdmin } from './auth.js';
import { createHub } from './realtime.js';
import { initialState,teamsForMatch,advanceInnings,randomOutcome,applyBall,fallbackCommentary } from './scoring.js';
import type { State,BallOutcome } from './scoring.js';
export type BallContext = { matchId:string, innings:number,over:number,ball:any,overComplete:boolean,inningsComplete:boolean,overRuns:number,voidOver:boolean };
type Hooks={
  onBall?:(client:PoolClient,ctx:BallContext)=>Promise<any[]|void>,
  afterBall?:(ball:any,events:any[])=>void|Promise<void>,
  publishCommitted?:(matchId:string,events:any[])=>void|Promise<void>
};
/** Extra simulators are opt-in and bounded to protect free hosting. Demo always runs. */
export function simulationMatchIds(configured=process.env.SIMULATION_MATCH_IDS):string[]{
  const ids=[...new Set(['demo',...(configured??'').split(',').map(id=>id.trim()).filter(Boolean)])];
  if(ids.length>3||ids.some(id=>! /^[a-z0-9][a-z0-9-]{0,31}$/.test(id)))
    throw new Error('SIMULATION_MATCH_IDS must contain at most three total lowercase match IDs (including demo), 1–32 characters each');
  return ids;
}
const matchResponse=(row:any)=>({...row.state,id:row.id,seq:Number(row.seq),status:'live',state:row.state});
async function ensureOver(c:PoolClient,matchId:string,innings:number,over:number){
  await c.query('INSERT INTO overs(match_id,innings,"over",status,runs) VALUES($1,$2,$3,\'open\',0) ON CONFLICT DO NOTHING',[matchId,innings,over]);
}
export async function createCore(app:Express,server:Server,pool:Pool,hooks:Hooks={},configuredMatchIds=process.env.SIMULATION_MATCH_IDS) {
  const matchIds=simulationMatchIds(configuredMatchIds);
  const scheduledIds=new Set(matchIds);
  // Seed missing matches without replacing existing state, sequences or predictions.
  await tx(pool,async c=>{
    for(const matchId of [...matchIds].sort()){
      await c.query('INSERT INTO matches(id,seq,state) VALUES($1,0,$2) ON CONFLICT(id) DO NOTHING',[matchId,JSON.stringify(initialState(1,1,1,[],teamsForMatch(matchId)))]);
      const {rows}=await c.query('SELECT state FROM matches WHERE id=$1 FOR UPDATE',[matchId]);
      const state=rows[0].state as State;
      if(state.predictionOver!==null) await ensureOver(c,matchId,state.predictionInnings,state.predictionOver);
    }
  });
  await provisionAdmin(pool);
  setupAuth(app,pool);
  const hub=createHub(server,pool);
  let chain:Promise<unknown>=Promise.resolve();
  let timer:ReturnType<typeof setInterval>|undefined;
  let running=false, pending=false;
  let writer:PoolClient|undefined;
  let tickFlight:Promise<void>|undefined;
  // Same session owns the lock and all scoring transactions. A lost DB connection
  // destroys that session, automatically fencing the old writer. Gateways never tick.
  const writerEnabled=process.env.SCORING_WRITER!=='false';
  const writerLock=[1263683938,1];
  async function acquireWriter():Promise<boolean>{
    if(writer)return true;
    if(!running||!writerEnabled)return false;
    const acquireStarted=performance.now();
    const c=await pool.connect();
    recordTiming('score.writer_pool_wait_ms',performance.now()-acquireStarted);
    let held=false;
    try{
      const {rows}=await c.query('SELECT pg_try_advisory_lock($1,$2) AS held',writerLock);
      if(!rows[0]?.held){recordCount('score.writer_lock_unavailable');return false;}
      if(!running){await c.query('SELECT pg_advisory_unlock($1,$2)',writerLock);return false;}
      c.once('error',()=>{if(writer===c){writer=undefined;recordCount('score.writer_session_lost');c.release(true);}});
      writer=c;held=true;
      recordCount('score.writer_lock_acquired');return true;
    }finally{if(!held)c.release(true);}
  }
  async function produce(matchId:string,forced?:BallOutcome){
    if(!writerEnabled)throw Object.assign(new Error('Scoring is disabled on this gateway'),{status:503});
    if(!writer&&(running||distributedEvents()||process.env.NODE_ENV==='production'))
      throw Object.assign(new Error('Scoring writer is not ready'),{status:503});
    const started=performance.now(),generatedAt=new Date().toISOString();
    const result=await tx(pool,async (c,locked)=>{
      if(!locked)throw new Error('Score transaction missing locked match');
      const {rows}=locked;
      if(!rows[0])throw Object.assign(new Error('Match not found'),{status:404});
      const prev=advanceInnings(rows[0].state as State);
      const innings=prev.innings,over=prev.currentOver;
      const seq=Number(rows[0].seq)+1;
      if(!Number.isSafeInteger(seq))throw new Error('Ball sequence exhausted');
      const applyStarted=performance.now();
      const outcome=forced??randomOutcome(prev);
      const progress=applyBall(prev,outcome),state=progress.state;
      recordTiming('score.apply_ms',performance.now()-applyStarted);
      const createdAt=new Date().toISOString();
      const ball={
        type:'ball',matchId,seq,innings,inningsNumber:state.inningsNumber,cycle:state.cycle,over,ballNumber:progress.ballNumber,
        legal:outcome.legal,legalBalls:state.legalBalls,runs:outcome.runs,batRuns:outcome.batRuns,extras:outcome.extras,extraType:outcome.extraType,wicket:outcome.wicket,
        batter:progress.batter,bowler:progress.bowler,
        score:{runs:state.runs,wickets:state.wickets,overs:state.overs,runRate:state.runRate,legalBalls:state.legalBalls},
        state,commentary:fallbackCommentary(outcome,progress.batter,progress.bowler,state.runs,state.wickets),
        commentarySource:'fallback',createdAt,generatedAt
      };
      // Match row is locked above: prediction submissions cannot interleave.
      // Lock/create current over on the first delivery (including wides), update
      // its runs, open the future prediction window when necessary, persist ball,
      // state, AI job, and optional distributed event in one SQL round trip.
      // Different CTEs update disjoint over rows; don't touch the same row twice.
      const persistStarted=performance.now();
      await c.query(`WITH current_over AS (
        INSERT INTO overs(match_id,innings,"over",status,runs) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(match_id,innings,"over") DO UPDATE SET status=EXCLUDED.status,runs=EXCLUDED.runs
      ), void_remaining AS (
        UPDATE overs SET status='void' WHERE $6::boolean AND match_id=$1 AND innings=$2
          AND "over"<>$3 AND status='open'
      ), next_open AS (
        INSERT INTO overs(match_id,innings,"over",status,runs)
        SELECT $1,$7::int,$8::int,'open',0 WHERE $9::boolean AND $8::int IS NOT NULL
        ON CONFLICT(match_id,innings,"over") DO NOTHING
      ), inserted_ball AS (
        INSERT INTO balls(match_id,seq,innings,"over",payload,created_at)
        VALUES($1,$10,$2,$3,$11::jsonb,$12) RETURNING match_id,seq,payload
      ), updated_match AS (
        UPDATE matches SET seq=$10,state=$13::jsonb WHERE id=$1
      ), ai_job AS (
        INSERT INTO ai_jobs(match_id,seq) SELECT match_id,seq FROM inserted_ball ON CONFLICT DO NOTHING
      )
      INSERT INTO event_outbox(match_id,event)
      SELECT match_id,payload FROM inserted_ball WHERE $14::boolean`,
      [matchId,innings,over,progress.overComplete?'completed':progress.voidOver?'void':'locked',
        progress.overRuns,progress.inningsComplete,state.predictionInnings,state.predictionOver,
        prev.predictionInnings!==state.predictionInnings||prev.predictionOver!==state.predictionOver,
        seq,JSON.stringify(ball),createdAt,JSON.stringify(state),distributedEvents()]);
      recordTiming('score.persist_ms',performance.now()-persistStarted);
      const engageStarted=performance.now();
      const events=await hooks.onBall?.(c,{matchId,innings,over,ball,overComplete:progress.overComplete,inningsComplete:progress.inningsComplete,overRuns:progress.overRuns,voidOver:progress.voidOver});
      await appendOutboxEvents(c,matchId,events??[]);
      recordTiming('score.engagement_ms',performance.now()-engageStarted);
      return {ball,events:events??[]};
    },{client:writer,label:'score',lockMatchId:matchId});
    recordTiming('score.generation_to_commit_ms',performance.now()-started);
    // All event delivery happens only after COMMIT; a distributed relay can
    // recover committed outbox events without relying on this process surviving.
    const committed=[result.ball,...result.events];
    const publishStarted=performance.now();
    if(hooks.publishCommitted){
      await Promise.resolve().then(()=>hooks.publishCommitted!(matchId,committed))
        .catch(e=>{recordCount('score.publish_failed');console.error('Committed event notification failed',e)});
    }else for(const event of committed)hub.broadcast(matchId,event);
    recordTiming('score.commit_to_publish_ms',performance.now()-publishStarted);
    recordCount('score.deliveries');
    if(hooks.afterBall)void Promise.resolve().then(()=>hooks.afterBall!(result.ball,result.events)).catch(e=>console.error('Post-ball hook failed',e));
    return result.ball;
  }
  // Serialize commit and publish in one process, so no admin-triggered delivery overtakes a tick.
  function simulate(matchId='demo',forced?:BallOutcome){
    const result=chain.then(()=>produce(matchId,forced));
    chain=result.catch(()=>undefined);
    return result;
  }
  app.get('/api/health',(_req,res)=>res.json({status:'ok'}));
  app.get('/api/matches',async(_req,res,next)=>{
    try{const {rows}=await pool.query('SELECT id,seq,state FROM matches ORDER BY id');res.json({matches:rows.map(row=>({...matchResponse(row),simulationActive:scheduledIds.has(row.id)}))});}catch(e){next(e);}
  });
  app.get('/api/matches/:id',async(req,res,next)=>{
    try{const {rows}=await pool.query('SELECT id,seq,state FROM matches WHERE id=$1',[req.params.id]); if(!rows[0]){res.status(404).json({error:'Match not found'});return;}res.json({match:{...matchResponse(rows[0]),simulationActive:scheduledIds.has(rows[0].id)}});}catch(e){next(e);}
  });
  app.get('/api/matches/:id/scorecard',async(req,res,next)=>{
    try{const {rows}=await pool.query('SELECT seq,state FROM matches WHERE id=$1',[req.params.id]);if(!rows[0]){res.status(404).json({error:'Match not found'});return;}res.json({seq:Number(rows[0].seq),scorecard:rows[0].state});}catch(e){next(e);}
  });
  app.get('/api/matches/:id/balls',async(req,res,next)=>{
    const raw=req.query.since??'0';const since=Number(raw);
    if(typeof raw!=='string'||!/^\d+$/.test(raw)||!Number.isSafeInteger(since)||since<0){res.status(400).json({error:'since must be a nonnegative integer'});return;}
    try{
      const match=await pool.query('SELECT seq FROM matches WHERE id=$1',[req.params.id]);
      if(!match.rows[0]){res.status(404).json({error:'Match not found'});return;}
      if(since>Number(match.rows[0].seq)){res.status(400).json({error:'Cursor ahead of match'});return;}
      const {rows}=await pool.query('SELECT payload FROM balls WHERE match_id=$1 AND seq>$2 ORDER BY seq',[req.params.id,since]);
      res.json({balls:rows.map(row=>row.payload)});
    }catch(e){next(e);}
  });
  app.post('/api/matches/:id/simulate',...requireAdmin(pool),async(req,res,next)=>{
    try{const ball=await simulate(String(req.params.id));res.json({ball});}catch(e:any){if(e.status===404){res.status(404).json({error:'Match not found'});return;}if(e.status===503){res.status(503).json({error:'Scoring writer is unavailable on this instance'});return;}next(e);}
  });
  function start(){
    if(running||!writerEnabled)return;running=true;
    const tick=()=>{
      if(!running)return;
      if(pending){recordCount('score.tick_skipped');return;}
      pending=true;
      tickFlight=(async()=>{
        if(!await acquireWriter()||!running)return;
        // One leased connection and one ordered commit/publish chain. Always
        // advance demo first, then optional matches; isolate per-match failures.
        for(const matchId of matchIds){
          if(!running||!writer)break;
          try{await simulate(matchId)}catch(e){recordCount('score.tick_error');console.error('Simulator delivery failed for '+matchId,e);}
        }
      })()
        .catch(e=>{recordCount('score.tick_error');console.error('Simulator delivery failed',e);})
        .finally(()=>{pending=false;});
    };
    const configured=Number(process.env.BALL_INTERVAL_MS??2500);
    const interval=Number.isFinite(configured)?Math.max(1000,Math.min(3000,configured)):2500;
    tick(); timer=setInterval(tick,interval);
  }
  async function stop(){
    running=false;if(timer)clearInterval(timer);timer=undefined;
    await tickFlight;await chain;
    const c=writer;writer=undefined;
    if(c){
      await c.query('SELECT pg_advisory_unlock($1,$2)',writerLock).catch(()=>undefined);
      c.release(true);
    }
    hub.stop();
  }
  return {hub,start,stop,simulate};
}

