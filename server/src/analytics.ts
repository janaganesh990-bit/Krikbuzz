import type { Express } from 'express';
import type { Pool } from 'pg';
import { oversDisplay, rate, type State } from './scoring.js';
import { recordCount, recordTiming } from './performance.js';

export type OverAnalytics = {
  over:number; runs:number; cumulativeRuns:number; legalBalls:number;
  cumulativeLegalBalls:number; wickets:number; cumulativeWickets:number;
  complete:boolean; seq:number;
};
export type WicketAnalytics = {
  seq:number; over:number; ballNumber:number; legalBalls:number;
  runs:number; wickets:number; batter:string; bowler:string;
};
export type InningsAnalytics = {
  innings:number; inningsNumber:number; teamId:string; teamName:string; runs:number;
  wickets:number; overs:string; legalBalls:number; runRate:number; extras:number;
  complete:boolean; target:number|null; oversData:OverAnalytics[]; wicketsTimeline:WicketAnalytics[];
};
export type MatchAnalytics = {
  matchId:string; cycle:number; currentCycle:number; asOfSeq:number;
  matchResult:string|null; innings:InningsAnalytics[];
};

type OverRow = {
  innings:number; over:number; seq:string; runs:string; wickets:string; legal_balls:string;
  extras:string; innings_number:string; team_id:string; team_name:string;
  innings_complete:string; target:string|null; match_result:string|null;
};
type WicketRow = {
  innings:number; over:number; seq:string; ball_number:string; legal_balls:string;
  runs:string; wickets:string; batter:string; bowler:string;
};
type SnapshotRow = {
  id:string; seq:string; state:State; requested_cycle:number; current_cycle:number;
  over_rows:OverRow[]; wicket_rows:WicketRow[];
};

const maxCycle=1_073_741_823; // Keep both generated innings IDs within int4.
export class AnalyticsError extends Error {
  constructor(readonly status:number,message:string){super(message);}
}
export function readCycle(raw:unknown):number|null {
  if(raw===undefined)return null;
  if(typeof raw!=='string'||!/^\d+$/.test(raw))throw new AnalyticsError(400,'cycle must be a positive integer');
  const n=Number(raw);
  if(!Number.isSafeInteger(n)||n<1||n>maxCycle)throw new AnalyticsError(400,'cycle is outside the supported range');
  return n;
}
function natural(raw:string|number,field:string):number {
  if((typeof raw!=='string'&&typeof raw!=='number')||(typeof raw==='string'&&!/^\d+$/.test(raw)))
    throw new Error('Invalid analytics '+field);
  const v=Number(raw);
  if(!Number.isSafeInteger(v)||v<0)throw new Error('Invalid analytics '+field);
  return v;
}
function inningFromState(state:State):InningsAnalytics {
  return {innings:state.innings,inningsNumber:state.inningsNumber,teamId:state.battingTeam.id,
    teamName:state.battingTeam.name,runs:state.runs,wickets:state.wickets,
    overs:oversDisplay(state.legalBalls),legalBalls:state.legalBalls,runRate:rate(state.runs,state.legalBalls),
    extras:state.extras,complete:state.inningsComplete,target:state.target,oversData:[],wicketsTimeline:[]};
}

/** Single statement gives an MVCC-consistent score/evidence snapshot. Scope is two
 * innings per simulation cycle, using existing indexes. Over totals use one
 * indexed last-delivery lookup per actual over; no whole-match payload replay.
 * Wicket lookup scans only the selected innings and returns at most 20 wickets
 * (21st would signal inconsistent source data). No writes or scoring hooks. */
const analyticsSQL=`
WITH snapshot AS MATERIALIZED (
  SELECT id,seq,state,(state->>'cycle')::int AS current_cycle,
    COALESCE($2::int,(state->>'cycle')::int) AS requested_cycle
  FROM matches WHERE id=$1
), scope AS MATERIALIZED (
  SELECT * FROM snapshot WHERE requested_cycle BETWEEN 1 AND current_cycle
), over_rows AS (
  SELECT o.innings,o."over" AS "over",last.seq::text AS seq,
    last.payload->'state'->>'runs' AS runs,last.payload->'state'->>'wickets' AS wickets,
    last.payload->'state'->>'legalBalls' AS legal_balls,last.payload->'state'->>'extras' AS extras,
    last.payload->'state'->>'inningsNumber' AS innings_number,
    last.payload->'state'->'battingTeam'->>'id' AS team_id,
    last.payload->'state'->'battingTeam'->>'name' AS team_name,
    last.payload->'state'->>'inningsComplete' AS innings_complete,
    last.payload->'state'->>'target' AS target,last.payload->'state'->>'matchResult' AS match_result
  FROM scope s JOIN overs o ON o.match_id=s.id
    AND o.innings BETWEEN (s.requested_cycle-1)*2+1 AND (s.requested_cycle-1)*2+2
  JOIN LATERAL (
    SELECT b.seq,b.payload FROM balls b
    WHERE b.match_id=o.match_id AND b.innings=o.innings AND b."over"=o."over" AND b.seq<=s.seq
    ORDER BY b.seq DESC LIMIT 1
  ) last ON true
), wicket_rows AS (
  SELECT b.innings,b."over" AS "over",b.seq::text AS seq,b.payload->>'ballNumber' AS ball_number,
    b.payload->'state'->>'legalBalls' AS legal_balls,b.payload->'state'->>'runs' AS runs,
    b.payload->'state'->>'wickets' AS wickets,b.payload->>'batter' AS batter,b.payload->>'bowler' AS bowler
  FROM scope s JOIN balls b ON b.match_id=s.id
    AND b.innings BETWEEN (s.requested_cycle-1)*2+1 AND (s.requested_cycle-1)*2+2
    AND b.seq<=s.seq
  WHERE b.payload->>'wicket'='true'
  ORDER BY b.innings,b.seq LIMIT 21
)
SELECT id,seq::text,state,current_cycle,requested_cycle,
  COALESCE((SELECT jsonb_agg(to_jsonb(o) ORDER BY o.innings,o."over") FROM over_rows o),'[]'::jsonb) AS over_rows,
  COALESCE((SELECT jsonb_agg(to_jsonb(w) ORDER BY w.innings,w.seq::bigint) FROM wicket_rows w),'[]'::jsonb) AS wicket_rows
FROM snapshot
`;

export function buildAnalytics(row:SnapshotRow):MatchAnalytics {
  const {id,state,current_cycle:currentCycle,requested_cycle:cycle}=row;
  const asOfSeq=natural(row.seq,'sequence');
  if(cycle>currentCycle)throw new AnalyticsError(404,'Simulation cycle not found');
  if(row.over_rows.length>40||row.wicket_rows.length>20)throw new Error('Analytics source exceeded T20 limits');
  const innings=new Map<number,InningsAnalytics>();
  let matchResult:string|null=null;
  for(const source of row.over_rows){
    const num=natural(source.innings,'innings'),over=natural(source.over,'over');
    const seq=natural(source.seq,'over evidence sequence');
    const runs=natural(source.runs,'runs'),wickets=natural(source.wickets,'wickets');
    const legal=natural(source.legal_balls,'legal balls'),extras=natural(source.extras,'extras');
    const inningsNumber=natural(source.innings_number,'innings number'),target=source.target===null?null:natural(source.target,'target');
    if(!source.team_id||!source.team_name||!['true','false'].includes(source.innings_complete)
      ||num!==(cycle-1)*2+inningsNumber||inningsNumber<1||inningsNumber>2
      ||seq<1||seq>asOfSeq||over<1||over>20||legal>120||wickets>10||extras>runs)
      throw new Error('Inconsistent analytics over facts');
    let value=innings.get(num);
    if(!value){
      value={innings:num,inningsNumber,teamId:source.team_id,teamName:source.team_name,runs:0,wickets:0,
        overs:'0.0',legalBalls:0,runRate:0,extras:0,complete:false,target,oversData:[],wicketsTimeline:[]};
      innings.set(num,value);
    }
    if(value.oversData.length+1!==over||source.team_id!==value.teamId||value.target!==target||
       seq<=(value.oversData.at(-1)?.seq??0)||runs<value.runs||wickets<value.wickets||
       legal<value.legalBalls||legal-value.legalBalls>6||extras<value.extras||
       value.complete||(over>1&&!value.oversData.at(-1)?.complete))
      throw new Error('Noncontiguous analytics over facts');
    value.oversData.push({over,runs:runs-value.runs,cumulativeRuns:runs,legalBalls:legal-value.legalBalls,
      cumulativeLegalBalls:legal,wickets:wickets-value.wickets,cumulativeWickets:wickets,
      complete:legal-value.legalBalls===6,seq});
    Object.assign(value,{runs,wickets,legalBalls:legal,overs:oversDisplay(legal),runRate:rate(runs,legal),
      extras,complete:source.innings_complete==='true'});
    if(source.match_result!==null)matchResult=source.match_result;
  }
  for(const source of row.wicket_rows){
    const num=natural(source.innings,'wicket innings'),seq=natural(source.seq,'wicket sequence');
    const value=innings.get(num);
    if(!value)throw new Error('Wicket missing innings');
    const over=natural(source.over,'wicket over'),ballNumber=natural(source.ball_number,'wicket ball');
    const legalBalls=natural(source.legal_balls,'wicket legal balls'),runs=natural(source.runs,'wicket runs');
    const wickets=natural(source.wickets,'wicket count');
    const evidence=value.oversData[over-1];
    if(!evidence||seq>evidence.seq||seq<1||seq<=(value.wicketsTimeline.at(-1)?.seq??0)
      ||ballNumber<1||ballNumber>6||legalBalls!==(over-1)*6+ballNumber
      ||wickets!==value.wicketsTimeline.length+1||wickets>value.wickets||runs>evidence.cumulativeRuns
      ||typeof source.batter!=='string'||typeof source.bowler!=='string')
      throw new Error('Inconsistent analytics wicket facts');
    value.wicketsTimeline.push({seq,over,ballNumber,legalBalls,runs,wickets,batter:source.batter,bowler:source.bowler});
  }
  for(const value of innings.values()){
    if(value.wicketsTimeline.length!==value.wickets)throw new Error('Incomplete analytics wicket timeline');
  }
  if(cycle===currentCycle){
    const current=innings.get(state.innings);
    if(!current){
      // Initial state before the first delivery has an open over, but no ball.
      if(state.deliveries!==0)throw new Error('Missing current innings analytics');
      innings.set(state.innings,inningFromState(state));
    }else if(current.runs!==state.runs||current.wickets!==state.wickets||
      current.legalBalls!==state.legalBalls||current.extras!==state.extras)
      throw new Error('Analytics disagrees with stored score');
    matchResult=state.matchResult;
  }
  if(!innings.size)throw new AnalyticsError(404,'Simulation cycle not found');
  return {matchId:id,cycle,currentCycle,asOfSeq,matchResult,innings:[...innings.values()].sort((a,b)=>a.innings-b.innings)};
}

export async function loadAnalytics(pool:Pool,matchId:string,cycle:number|null):Promise<MatchAnalytics>{
  const {rows}=await pool.query<SnapshotRow>(analyticsSQL,[matchId,cycle]);
  if(!rows[0])throw new AnalyticsError(404,'Match not found');
  return buildAnalytics(rows[0]);
}

/** A short in-process read cache coalesces simultaneous fans. The score seq
 * in the response describes the actual snapshot, including during cache hits.
 * Cache remains bounded, has no user-specific data and never retains failures. */
export function registerAnalytics(app:Express,pool:Pool){
  type Entry={expires:number;value?:MatchAnalytics;flight?:Promise<MatchAnalytics>};
  const cache=new Map<string,Entry>();
  // Only four distinct reads may be in flight at once on this gateway;
  // reserve the shared DB pool for scoring and other core interactions.
  const ttlMs=750,maxEntries=128,maxInflight=4;
  let active=0;
  async function get(id:string,cycle:number|null):Promise<MatchAnalytics>{
    const key=id+'/'+(cycle??'current'),existing=cache.get(key);
    if(existing?.value&&existing.expires>Date.now()){recordCount('analytics.cache_hit');return existing.value;}
    if(existing?.flight){recordCount('analytics.coalesced');return existing.flight;}
    if(active>=maxInflight){recordCount('analytics.overloaded');throw new AnalyticsError(503,'Analytics is busy. Please retry shortly');}
    const entry:Entry={expires:0};
    if(!cache.has(key)&&cache.size>=maxEntries){
      const evict=[...cache.entries()].find(([,v])=>!v.flight);
      if(evict)cache.delete(evict[0]);else{recordCount('analytics.overloaded');throw new AnalyticsError(503,'Analytics is busy. Please retry shortly');}
    }
    cache.set(key,entry);
    active++;const started=performance.now();
    entry.flight=loadAnalytics(pool,id,cycle).then(value=>{
      entry.value=value;entry.expires=Date.now()+ttlMs;return value;
    }).catch(error=>{if(cache.get(key)===entry)cache.delete(key);recordCount('analytics.read_error');throw error;})
      .finally(()=>{entry.flight=undefined;active--;recordTiming('analytics.read_ms',performance.now()-started);});
    return entry.flight;
  }
  app.get('/api/matches/:id/analytics',async(req,res,next)=>{
    res.setHeader('Cache-Control','no-store');
    try{
      const matchId=String(req.params.id);
      if(!/^[a-z0-9][a-z0-9-]{0,31}$/.test(matchId))throw new AnalyticsError(404,'Match not found');
      const cycle=readCycle(req.query.cycle);
      res.json(await get(matchId,cycle));
    }catch(error){
      if(error instanceof AnalyticsError){if(error.status===503)res.setHeader('Retry-After','1');res.status(error.status).json({error:error.message});return;}
      next(error);
    }
  });
}
