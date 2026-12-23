import { useEffect, useRef, useState } from 'react';
import { api, humanError } from './api';
import type {Ball, Match, InningsState, Chat, Leader} from './types';

export type Connection = 'loading' | 'connecting' | 'live' | 'reconnecting' | 'offline';
export type EngagementEvent = {type:'chat'; message: Chat} | {type:'leaderboard'; leaderboard:Leader[]} | {type:'prediction_settled'; innings:number; over:number; bucket:string; status:string} | {type:string; [key:string]:unknown};
export function useLive(matchId: string, onEvent: (event: EngagementEvent)=>void) {
  const [match, setMatch] = useState<Match|null>(null);
  const [score, setScore] = useState<InningsState|null>(null);
  const [balls, setBalls] = useState<Ball[]>([]);
  const [connection,setConnection] = useState<Connection>('loading');
  const [lastSeq,setLastSeq] = useState(0);
  const [error,setError] = useState('');
  const [retryCounter,setRetryCounter] = useState(0);
  const cursor = useRef(0);
  const eventRef = useRef(onEvent);
  eventRef.current=onEvent;
  useEffect(() => {
    let cancelled=false;
    let socket:WebSocket|null=null, timer:ReturnType<typeof setTimeout>|null=null;
    let attempts=0, recovery=false;
    let snapshotSeq=0;
    const pending=new Map<number,Ball>();
    const ctrl=new AbortController();
    const patchCommentary = new Map<number,{commentary:string; commentarySource?:string}>();
    cursor.current=0;
    setConnection('loading');setError('');setBalls([]);setScore(null);setMatch(null);setLastSeq(0);
    function applyBall(ball: Ball) {
      if (!Number.isInteger(ball.seq) || ball.seq<=cursor.current) return;
      pending.set(ball.seq,ball);
      const batch:Ball[]=[];
      while(pending.has(cursor.current+1)) {
        const next=pending.get(cursor.current+1)!;
        pending.delete(next.seq);
        cursor.current=next.seq;
        batch.push({...next,...patchCommentary.get(next.seq)});
        patchCommentary.delete(next.seq);
      }
      if(!batch.length) return;
      setLastSeq(cursor.current);
      setBalls(old=>[...old,...batch].slice(-240));
      const newest=batch[batch.length-1];
      if(newest.seq>=snapshotSeq && newest.state) setScore(newest.state);
    }
    async function fillGap() {
      if(recovery || cancelled)return;
      recovery=true;
      try {
        const result=await api<{balls:Ball[]}>('/api/matches/'+encodeURIComponent(matchId)+'/balls?since='+cursor.current,undefined,undefined,ctrl.signal);
        if(!cancelled) result.balls.sort((a,b)=>a.seq-b.seq).forEach(applyBall);
      } catch {}
      finally {recovery=false;}
    }
    function connect() {
      if(cancelled)return;
      if(socket && (socket.readyState===WebSocket.OPEN || socket.readyState===WebSocket.CONNECTING))return;
      setConnection(attempts?'reconnecting':'connecting');
      const scheme=location.protocol==='https:'?'wss:':'ws:';
      socket=new WebSocket(scheme+'//'+location.host+'/ws?matchId='+encodeURIComponent(matchId)+'&since='+cursor.current);
      socket.onopen=()=>{
        if(cancelled)return;
        attempts=0;setConnection('live');setError('');
      };
      socket.onmessage=(msg)=>{
        if(cancelled)return;
        try {
          const event=JSON.parse(msg.data);
          if(event.type==='ball') {
            applyBall(event);
            if(event.seq>cursor.current)void fillGap();
          } else if(event.type==='commentary' && Number.isInteger(event.seq)) {
            const patch={commentary:event.commentary, commentarySource:event.commentarySource};
            if(event.seq>cursor.current) {
              patchCommentary.set(event.seq,patch);
              if(patchCommentary.size>500) patchCommentary.delete(patchCommentary.keys().next().value!);
            } else {
              setBalls(old=>old.map(b=>b.seq===event.seq?{...b,...patch}:b));
            }
          } else if(event.type==='error') {
            setError(event.message || event.error || 'Live connection error');
          } else eventRef.current(event);
        } catch {}
      };
      socket.onerror=()=>socket?.close();
      socket.onclose=()=>{
        if(cancelled)return;
        setConnection(navigator.onLine?'reconnecting':'offline');
        attempts++;
        timer=setTimeout(connect,Math.min(10000,750*2**Math.min(attempts-1,4)));
      };
    }
    async function boot() {
      try {
        const response=await api<{match:Match}>('/api/matches/'+encodeURIComponent(matchId),undefined,undefined,ctrl.signal);
        if(cancelled)return;
        setMatch(response.match);
        setScore(response.match.state);
        snapshotSeq=Number(response.match.seq)||0;
        cursor.current=Math.max(0,snapshotSeq-150);
        setLastSeq(cursor.current);
        connect();
      } catch(e) {
        if(cancelled)return;
        setError(humanError(e));setConnection('offline');
        timer=setTimeout(boot,2500);
      }
    }
    function online() {
      if(timer)clearTimeout(timer);
      if(socket)connect();else void boot();
    }
    function offline() {setConnection('offline');socket?.close()}
    window.addEventListener('online',online);window.addEventListener('offline',offline);
    void boot();
    return ()=>{
      cancelled=true;ctrl.abort();if(timer)clearTimeout(timer);
      socket?.close();window.removeEventListener('online',online);window.removeEventListener('offline',offline);
    };
  },[matchId,retryCounter]);
  return {match,score,balls,connection,lastSeq,error,retry:()=>setRetryCounter(n=>n+1)};
}
