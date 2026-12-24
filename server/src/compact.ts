import {isDeepStrictEqual} from 'node:util';

export type StatePatch = {
  set: Record<string, unknown>;
  rows?: {
    batting?: Array<[number, Record<string, unknown>]>;
    bowling?: Array<[number, Record<string, unknown>]>;
  };
};
type Row = Record<string, unknown>;
type BallLike = {seq: number; matchId: string; state: Row; [key: string]: any};

function rowChanges(before: unknown, after: unknown): Array<[number, Row]> | null {
  if (!Array.isArray(before) || !Array.isArray(after) || before.length !== after.length) return null;
  const changes: Array<[number, Row]> = [];
  for (let i=0;i<after.length;i++) {
    const oldRow = before[i] as Row, newRow = after[i] as Row;
    if (!oldRow || !newRow || typeof oldRow !== 'object' || typeof newRow !== 'object' ||
        oldRow.player !== newRow.player || Object.keys(oldRow).some(k=>!Object.hasOwn(newRow,k))) return null;
    const patch = Object.create(null) as Row;
    for (const key of Object.keys(newRow)) {
      if (!isDeepStrictEqual(oldRow[key],newRow[key])) {
        if(newRow[key]===undefined)return null;
        patch[key] = newRow[key];
      }
    }
    if (Object.keys(patch).length) changes.push([i,patch]);
  }
  return changes;
}

/**
 * Opt-in compact wire protocol. Original fields except state remain present.
 * Delta application is valid only after the immediately preceding full/reconstructed
 * ball. A state-shape or innings change falls back to the full original event.
 */
export function compactBall(previous: BallLike | undefined, ball: BallLike) {
  if (!previous || previous.matchId!==ball.matchId || previous.seq+1!==ball.seq ||
      !previous.state || !ball.state || previous.state.innings!==ball.state.innings ||
      previous.state.inningsNumber!==ball.state.inningsNumber || previous.state.cycle!==ball.state.cycle) return null;
  if (Object.keys(previous.state).some(k=>!Object.hasOwn(ball.state,k))) return null;
  const set = Object.create(null) as Row;
  const rows: NonNullable<StatePatch['rows']> = {};
  for (const key of Object.keys(ball.state)) {
    const oldValue=previous.state[key], value=ball.state[key];
    if (key==='batting'||key==='bowling') {
      const change=rowChanges(oldValue,value);
      if (change===null) { if (!isDeepStrictEqual(oldValue,value)) set[key]=value; }
      else if (change.length) rows[key]=change;
    } else if (!isDeepStrictEqual(oldValue,value)) {
      // JSON does not encode undefined, so use the complete state instead.
      if(value===undefined) return null;
      set[key]=value;
    }
  }
  const statePatch:StatePatch={set};
  if(Object.keys(rows).length) statePatch.rows=rows;
  const {state:_state,...event}=ball;
  return {...event,baseSeq:previous.seq,statePatch};
}
