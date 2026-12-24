import type { Ball, InningsState } from './types';

/** Compact v1 is opt-in. The first delivery on each connection and innings
 * transitions are full legacy events, so no client-side guesswork is necessary. */
export const COMPACT_PROTOCOL = 'compact';
export const MAX_PENDING_DELIVERIES = 1000;
export const MAX_VISIBLE_DELIVERIES = 240;

type JSONObject = Record<string, unknown>;
type StatePatch = { set: JSONObject; rows?: { batting?: Array<[number, JSONObject]>; bowling?: Array<[number, JSONObject]> } };
export type CompactBall = Omit<Ball, 'state'> & { baseSeq: number; statePatch: StatePatch };
export type CommentaryPatch = { commentary: string; commentarySource?: string };
export type ReceivedBall = { ball: Ball; receivedAt?: number };
export type ReplayResult = { frames: ReceivedBall[]; invalid: boolean; gap: boolean; overflow: boolean };

const unsafeKeys = new Set(['__proto__', 'prototype', 'constructor']);
function object(value: unknown): value is JSONObject {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function safeObject(value: unknown): value is JSONObject {
  return object(value) && Object.keys(value).every(key => !unsafeKeys.has(key));
}
function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value); }
function validInt(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0; }
function validTeam(value: unknown) { return object(value) && typeof value.name === 'string' && typeof value.id === 'string' && typeof value.shortName === 'string'; }
function validBatting(value: unknown) {
  return object(value) && typeof value.player === 'string' && ['runs','balls','fours','sixes'].every(key=>validInt(value[key])) && typeof value.dismissed === 'boolean';
}
function validBowling(value: unknown) {
  return object(value) && typeof value.player === 'string' && ['runs','balls','wickets'].every(key=>validInt(value[key])) && typeof value.overs === 'string' && finite(value.economy);
}
function validSummary(value: unknown) {
  if (!object(value)) return false;
  return validInt(value.innings) && ['runs','wickets','legalBalls','extras'].every(key=>validInt(value[key])) && typeof value.overs === 'string' && validTeam(value.battingTeam) && validTeam(value.bowlingTeam) && Array.isArray(value.batting) && value.batting.every(validBatting) && Array.isArray(value.bowling) && value.bowling.every(validBowling);
}
export function isInningsState(value: unknown): value is InningsState {
  if (!safeObject(value) || !validSummary(value)) return false;
  return Array.isArray(value.teams) && value.teams.every(validTeam) && finite(value.runRate) && (value.target === null || validInt(value.target)) && validInt(value.currentOver) && (value.predictionOver === null || validInt(value.predictionOver)) && (value.inningsHistory === undefined || (Array.isArray(value.inningsHistory) && value.inningsHistory.every(validSummary)));
}

/** Apply the patch without mutating the previous ball, sharing all unchanged rows.
 * Reject malformed frames instead of displaying a corrupted score. */
export function decodeBall(raw: unknown, previous: Ball | null): Ball | null {
  if (!safeObject(raw) || raw.type !== 'ball' || typeof raw.matchId !== 'string' || !validInt(raw.seq) || raw.seq === 0 || !validInt(raw.innings) || !validInt(raw.over) || !validInt(raw.ballNumber) || !validInt(raw.legalBalls) || !validInt(raw.runs) || typeof raw.legal !== 'boolean' || typeof raw.wicket !== 'boolean' || typeof raw.createdAt !== 'string') return null;
  // The existing unversioned API and legacy transport always include state.
  if (isInningsState(raw.state)) return raw as unknown as Ball;
  if (!previous || previous.matchId !== raw.matchId || raw.baseSeq !== previous.seq || raw.seq !== previous.seq + 1 || !safeObject(raw.statePatch) || !safeObject(raw.statePatch.set)) return null;
  const patch = raw.statePatch;
  const set = patch.set as JSONObject;
  const state: JSONObject = { ...previous.state, ...set };
  if (patch.rows !== undefined) {
    if (!safeObject(patch.rows) || Object.keys(patch.rows).some(key => key !== 'batting' && key !== 'bowling')) return null;
    for (const key of ['batting','bowling'] as const) {
      const updates = patch.rows[key];
      if (updates === undefined) continue;
      if (!Array.isArray(updates) || Object.hasOwn(set,key) || !Array.isArray(state[key])) return null;
      const rows = [...state[key] as JSONObject[]];
      const seen = new Set<number>();
      for (const entry of updates) {
        if (!Array.isArray(entry) || entry.length !== 2 || !validInt(entry[0]) || entry[0] >= rows.length || seen.has(entry[0]) || !safeObject(entry[1])) return null;
        const [index, changes] = entry;
        if (!object(rows[index]) || (Object.hasOwn(changes,'player') && changes.player !== rows[index].player)) return null;
        seen.add(index);
        rows[index] = { ...rows[index], ...changes };
      }
      state[key] = rows;
    }
  }
  if (!isInningsState(state)) return null;
  const {baseSeq: _base, statePatch: _patch, ...ball} = raw;
  return { ...ball, state } as unknown as Ball;
}

/** Client-side ordered, bounded stream reducer. A gap never advances the cursor,
 * and a REST full event may supply the missing base for an already buffered delta. */
export class BallReplayBuffer {
  private pending = new Map<number, { raw: JSONObject; receivedAt?: number }>();
  private commentary = new Map<number, CommentaryPatch>();
  private previous: Ball | null = null;
  constructor(public cursor: number, readonly matchId: string) {}
  get hasGap() { return this.pending.size > 0; }
  clearPending() { this.pending.clear(); }
  addCommentary(seq: number, patch: CommentaryPatch) {
    if (seq <= this.cursor) return;
    this.commentary.set(seq, patch);
    if (this.commentary.size > 500) this.commentary.delete(this.commentary.keys().next().value!);
  }
  ingest(rawFrames: readonly unknown[], receivedAt?: number): ReplayResult {
    const result: ReplayResult = {frames: [], invalid:false, gap:false, overflow:false};
    for (const raw of rawFrames) {
      if (!safeObject(raw) || raw.type !== 'ball' || raw.matchId !== this.matchId || !validInt(raw.seq) || raw.seq === 0) { result.invalid = true; break; }
      if (raw.seq <= this.cursor) continue;
      const old = this.pending.get(raw.seq);
      // Favor independently decodable legacy/REST frames over duplicate deltas.
      if (!old || (raw.state && !old.raw.state)) this.pending.set(raw.seq, {raw, receivedAt});
      if (this.pending.size > MAX_PENDING_DELIVERIES) { this.pending.clear(); result.overflow = true; break; }
      while (this.pending.has(this.cursor + 1)) {
        const entry = this.pending.get(this.cursor + 1)!;
        this.pending.delete(this.cursor + 1);
        const decoded = decodeBall(entry.raw, this.previous);
        if (!decoded) { result.invalid = true; break; }
        const patch = this.commentary.get(decoded.seq);
        const next = patch ? { ...decoded, ...patch } : decoded;
        this.commentary.delete(next.seq);
        this.previous = next;
        this.cursor = next.seq;
        result.frames.push({ball:next, receivedAt:entry.receivedAt});
      }
      if (result.invalid) break;
    }
    result.gap = this.hasGap;
    return result;
  }
}

export function patchBallCommentary(balls: Ball[], seq:number, patch: CommentaryPatch): Ball[] {
  const index = balls.findIndex(ball=>ball.seq===seq);
  if (index < 0) return balls;
  const ball = balls[index];
  if (ball.commentary === patch.commentary && ball.commentarySource === patch.commentarySource) return balls;
  const next = [...balls];
  next[index] = { ...ball, ...patch };
  return next;
}
