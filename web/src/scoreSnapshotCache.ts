import type { InningsState } from './types';
import { isInningsState } from './liveProtocol';

const KEY='krikbuzz-public-score-snapshots-v1';
const MAX_ENTRIES=3;
const MAX_BYTES=96_000;
type CacheStorage=Pick<Storage,'getItem'|'setItem'>;
export type CachedScore={matchId:string;seq:number;state:InningsState;syncedAt:string};

function valid(v:unknown):v is CachedScore {
  if(!v||typeof v!=='object')return false;
  const s=v as Partial<CachedScore>;
  return typeof s.matchId==='string'&&s.matchId.length>0&&s.matchId.length<=128&&typeof s.seq==='number'&&Number.isSafeInteger(s.seq)&&s.seq>=0&&typeof s.syncedAt==='string'&&Number.isFinite(Date.parse(s.syncedAt))&&isInningsState(s.state);
}
function entries(storage:CacheStorage):CachedScore[]{
  try {
    const raw=storage.getItem(KEY);
    if(!raw||raw.length>MAX_BYTES)return [];
    const data:unknown=JSON.parse(raw);
    return Array.isArray(data)?data.filter(valid).slice(0,MAX_ENTRIES):[];
  }catch{return []}
}
export function readCachedScore(matchId:string,storage?:CacheStorage):CachedScore|null {
  try{return entries(storage??localStorage).find(v=>v.matchId===matchId)??null}catch{return null}
}
export function writeCachedScore(snapshot:CachedScore,storage?:CacheStorage):void {
  if(!valid(snapshot))return;
  try{
    const target=storage??localStorage;
    const previous=entries(target).filter(x=>x.matchId!==snapshot.matchId);
    // The caller supplies only a verified public match state; never save
    // connection cursors, chat, predictions, auth, or other user data.
    const next=[snapshot,...previous].slice(0,MAX_ENTRIES);
    const raw=JSON.stringify(next);
    if(raw.length<=MAX_BYTES)target.setItem(KEY,raw);
  }catch{/* Optional cache: blocked/full storage must not block the score. */}
}
