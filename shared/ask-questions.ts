/** One shared catalogue: every displayed question has an exact supported intent.
 * Conditional questions are only suggested when the snapshot contains the facts. */
export const ASK_QUESTIONS = [
  {intent:'top_scorer',question:'Who is the top scorer?',group:'Players'},
  {intent:'run_rate',question:'What is the current run rate?',group:'Match'},
  {intent:'most_wickets',question:'Who has the most wickets?',group:'Players'},
  {intent:'situation',question:'What is the current score?',group:'Match'},
  {intent:'innings',question:'Which team is batting?',group:'Match'},
  {intent:'balls_remaining',question:'How many balls are left?',group:'Match'},
  {intent:'wickets_remaining',question:'How many wickets are left?',group:'Match'},
  {intent:'batting_pair',question:'Who is batting now?',group:'Players'},
  {intent:'current_bowler',question:'Who is bowling now?',group:'Players'},
  {intent:'strike_rate',question:'Who has the highest strike rate?',group:'Players'},
  {intent:'economy',question:'Who has the best bowling economy?',group:'Players'},
  {intent:'boundaries',question:'How many boundaries have been scored?',group:'Scoring'},
  {intent:'fours',question:'How many fours have been scored?',group:'Scoring'},
  {intent:'sixes',question:'How many sixes have been scored?',group:'Scoring'},
  {intent:'extras',question:'How many extras have been scored?',group:'Scoring'},
  {intent:'current_over',question:'How many runs in the current over?',group:'Scoring'},
  {intent:'previous_over',question:'What happened in the previous over?',group:'Scoring'},
  {intent:'target',question:'What is the target?',group:'Chase'},
  {intent:'chase',question:'How many runs are needed to win?',group:'Chase'},
  {intent:'required_rate',question:'What is the required run rate?',group:'Chase'},
  {intent:'result',question:'What is the match result?',group:'Match'},
] as const;
export type AIIntent = typeof ASK_QUESTIONS[number]['intent']|'unsupported';
export const ASK_INTENTS:AIIntent[]=[...ASK_QUESTIONS.map(q=>q.intent),'unsupported'];
export function normalizeQuestion(q:string){return q.normalize('NFKC').toLowerCase().trim().replace(/[?!.]+$/,'').replace(/\s+/g,' ')}
export function catalogueIntent(q:string):AIIntent|null{
  return ASK_QUESTIONS.find(x=>normalizeQuestion(x.question)===normalizeQuestion(q))?.intent??null;
}
type AvailableState={legalBalls:number;target:number|null;inningsComplete?:boolean;matchResult?:string|null};
export function availableQuestions(state:AvailableState|null,signedIn:boolean){
  return ASK_QUESTIONS.filter(q=>{
    if(!state)return false;
    if(q.intent==='previous_over')return signedIn&&state.legalBalls>=6;
    if(q.group==='Chase')return state.target!=null&&!state.inningsComplete;
    if(q.intent==='result')return !!state.matchResult;
    if(['batting_pair','current_bowler','current_over'].includes(q.intent))return !state.inningsComplete;
    if(q.intent==='economy'||q.intent==='strike_rate')return state.legalBalls>0;
    return true;
  });
}
