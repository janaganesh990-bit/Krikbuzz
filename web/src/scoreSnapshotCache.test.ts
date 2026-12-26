import { describe,expect,it } from 'vitest';
import { initialState } from '../../server/src/scoring';
import { readCachedScore,writeCachedScore } from './scoreSnapshotCache';
function mockStorage(){
  let value:string|null=null;
  return {getItem:()=>value,setItem:(_key:string,v:string)=>{value=v}};
}
const snap=(matchId:string,seq=0)=>({matchId,seq,state:{...initialState(),inningsHistory:[]},syncedAt:'2026-12-26T13:00:00.000Z'});
describe('public display-only scoreboard cache',()=>{
  it('keeps matches isolated and bounded to three snapshots',()=>{
    const storage=mockStorage();
    ['demo','second','third','fourth'].forEach(id=>writeCachedScore(snap(id),storage));
    expect(readCachedScore('demo',storage)).toBeNull();
    expect(readCachedScore('second',storage)?.matchId).toBe('second');
    expect(readCachedScore('fourth',storage)?.matchId).toBe('fourth');
    expect(readCachedScore('four',storage)).toBeNull();
    writeCachedScore(snap('second',5),storage);
    expect(readCachedScore('second',storage)?.seq).toBe(5);
  });
  it('rejects invalid data and handles blocked storage',()=>{
    const storage=mockStorage();
    storage.setItem('ignored','{"invalid":true}');
    expect(readCachedScore('demo',storage)).toBeNull();
    writeCachedScore({...snap('demo'),seq:-1},storage);
    expect(readCachedScore('demo',storage)).toBeNull();
    const denied={getItem:()=>{throw Error('Denied')},setItem:()=>{throw Error('Denied')}};
    expect(readCachedScore('demo',denied)).toBeNull();
    expect(()=>writeCachedScore(snap('demo'),denied)).not.toThrow();
  });
});
