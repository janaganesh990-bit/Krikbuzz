import type { Express } from 'express';
import type { Server } from 'node:http';
import type { Pool,PoolClient } from 'pg';
import { tx } from './db.js';
import { setupAuth,provisionAdmin,requireAdmin } from './auth.js';
import { createHub } from './realtime.js';
import { initialState,advanceInnings,randomOutcome,applyBall,fallbackCommentary } from './scoring.js';
import type { State,BallOutcome } from './scoring.js';
export type BallContext = { matchId:string, innings:number,over:number,ball:any,overComplete:boolean,inningsComplete:boolean,overRuns:number,voidOver:boolean };
type Hooks={onBall?:(client:PoolClient,ctx:BallContext)=>Promise<any[]|void>,afterBall?:(ball:any)=>void|Promise<void>};
const matchResponse=(row:any)=>({...row.state,id:row.id,seq:Number(row.seq),status:'live',state:row.state});
async function ensureOver(c:PoolClient,matchId:string,innings:number,over:number){
  await c.query('INSERT INTO overs(match_id,innings,"over",status,runs) VALUES($1,$2,$3,\'open\',0) ON CONFLICT DO NOTHING',[matchId,innings,over]);
}
export async function createCore(app:Express,server:Server,pool:Pool,hooks:Hooks={}) {
  await tx(pool,async c=>{
    await c.query('INSERT INTO matches(id,seq,state) VALUES($1,0,$2) ON CONFLICT(id) DO NOTHING',['demo',JSON.stringify(initialState())]);
    const {rows}=await c.query('SELECT state FROM matches WHERE id=$1 FOR UPDATE',['demo']);
    const state=rows[0].state as State;
    if(state.predictionOver!==null) await ensureOver(c,'demo',state.predictionInnings,state.predictionOver);
  });
  await provisionAdmin(pool);
  setupAuth(app,pool);
  const hub=createHub(server,pool);
  let chain:Promise<unknown>=Promise.resolve();
  let timer:ReturnType<typeof setInterval>|undefined;
  let running=false, pending=false;
  async function produce(matchId:string,forced?:BallOutcome){
    const result=await tx(pool,async c=>{
      const {rows}=await c.query('SELECT seq,state FROM matches WHERE id=$1 FOR UPDATE',[matchId]);
      if(!rows[0])throw Object.assign(new Error('Match not found'),{status:404});
      const prev=advanceInnings(rows[0].state as State);
      const innings=prev.innings,over=prev.currentOver;
      const seq=Number(rows[0].seq)+1;
      if(!Number.isSafeInteger(seq))throw new Error('Ball sequence exhausted');
      await ensureOver(c,matchId,innings,over);
      // Lock prediction window on *first delivery*, including illegal deliveries.
      await c.query("UPDATE overs SET status='locked' WHERE match_id=$1 AND innings=$2 AND \"over\"=$3 AND status='open'",[matchId,innings,over]);
      const outcome=forced??randomOutcome(prev);
      const progress=applyBall(prev,outcome),state=progress.state;
      await c.query('UPDATE overs SET status=$1,runs=$2 WHERE match_id=$3 AND innings=$4 AND "over"=$5',[
        progress.overComplete?'completed':progress.voidOver?'void':'locked',progress.overRuns,matchId,innings,over]);
      // If an innings ends before a future open over, void all remaining old-innings windows.
      if(progress.inningsComplete)await c.query("UPDATE overs SET status='void' WHERE match_id=$1 AND innings=$2 AND status='open'",[matchId,innings]);
      if(state.predictionOver!==null)await ensureOver(c,matchId,state.predictionInnings,state.predictionOver);
      const createdAt=new Date().toISOString();
      const ball={
        type:'ball',matchId,seq,innings,inningsNumber:state.inningsNumber,cycle:state.cycle,over,ballNumber:progress.ballNumber,
        legal:outcome.legal,legalBalls:state.legalBalls,runs:outcome.runs,batRuns:outcome.batRuns,extras:outcome.extras,extraType:outcome.extraType,wicket:outcome.wicket,
        batter:progress.batter,bowler:progress.bowler,
        score:{runs:state.runs,wickets:state.wickets,overs:state.overs,runRate:state.runRate,legalBalls:state.legalBalls},
        state,commentary:fallbackCommentary(outcome,progress.batter,progress.bowler,state.runs,state.wickets),
        commentarySource:'fallback',createdAt
      };
      await c.query('INSERT INTO balls(match_id,seq,innings,"over",payload,created_at) VALUES($1,$2,$3,$4,$5,$6)',[matchId,seq,innings,over,JSON.stringify(ball),createdAt]);
      await c.query('UPDATE matches SET seq=$2,state=$3 WHERE id=$1',[matchId,seq,JSON.stringify(state)]);
      const events=await hooks.onBall?.(c,{matchId,innings,over,ball,overComplete:progress.overComplete,inningsComplete:progress.inningsComplete,overRuns:progress.overRuns,voidOver:progress.voidOver});
      return {ball,events:events??[]};
    });
    hub.broadcast(matchId,result.ball);
    for(const event of result.events)hub.broadcast(matchId,event);
    if(hooks.afterBall)void Promise.resolve(hooks.afterBall(result.ball)).catch(e=>console.error('Post-ball hook failed',e));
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
    try{const {rows}=await pool.query('SELECT id,seq,state FROM matches ORDER BY id');res.json({matches:rows.map(matchResponse)});}catch(e){next(e);}
  });
  app.get('/api/matches/:id',async(req,res,next)=>{
    try{const {rows}=await pool.query('SELECT id,seq,state FROM matches WHERE id=$1',[req.params.id]); if(!rows[0]){res.status(404).json({error:'Match not found'});return;}res.json({match:matchResponse(rows[0])});}catch(e){next(e);}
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
    try{const ball=await simulate(String(req.params.id));res.json({ball});}catch(e:any){if(e.status===404){res.status(404).json({error:'Match not found'});return;}next(e);}
  });
  function start(){
    if(running)return;running=true;
    const tick=()=>{
      if(pending||!running)return;pending=true;
      void simulate().catch(e=>console.error('Simulator delivery failed',e)).finally(()=>pending=false);
    };
    const configured=Number(process.env.BALL_INTERVAL_MS??2500);
    const interval=Number.isFinite(configured)?Math.max(1000,Math.min(3000,configured)):2500;
    tick(); timer=setInterval(tick,interval);
  }
  async function stop(){
    running=false;if(timer)clearInterval(timer);timer=undefined;
    await chain;hub.stop();
  }
  return {hub,start,stop,simulate};
}
