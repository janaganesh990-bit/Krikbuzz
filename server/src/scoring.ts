export const TEAMS = [
  {id:'CF',name:'Chennai Falcons',shortName:'CF',players:['Arjun Raman','Kavin Das','Mithun Raj','Rishi Kumar','Dev Nair','Sanjay Balan','Aditya Rao','Naveen Mani','Vikram Sen','Ishan Roy','Pranav Shah']},
  {id:'MW',name:'Mumbai Wolves',shortName:'MW',players:['Rahul Mehta','Yash Patel','Aman Jain','Varun Shah','Dhruv Sethi','Kabir Singh','Neel Verma','Rohan Desai','Jay Malhotra','Sahil Gupta','Aryan Bhat']}
];
export type Team = typeof TEAMS[number];
export const SOUTH_DERBY_TEAMS:Team[]=[
  {id:'BS',name:'Bengaluru Strikers',shortName:'BS',players:['Aarav Shetty','Nikhil Gowda','Vivek Hegde','Rohan Iyer','Karthik Rao','Manoj Prasad','Akash Bhat','Suraj Pai','Tejas Kulkarni','Varun Menon','Darshan Nayak']},
  {id:'HT',name:'Hyderabad Titans',shortName:'HT',players:['Sai Reddy','Arvind Naidu','Abhinav Kumar','Ravi Varma','Vamsi Krishna','Manish Gupta','Naveen Rao','Rohit Goud','Siddharth Raju','Harsha Teja','Kiran Babu']}
];
export const FEATURED_MATCH_ID='south-derby';
export function teamsForMatch(matchId:string):Team[]{return matchId===FEATURED_MATCH_ID?SOUTH_DERBY_TEAMS:TEAMS;}

export type Batting = {player:string,runs:number,balls:number,fours:number,sixes:number,dismissed:boolean,dismissal:string|null};
export type Bowling = {player:string,runs:number,wickets:number,balls:number,overs:string,economy:number};
export type Summary = {innings:number, inningsNumber:number,battingTeam:Team,bowlingTeam:Team,runs:number,wickets:number,overs:string,legalBalls:number,extras:number,batting:Batting[],bowling:Bowling[]};
export type State = Summary & {
  cycle:number, teams:Team[], status:'live', target:number|null,runRate:number,
  striker:string,nonStriker:string,bowler:string,
  battingIndex:number,nextBatter:number,currentOver:number,predictionOver:number|null,predictionInnings:number,
  inningsHistory:Summary[],inningsComplete:boolean,matchResult:string|null,freeHit:boolean,deliveries:number,overDeliveries:number,
  currentOverRuns:number
};
export type BallOutcome = { runs:number; batRuns:number; extras:number; extraType:'wide'|'no-ball'|null; legal:boolean; wicket:boolean };
export const oversDisplay = (legalBalls:number):string => Math.floor(legalBalls/6)+'.'+legalBalls%6;
export const rate = (runs:number,legalBalls:number):number => legalBalls===0?0:Number((runs*6/legalBalls).toFixed(2));
export function initialState(cycle=1, innings=1, inningsNumber=1, history:Summary[]=[],teams:Team[]=TEAMS):State {
  const battingIndex=inningsNumber===1?(cycle-1)%2:cycle%2;
  const battingTeam=teams[battingIndex],bowlingTeam=teams[1-battingIndex];
  return {
    cycle,innings,inningsNumber,teams,battingTeam,bowlingTeam,battingIndex,status:'live',
    runs:0,wickets:0,legalBalls:0,overs:'0.0',runRate:0,extras:0,target:inningsNumber===2?history[0].runs+1:null,
    striker:battingTeam.players[0],nonStriker:battingTeam.players[1],bowler:bowlingTeam.players[6],nextBatter:2,
    batting:battingTeam.players.map(player=>({player,runs:0,balls:0,fours:0,sixes:0,dismissed:false,dismissal:null})),
    bowling:bowlingTeam.players.slice(6).map(player=>({player,runs:0,wickets:0,balls:0,overs:'0.0',economy:0})),
    currentOver:1,predictionOver:1,predictionInnings:innings,inningsHistory:history,inningsComplete:false,matchResult:null,freeHit:false,deliveries:0,overDeliveries:0,currentOverRuns:0
  };
}
function summary(state:State):Summary{
 const {innings,inningsNumber,battingTeam,bowlingTeam,runs,wickets,overs,legalBalls,extras,batting,bowling}=state;
 return structuredClone({innings,inningsNumber,battingTeam,bowlingTeam,runs,wickets,overs,legalBalls,extras,batting,bowling});
}
export function advanceInnings(state:State):State {
  if (!state.inningsComplete) return state;
  return state.inningsNumber===1
    ? initialState(state.cycle,state.innings+1,2,[summary(state)],state.teams)
    : initialState(state.cycle+1,state.innings+1,1,[],state.teams);
}
export function randomOutcome(state:State,random=Math.random):BallOutcome{
  const r=random();
  if(r<.045) return {runs:1,batRuns:0,extras:1,extraType:'wide',legal:false,wicket:false};
  if(r<.065){
    const batRuns=random()<.15?4:0;
    return {runs:1+batRuns,batRuns,extras:1,extraType:'no-ball',legal:false,wicket:false};
  }
  if(r<.105&&!state.freeHit) return {runs:0,batRuns:0,extras:0,extraType:null,legal:true,wicket:true};
  const batRuns=r<.35?0:r<.66?1:r<.80?2:r<.925?4:6;
  return {runs:batRuns,batRuns,extras:0,extraType:null,legal:true,wicket:false};
}
export function applyBall(previous:State,outcome:BallOutcome) {
  const state=structuredClone(previous);
  if (state.inningsComplete) throw new Error('Advance innings first');
  if (outcome.runs!==outcome.batRuns+outcome.extras || !Number.isInteger(outcome.runs) || outcome.runs<0 ||
      (outcome.extraType!==null && (outcome.legal||outcome.extras<1)) ||
      (outcome.extraType===null && (!outcome.legal||outcome.extras!==0)) ||
      (outcome.wicket && (!outcome.legal||state.freeHit||outcome.runs!==0))) throw new Error('Invalid delivery');
  const over=state.currentOver, batter=state.striker,bowler=state.bowler;
  const hitter=state.batting.find(b=>b.player===batter)!;
  const pitcher=state.bowling.find(b=>b.player===bowler)!;
  state.deliveries++; state.overDeliveries++;
  state.runs+=outcome.runs; state.extras+=outcome.extras;
  state.currentOverRuns+=outcome.runs;
  hitter.runs+=outcome.batRuns; pitcher.runs+=outcome.runs;
  if(outcome.legal){state.legalBalls++;hitter.balls++;pitcher.balls++;state.freeHit=false;}
  else if(outcome.extraType==='no-ball') state.freeHit=true;
  if(outcome.batRuns===4)hitter.fours++;
  if(outcome.batRuns===6)hitter.sixes++;
  if(outcome.wicket){
    state.wickets++;pitcher.wickets++;
    hitter.dismissed=true;hitter.dismissal='b '+bowler;
    if(state.wickets<10)state.striker=state.battingTeam.players[state.nextBatter++];
  }
  if(outcome.batRuns%2===1) [state.striker,state.nonStriker]=[state.nonStriker,state.striker];
  state.runRate=rate(state.runs,state.legalBalls);state.overs=oversDisplay(state.legalBalls);
  pitcher.overs=oversDisplay(pitcher.balls);pitcher.economy=rate(pitcher.runs,pitcher.balls);
  const overComplete=outcome.legal&&state.legalBalls%6===0;
  const overRuns=state.currentOverRuns;
  const inningsComplete=state.wickets===10 || state.legalBalls===120 || (state.target!==null&&state.runs>=state.target);
  state.inningsComplete=inningsComplete;
  if(inningsComplete&&state.inningsNumber===2){
    const first=state.inningsHistory[0];
    state.matchResult=state.runs>=state.target! ? state.battingTeam.name+' won by '+(10-state.wickets)+' wickets' :
      state.runs===first.runs?'Match tied':first.battingTeam.name+' won by '+(first.runs-state.runs)+' runs';
  }
  if(overComplete&&!inningsComplete){
    state.currentOver++;
    state.currentOverRuns=0;
    state.overDeliveries=0;
    [state.striker,state.nonStriker]=[state.nonStriker,state.striker];
    state.bowler=state.bowling[(state.currentOver-1)%state.bowling.length].player;
  }
  state.predictionInnings=inningsComplete?state.innings+1:state.innings;
  state.predictionOver=inningsComplete ? 1 : overComplete ? state.currentOver : state.currentOver<20 ? state.currentOver+1:null;
  const ballNumber=state.legalBalls-(over-1)*6;
  return {state,batter,bowler,over,ballNumber,overComplete,overRuns,inningsComplete,voidOver:inningsComplete&&!overComplete};
}
export function fallbackCommentary(outcome:BallOutcome,batter:string,bowler:string,runs:number,wickets:number):string{
  const ending=' ('+runs+'/'+wickets+').';
  if(outcome.wicket)return 'Wicket! '+bowler+' dismisses '+batter+ending;
  if(outcome.extraType==='wide')return 'Wide from '+bowler+', one extra'+ending;
  if(outcome.extraType==='no-ball')return 'No ball from '+bowler+', '+outcome.runs+' total runs'+ending;
  if(outcome.batRuns===6)return batter+' scores six off '+bowler+ending;
  if(outcome.batRuns===4)return batter+' scores four off '+bowler+ending;
  if(outcome.runs===0)return 'Dot ball from '+bowler+' to '+batter+ending;
  return batter+' scores '+outcome.runs+(outcome.runs===1?' run':' runs')+ending;
}
