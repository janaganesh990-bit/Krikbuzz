export interface User {id: string; email: string; name: string; role: 'fan' | 'admin'}
export interface Session {token: string; user: User}
export interface Team {id: string; name: string; shortName: string}
export interface Batting {player: string; runs: number; balls: number; fours: number; sixes: number; dismissed: boolean}
export interface Bowling {player: string; runs: number; wickets: number; balls: number; overs: string; economy: number}
export interface InningsState {
  cycle?: number; innings: number; inningsNumber?: number; teams: Team[]; battingTeam: Team; bowlingTeam: Team;
  runs: number; wickets: number; legalBalls: number; overs: string; runRate: number; target: number | null;
  striker?: string; nonStriker?: string; bowler?: string; batting: Batting[]; bowling: Bowling[]; extras: number;
  inningsHistory?: InningsState[]; inningsComplete?: boolean; matchResult?: string | null; currentOver: number; predictionOver: number | null; predictionInnings?: number
}
export interface Match extends Partial<InningsState> {id: string; status: string; seq: number; state: InningsState}
export interface Ball {
  type: 'ball'; matchId: string; seq: number; innings: number; over: number; ballNumber: number; legal: boolean; legalBalls: number;
  runs: number; batRuns?: number; extras?: number; extraType?: string | null; wicket: boolean; batter?: string; bowler?: string;
  score?: {runs:number; wickets:number; overs:string; runRate:number; legalBalls:number}; state: InningsState;
  commentary?: string; commentarySource?: string; createdAt: string
}
export type Bucket = '0-5' | '6-10' | '11+';
export interface Prediction {id: string; innings: number; over: number; bucket: Bucket; points?: number; status: string}
export interface Leader {userId: string; name: string; points: number; predictions: number; correct: number; rank: number}
export interface Chat {id: string; userId: string; name: string; text: string; createdAt: string}
export interface Answer {answer: string; source?: string; asOfSeq?: number; evidence?: {intent:string;innings:number;inningsNumber:number;cycle:number;asOfSeq:number;facts:{label:string;value:string}[];range:{firstSeq:number;lastSeq:number}|null}|null}
export interface OpenOver {innings: number; over: number}

