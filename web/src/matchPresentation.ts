import type { Batting, InningsState } from './types';
import {catalogueIntent} from '../../shared/ask-questions';
import {answerFromFacts} from '../../shared/ask-facts';

/** Players enter in scorecard order in Krikbuzz; old innings summaries omit
 * striker/nonStriker. First two plus each replacement after a wicket are
 * known to have entered even if they faced zero legal deliveries. */
export function battingStatus(player: Batting, index: number, state:Pick<InningsState,'wickets'|'striker'|'nonStriker'>): 'Out'|'Not out'|'Yet to bat' {
  if(player.dismissed)return 'Out';
  if(player.player===state.striker||player.player===state.nonStriker||player.balls>0||player.runs>0||index<state.wickets+2)return 'Not out';
  return 'Yet to bat';
}

export const SNAPSHOT_QUESTIONS=['Who is the top scorer?','What is the current run rate?','Who has the most wickets?'] as const;
/** Local arithmetic only: no network or model invocation, unsupported
 * questions go through the normal authenticated backend flow. */
export function snapshotQuestion(question:string, score:InningsState|null): string|null {
  const normalized=question.trim().toLowerCase().replace(/[?!.]+$/,'');
  const idx=SNAPSHOT_QUESTIONS.findIndex(q=>q.toLowerCase().replace(/[?!.]+$/,'')===normalized);
  if(idx<0){const intent=catalogueIntent(question);if(!intent||intent==='previous_over')return null;return score?answerFromFacts(intent,score,null):'The scoreboard snapshot is not available yet. Try again when the match loads.';}
  if(!score)return 'The scoreboard snapshot is not available yet. Try again when the match loads.';
  if(idx===0){
    const players=score.batting||[];
    const max=players.reduce((n,p)=>Math.max(n,p.runs),0);
    if(!max)return 'No batter has scored a run in the current innings.';
    const leaders=players.filter(p=>p.runs===max).map(p=>p.player).join(', ');
    return leaders+' · '+max+' runs in the current innings.';
  }
  if(idx===1)return Number.isFinite(score.runRate)?'Current innings run rate: '+score.runRate.toFixed(2)+' runs per over.':'No run rate is available in this snapshot.';
  const bowlers=score.bowling||[];
  const max=bowlers.reduce((n,p)=>Math.max(n,p.wickets),0);
  if(!max)return 'No bowler has taken a wicket in the current innings.';
  return bowlers.filter(p=>p.wickets===max).map(p=>p.player).join(', ')+' · '+max+(max===1?' wicket':' wickets')+' in the current innings.';
}
