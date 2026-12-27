import type {Express} from 'express';
import type {Pool} from 'pg';
import type {AIIntent} from './ai.js';
import type {State} from './scoring.js';

type OverEvidence={over:number,runs:number,deliveries:number,wickets:number,firstSeq?:number,lastSeq?:number};
export type EvidenceFact={label:string,value:string};
/** Expose the stored inputs of a supported answer, not free-form AI reasoning. */
export function answerEvidence(intent:AIIntent,state:State,seq:number,previousOver:OverEvidence|null){
  if(intent==='unsupported')return null;
  const facts:EvidenceFact[]=[];
  const add=(label:string,value:string|number)=>facts.push({label,value:String(value)});
  if(intent==='top_scorer'||intent==='strike_rate'){
    for(const p of state.batting.filter(p=>p.balls>0||p.runs>0))add(p.player,`${p.runs} runs · ${p.balls} balls`);
  }else if(intent==='most_wickets'||intent==='economy'){
    for(const p of state.bowling.filter(p=>intent!=='economy'||p.balls>0))add(p.player,intent==='economy'?`${p.runs} runs conceded · ${p.balls} legal balls`:`${p.wickets} wickets · ${p.balls} balls`);
  }else if(['boundaries','fours','sixes'].includes(intent)){
    for(const p of state.batting.filter(p=>p.fours>0||p.sixes>0))add(p.player,`${p.fours} fours · ${p.sixes} sixes`);
  }else if(intent==='previous_over'){
    if(previousOver){add('Completed over',previousOver.over);add('Runs',previousOver.runs);add('Deliveries',previousOver.deliveries);add('Wickets',previousOver.wickets);}
  }else if(intent==='extras')add('Extras',state.extras);
  else if(['chase','target','required_rate','balls_remaining'].includes(intent)){
    if(state.target!==null)add('Target',state.target);
    add('Runs scored',state.runs);add('Legal deliveries',state.legalBalls);add('Innings complete',String(state.inningsComplete));if(state.matchResult)add('Result',state.matchResult);
  }else if(intent==='batting_pair'){add('Striker',state.striker);add('Non-striker',state.nonStriker);add('Innings complete',String(state.inningsComplete));}
  else if(intent==='current_bowler'){add('Bowler',state.bowler);add('Over',state.currentOver);add('Innings complete',String(state.inningsComplete));}
  else if(intent==='current_over'){add('Over',state.currentOver);add('Runs in over',state.currentOverRuns);add('Innings complete',String(state.inningsComplete));}
  else if(intent==='innings'){add('Batting team',state.battingTeam.name);add('Bowling team',state.bowlingTeam.name);add('Innings',state.inningsNumber);}
  else if(intent==='result'){add('Result',state.matchResult??'Not recorded');}
  else{
    add('Runs',state.runs);add('Wickets',state.wickets);add('Legal deliveries',state.legalBalls);if(intent==='wickets_remaining')add('Innings complete',String(state.inningsComplete));
  }
  const range=intent==='previous_over'&&previousOver?.firstSeq&&previousOver.lastSeq?{firstSeq:previousOver.firstSeq,lastSeq:previousOver.lastSeq}:null;
  return {intent,innings:state.innings,inningsNumber:state.inningsNumber,cycle:state.cycle,asOfSeq:seq,facts,range};
}
/** Exact immutable scoring snapshot from a single indexed stored ball. Commentary
 * may evolve, so only persisted scoring facts are returned. Never accepts a range. */
export function registerEvidence(app:Express,pool:Pool){
  app.get('/api/matches/:id/evidence/:seq',async(req,res,next)=>{
    const seq=Number(req.params.seq);
    if(!/^\d+$/.test(req.params.seq)||!Number.isSafeInteger(seq)||seq<1){res.status(400).json({error:'seq must be a positive integer'});return;}
    try{
      const {rows}=await pool.query('SELECT payload FROM balls WHERE match_id=$1 AND seq=$2',[req.params.id,seq]);
      if(!rows[0]){res.status(404).json({error:'Delivery not found'});return;}
      const b=rows[0].payload,s=b.state;
      res.setHeader('Cache-Control','public, max-age=86400, immutable');
      res.json({matchId:req.params.id,seq,cycle:s.cycle,innings:s.innings,inningsNumber:s.inningsNumber,over:b.over,ballNumber:b.ballNumber,legal:b.legal,deliveryRuns:b.runs,extraType:b.extraType,wicket:b.wicket,battingTeam:s.battingTeam.name,score:{runs:s.runs,wickets:s.wickets,legalBalls:s.legalBalls,overs:s.overs,runRate:s.runRate,extras:s.extras,target:s.target},batting:s.batting,bowling:s.bowling});
    }catch(e){next(e);}
  });
}
