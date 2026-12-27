import type {Express} from 'express';
import type {Pool} from 'pg';
import type {State} from './scoring.js';
import {predictMatch,mlModelInfo} from './ml.js';
import {recordCount,recordTiming} from './performance.js';

/** Read-only inference is deliberately off the scoring transaction and fan-out
 * path. Collapse concurrent fans requesting the same snapshot on each gateway. */
export function registerInsights(app:Express,pool:Pool){
  type Snapshot={matchId:string;asOfSeq:number;battingTeam:string;inningsNumber:number}&ReturnType<typeof predictMatch>;
  const cache=new Map<string,{expires:number;value:Snapshot|null}>(),inflight=new Map<string,Promise<Snapshot|null>>();
  async function read(id:string):Promise<Snapshot|null>{
    const cached=cache.get(id);
    if(cached&&cached.expires>Date.now()){recordCount('insights.cache_hit');return cached.value;}
    const existing=inflight.get(id);if(existing)return existing;
    if(inflight.size>=4)throw Object.assign(new Error('Insights busy'),{status:503});
    const task=(async()=>{
      const {rows}=await pool.query('SELECT seq,state FROM matches WHERE id=$1',[id]);
      if(!rows[0])return null;
      const state=rows[0].state as State,asOfSeq=Number(rows[0].seq);
      const start=performance.now();
      const result={matchId:id,asOfSeq,battingTeam:state.battingTeam.name,inningsNumber:state.inningsNumber,...predictMatch(state)};
      recordTiming('insights.inference_ms',performance.now()-start);
      if(cache.size>=128)cache.delete(cache.keys().next().value!);
      cache.set(id,{expires:Date.now()+2000,value:result});return result;
    })();
    inflight.set(id,task);
    try{return await task;}finally{inflight.delete(id);}
  }
  app.get('/api/models/cricket',(_req,res)=>{res.setHeader('Cache-Control','public, max-age=3600');res.json(mlModelInfo());});
  app.get('/api/matches/:id/insights',async(req,res,next)=>{
    if(!/^[a-z0-9][a-z0-9-]{0,31}$/.test(req.params.id)){res.status(400).json({error:'Invalid match ID'});return;}
    try{
      const snapshot=await read(req.params.id);
      if(!snapshot){res.status(404).json({error:'Match not found'});return;}
      res.setHeader('Cache-Control','public, max-age=2');res.json(snapshot);
    }catch(e){if((e as {status?:number})?.status===503){res.setHeader('Retry-After','1');res.status(503).json({error:'Insights busy'});}else next(e);}
  });
}
