import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, humanError } from './api';
import { BallReplayBuffer, COMPACT_PROTOCOL, isInningsState, MAX_VISIBLE_DELIVERIES, patchBallCommentary, type ReplayResult } from './liveProtocol';
import type {Ball, Match, InningsState, Chat, Leader} from './types';
import { readCachedScore,writeCachedScore } from './scoreSnapshotCache';

export type Connection = 'loading' | 'connecting' | 'live' | 'reconnecting' | 'offline';
export type EngagementEvent = {type:'chat'; message: Chat} | {type:'leaderboard'; leaderboard:Leader[]} | {type:'prediction_settled'; innings:number; over:number; bucket:string; status:string} | {type:string; [key:string]:unknown};
type Feed = {score:InningsState|null; balls:Ball[]; lastSeq:number; syncedAt:string|null; fromCache:boolean};
const emptyFeed:Feed = {score:null,balls:[],lastSeq:0,syncedAt:null,fromCache:false};
function initialFeed(matchId:string):Feed {
  const snapshot=readCachedScore(matchId);
  return snapshot?{score:snapshot.state,balls:[],lastSeq:snapshot.seq,syncedAt:snapshot.syncedAt,fromCache:true}:emptyFeed;
}
const renderTimingName = 'krikbuzz:ball-receipt-to-frame';

export function useLive(matchId: string, onEvent: (event: EngagementEvent)=>void) {
  const [match, setMatch] = useState<(Match & {simulationActive?:boolean})|null>(null);
  const [feed,setFeed] = useState<Feed>(()=>initialFeed(matchId));
  const [connection,setConnection] = useState<Connection>('loading');
  const [error,setError] = useState('');
  const [retryCounter,setRetryCounter] = useState(0);
  const eventRef = useRef(onEvent);
  const lastCacheWrite=useRef(0);
  const renderTrace = useRef<{seq:number; receivedAt:number}|null>(null);
  eventRef.current=onEvent;

  // Public, display-only snapshots improve returning visits. Throttle writes to
  // avoid synchronous storage on every ball. Network boot always establishes
  // the authoritative cursor; cached sequences are never sent as replay state.
  useEffect(()=>{
    if(feed.fromCache||!feed.score||!feed.syncedAt)return;
    const now=Date.now();
    if(now-lastCacheWrite.current<15_000)return;
    lastCacheWrite.current=now;
    writeCachedScore({matchId,seq:feed.lastSeq,state:feed.score,syncedAt:feed.syncedAt});
  },[matchId,feed]);

  // Measure browser-side receipt to committed rendering and the next visible
  // frame. This is a local performance estimate, not network/server latency.
  // No user messages, tokens or other sensitive data are collected or sent.
  useLayoutEffect(()=>{
    const trace=renderTrace.current;
    if(!trace||trace.seq!==feed.lastSeq||document.visibilityState!=='visible')return;
    let second:number|undefined;
    const first=requestAnimationFrame(()=>{
      second=requestAnimationFrame(()=>{
        if(renderTrace.current!==trace)return;
        renderTrace.current=null;
        try {
          if(performance.getEntriesByName(renderTimingName).length>=240) performance.clearMeasures(renderTimingName);
          performance.measure(renderTimingName,{start:trace.receivedAt,end:performance.now(),detail:{seq:trace.seq}});
        } catch { /* optional timing API on older browsers */ }
      });
    });
    return ()=>{cancelAnimationFrame(first);if(second!==undefined)cancelAnimationFrame(second);};
  },[feed.lastSeq]);

  useEffect(() => {
    let cancelled=false, booting=false;
    let socket:WebSocket|null=null, timer:ReturnType<typeof setTimeout>|null=null;
    let attempts=0, recovery=false, forceLegacy=false;
    let snapshotSeq=0, currentScoreSeq=0;
    let replay:BallReplayBuffer|null=null;
    const ctrl=new AbortController();
    renderTrace.current=null;
    setConnection('loading');setError('');setFeed(initialFeed(matchId));setMatch(null);
    function clearTimer(){if(timer){clearTimeout(timer);timer=null;}}
    function schedule(fn:()=>void,ms:number){clearTimer();if(!cancelled&&navigator.onLine)timer=setTimeout(()=>{timer=null;fn()},ms);}
    function publish(result:ReplayResult) {
      if (cancelled || !result.frames.length) return;
      const batch=result.frames.map(frame=>frame.ball);
      const newest=result.frames[result.frames.length-1];
      const ahead=newest.ball.seq>currentScoreSeq;
      if(ahead){
        currentScoreSeq=newest.ball.seq;
        // Only the latest delivery actually displayed by React gets a sample.
        renderTrace.current=newest.receivedAt!==undefined?{seq:newest.ball.seq,receivedAt:newest.receivedAt}:null;
      }
      setFeed(old=>({
        balls:[...old.balls,...batch].slice(-MAX_VISIBLE_DELIVERIES),
        lastSeq:Math.max(snapshotSeq,newest.ball.seq),
        score:ahead?newest.ball.state:old.score,
        syncedAt:ahead?new Date().toISOString():old.syncedAt,
        fromCache:false
      }));
    }
    function recoverConnection(reason:string, preferLegacy=false) {
      if(cancelled)return;
      const newlyLegacy=preferLegacy&&!forceLegacy;
      if(preferLegacy)forceLegacy=true;
      replay?.clearPending();
      setError(reason);setConnection(navigator.onLine?'reconnecting':'offline');
      if(socket){const old=socket;socket=null;old.close();}
      attempts++;
      schedule(connect,newlyLegacy?0:Math.min(10000,750*2**Math.min(attempts-1,4)));
    }
    async function fillGap() {
      if(recovery || cancelled || !replay)return;
      recovery=true;
      try {
        const result=await api<{balls:Ball[]}>('/api/matches/'+encodeURIComponent(matchId)+'/balls?since='+replay.cursor,undefined,undefined,ctrl.signal);
        if(cancelled)return;
        if(!Array.isArray(result.balls)) throw new Error('Invalid ball history');
        const restored=replay.ingest([...result.balls].sort((a,b)=>a.seq-b.seq));
        publish(restored);
        if(restored.invalid||restored.overflow||restored.gap) recoverConnection('Recovering missed deliveries…',restored.invalid);
        else if(socket?.readyState===WebSocket.OPEN){setConnection('live');setError('');}
      } catch {
        if(!cancelled)recoverConnection('Recovering missed deliveries…');
      } finally {recovery=false;}
    }
    function connect() {
      if(cancelled || !replay)return;
      if(!navigator.onLine){setConnection('offline');return;}
      if(socket && (socket.readyState===WebSocket.OPEN || socket.readyState===WebSocket.CONNECTING))return;
      clearTimer();
      setConnection(attempts?'reconnecting':'connecting');
      const scheme=location.protocol==='https:'?'wss:':'ws:';
      const url=scheme+'//'+location.host+'/ws?matchId='+encodeURIComponent(matchId)+'&since='+replay.cursor+(forceLegacy?'':'&protocol='+COMPACT_PROTOCOL);
      const ws=new WebSocket(url);
      socket=ws;
      let opened=false;
      ws.onopen=()=>{
        if(cancelled||socket!==ws)return;
        opened=true;setError('');
        // Remain connecting until replay catches the snapshot or the server
        // declares its replay barrier complete.
      };
      ws.onmessage=(msg)=>{
        if(cancelled||socket!==ws||!replay)return;
        const receivedAt=performance.now();
        let event:any;
        try{event=JSON.parse(msg.data);}catch{recoverConnection('Reconnecting to the live feed…',true);return;}
        if(!event||typeof event.type!=='string')return;
        if(event.type==='ball') {
          const result=replay.ingest([event],receivedAt);
          publish(result);
          if(result.invalid||result.overflow) {
            // Unknown compact payload, bad base or out-of-range patch: restart
            // from the last known-good sequence using the full legacy protocol.
            recoverConnection('Resynchronizing the live feed…',result.invalid);
            return;
          }
          if(result.gap){setConnection('reconnecting');void fillGap();}
          else if(replay.cursor>=snapshotSeq){attempts=0;setConnection('live');setError('');}
        } else if(event.type==='ready'&&event.matchId===matchId&&Number.isSafeInteger(event.seq)){
          if(event.seq>replay.cursor){setConnection('reconnecting');void fillGap();}
          else{attempts=0;setConnection('live');setError('');}
        } else if(event.type==='commentary' && Number.isSafeInteger(event.seq) && typeof event.commentary==='string') {
          const patch={commentary:event.commentary, ...(typeof event.commentarySource==='string'?{commentarySource:event.commentarySource}:{})};
          if(event.seq>replay.cursor) replay.addCommentary(event.seq,patch);
          else setFeed(old=>{const balls=patchBallCommentary(old.balls,event.seq,patch);return balls===old.balls?old:{...old,balls};});
        } else if(event.type==='error') {
          setError(typeof event.message==='string'?event.message:typeof event.error==='string'?event.error:'Live connection error');
          if(!forceLegacy) recoverConnection('Reconnecting with full score updates…',true);
        } else eventRef.current(event);
      };
      ws.onerror=()=>{if(socket===ws)ws.close();};
      ws.onclose=()=>{
        if(cancelled||socket!==ws)return;
        socket=null;
        setConnection(navigator.onLine?'reconnecting':'offline');
        // Some older deployments reject the compact query before handshake.
        // Fall back once rather than repeatedly using an unsupported protocol.
        if(!opened&&!forceLegacy)forceLegacy=true;
        attempts++;
        schedule(connect,Math.min(10000,750*2**Math.min(attempts-1,4))*(0.9+Math.random()*0.2));
      };
    }
    async function boot() {
      if(booting||cancelled)return;
      booting=true;
      try {
        const response=await api<{match:Match & {simulationActive?:boolean}}>('/api/matches/'+encodeURIComponent(matchId),undefined,undefined,ctrl.signal);
        if(cancelled)return;
        if(response.match?.id!==matchId||!Number.isSafeInteger(response.match?.seq)||response.match.seq<0||!isInningsState(response.match.state)) throw new Error('Invalid match snapshot');
        setMatch(response.match);
        snapshotSeq=response.match.seq;
        currentScoreSeq=snapshotSeq;
        replay=new BallReplayBuffer(Math.max(0,snapshotSeq-150),matchId);
        // The visible score is already this fresh snapshot. The replay cursor is
        // independent and intentionally older to fill the ball-by-ball feed.
        setFeed({score:response.match.state,balls:[],lastSeq:snapshotSeq,syncedAt:new Date().toISOString(),fromCache:false});
        connect();
      } catch(e) {
        if(cancelled)return;
        setError(humanError(e));setConnection('offline');
        schedule(()=>void boot(),2500);
      } finally {booting=false;}
    }
    function online() {clearTimer();if(replay)connect();else void boot();}
    function offline() {clearTimer();setConnection('offline');socket?.close();}
    window.addEventListener('online',online);window.addEventListener('offline',offline);
    void boot();
    return ()=>{
      cancelled=true;ctrl.abort();clearTimer();
      socket?.close();window.removeEventListener('online',online);window.removeEventListener('offline',offline);
      renderTrace.current=null;
    };
  },[matchId,retryCounter]);
  return {match,...feed,connection,error,retry:()=>setRetryCounter(n=>n+1)};
}

