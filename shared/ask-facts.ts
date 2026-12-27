import type {AIIntent} from './ask-questions.js'
export const unknownAnswer='That information is not available in the stored data for the current match.'
const count=(n:unknown)=>Number(n)||0
const fmt=(n:number)=>n.toFixed(2)
export function answerFromFacts(intent:AIIntent,state:any,previousOver:{over:number,runs:number,deliveries:number,wickets:number}|null):string{
  const batting=Array.isArray(state.batting)?state.batting:[]
  const bowling=Array.isArray(state.bowling)?state.bowling:[]
  const team=state.battingTeam?.name||'The batting side'
  const remaining=state.inningsComplete?0:Math.max(0,120-count(state.legalBalls))
  const fours=batting.reduce((n:number,p:any)=>n+count(p.fours),0)
  const sixes=batting.reduce((n:number,p:any)=>n+count(p.sixes),0)
  const relevantBatters=batting.filter((p:any)=>count(p.balls)>0||count(p.runs)>0)
  switch(intent){
    case 'top_scorer':{
      if(!relevantBatters.length)return 'No batter has recorded a scoring delivery in this innings yet.'
      const best=Math.max(...relevantBatters.map((p:any)=>count(p.runs)))
      const leaders=relevantBatters.filter((p:any)=>count(p.runs)===best)
      return leaders.map((p:any)=>`${p.player}: ${p.runs} runs from ${p.balls} balls`).join('; ')+'. Highest score in the current innings.'
    }
    case 'most_wickets':{
      const best=Math.max(0,...bowling.map((p:any)=>count(p.wickets)))
      if(best===0)return 'No bowler has taken a wicket in the current innings.'
      return bowling.filter((p:any)=>count(p.wickets)===best).map((p:any)=>`${p.player}: ${p.wickets} wicket${p.wickets===1?'':'s'}`).join('; ')+'. Most wickets in this innings.'
    }
    case 'run_rate': return count(state.legalBalls)>0?`${team}'s current run rate is ${fmt(count(state.runs)*6/count(state.legalBalls))} runs per over.`:'Run rate is not available before a legal delivery.'
    case 'chase':{
      if(state.target==null)return 'A chase target has not been established in the current innings.'
      const needed=Math.max(0,count(state.target)-count(state.runs))
      if(state.inningsComplete)return state.matchResult||'The innings is complete.'
      return `${team} need ${needed} run${needed!==1?'s':''} from ${remaining} legal deliver${remaining===1?'y':'ies'} (target ${state.target}).`
    }
    case 'boundaries':{
      return `${team} have scored ${fours+sixes} boundaries: ${fours} four${fours!==1?'s':''} and ${sixes} six${sixes!==1?'es':''} in this innings.`
    }
    case 'strike_rate':{
      const faced=batting.filter((p:any)=>count(p.balls)>0)
      if(!faced.length)return 'No batter has faced a legal delivery yet.'
      const best=Math.max(...faced.map((p:any)=>count(p.runs)/count(p.balls)))
      return faced.filter((p:any)=>count(p.runs)/count(p.balls)===best).map((p:any)=>`${p.player}: ${fmt(count(p.runs)*100/count(p.balls))} (${p.runs} runs from ${p.balls} balls)`).join('; ')+'. Highest strike rate this innings.'
    }
    case 'innings':return `${team} are batting in innings ${state.inningsNumber??((count(state.innings)-1)%2+1)}; ${state.bowlingTeam?.name||'the opposition'} are bowling.`
    case 'balls_remaining':return state.inningsComplete?'The innings is complete; no deliveries remain.':`${remaining} legal deliveries remaining in this T20 innings.`
    case 'wickets_remaining':return state.inningsComplete?`Innings complete with ${state.wickets} wickets lost.`:`${Math.max(0,10-count(state.wickets))} wickets in hand.`
    case 'batting_pair':return state.inningsComplete?'The innings is complete.':state.striker&&state.nonStriker?`${state.striker} is on strike; ${state.nonStriker} is the non-striker.`:'The batting pair is not recorded yet.'
    case 'current_bowler':return state.inningsComplete?'The innings is complete.':state.bowler?`${state.bowler} is bowling over ${state.currentOver}.`:'The current bowler is not recorded yet.'
    case 'fours':return `${team} have hit ${fours} four${fours===1?'':'s'} in this innings.`
    case 'sixes':return `${team} have hit ${sixes} six${sixes===1?'':'es'} in this innings.`
    case 'economy':{
      const delivered=bowling.filter((p:any)=>count(p.balls)>0)
      if(!delivered.length)return 'No bowler has completed a legal delivery yet.'
      const best=Math.min(...delivered.map((p:any)=>count(p.runs)*6/count(p.balls)))
      return delivered.filter((p:any)=>count(p.runs)*6/count(p.balls)===best).map((p:any)=>`${p.player}: ${fmt(best)} runs per over`).join('; ')+'. Best economy in the current innings.'
    }
    case 'current_over':return state.inningsComplete?'The innings is complete.':typeof state.currentOverRuns==='number'?`Over ${state.currentOver} has yielded ${state.currentOverRuns} runs so far.`:'Current over runs are not recorded yet.'
    case 'target':return state.target==null?'The chase target is not set until the first innings finishes.':`The target is ${state.target} runs.`
    case 'required_rate':{
      if(state.matchResult)return state.matchResult
      if(state.target==null)return 'Required run rate is only available in a chase.'
      if(!remaining)return 'The innings is complete.'
      return `Required run rate: ${fmt(Math.max(0,state.target-count(state.runs))*6/remaining)} runs per over.`
    }
    case 'result':return state.matchResult||'This match is in progress; a result has not been recorded.'
    case 'extras':return `${team} have received ${count(state.extras)} extra runs in this innings.`
    case 'previous_over':return previousOver?`Over ${previousOver.over} contained ${previousOver.runs} runs, ${previousOver.deliveries} deliveries and ${previousOver.wickets} wicket${previousOver.wickets!==1?'s':''}.`:'No completed over is available in the current innings.'
    case 'situation':return `${team}: ${count(state.runs)}/${count(state.wickets)} after ${state.overs??'0.0'} overs. ${state.matchResult??''}`.trim()
    default:return unknownAnswer
  }
}

