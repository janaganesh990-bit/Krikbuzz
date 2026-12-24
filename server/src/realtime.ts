import type { Server } from 'node:http';
import type { Pool } from 'pg';
import { WebSocket, WebSocketServer } from 'ws';
import { performance } from 'node:perf_hooks';
import { compactBall } from './compact.js';
import { recordTiming,recordCount } from './performance.js';

type Event = {type: string; seq?: number; [key: string]: any};
type Ball = Event & {seq:number; matchId:string; state: Record<string,unknown>};
type Frame = {message:Event; wire?:Buffer};
type Entry = Frame & {message:Ball; compact?:Buffer|null; published?:boolean};
type Session={ws:WebSocket,matchId:string,compact:boolean,base?:Ball,buffering:boolean,watermark:number,buffer:Map<number,Entry>,updates:Frame[],alive:boolean};
type Cache={high:number,observedHigh:number,headKnown:boolean,verifiedUntil:number,recent:Map<number,Entry>,commentary:Map<number,{commentary:string;commentarySource?:string}>};
const boundedInt=(value:string|undefined,defaultValue:number,max:number)=>{
  const n=Number(value);
  return value && Number.isInteger(n) && n>0 ? Math.min(n,max) : defaultValue;
};

export function createHub(server:Server,pool:Pool) {
  const rooms=new Map<string,Set<Session>>();
  const caches=new Map<string,Cache>();
  const recentLimit=boundedInt(process.env.WS_RECENT_BALLS,256,1024);
  const roomLimit=boundedInt(process.env.WS_CACHE_MATCHES,16,64);
  const inflight=new Map<string,Promise<any>>();
  const dbEntries=new WeakMap<object,Entry>();
  const seenEvents=new Map<string,true>();
  let healthy=true, managedTransport=false, generation=0, count=0, stopped=false;
  const wss=new WebSocketServer({noServer:true,maxPayload:8*1024,perMessageDeflate:false});
  const allowed=(origin:string|undefined,host:string|undefined)=>{
    if(!origin)return true;
    try {
      const hostname=new URL(origin).host;
      const configured=process.env.ALLOWED_ORIGINS?.split(',').map(s=>s.trim()).filter(Boolean)??[];
      return hostname===host || configured.includes(origin) || (process.env.NODE_ENV!=='production' && ['localhost:5173','localhost:3000','127.0.0.1:5173','127.0.0.1:3000'].includes(hostname));
    } catch {return false;}
  };
  server.on('upgrade',(req,socket,head)=>{
    let url:URL;
    try{url=new URL(req.url||'/', 'http://localhost');}catch{socket.destroy();return;}
    if(url.pathname!=='/ws'){socket.destroy();return;}
    const matchId=url.searchParams.get('matchId'),raw=url.searchParams.get('since')??'0',protocol=url.searchParams.get('protocol');
    const since=Number(raw);
    if(!matchId||!Number.isSafeInteger(since)||since<0||!/^\d+$/.test(raw)||!allowed(req.headers.origin,req.headers.host)||
       (protocol!==null&&protocol!=='compact'&&protocol!=='legacy')){
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');socket.destroy();return;
    }
    wss.handleUpgrade(req,socket,head,ws=>{
      if(stopped||!healthy){ws.close(1013,'Event stream reconnecting; retry with last sequence');return;}
      void connect(ws,matchId,since,protocol==='compact');
    });
  });
  function cached(matchId:string,create=true):Cache|undefined {
    let c=caches.get(matchId);
    if(c){caches.delete(matchId);caches.set(matchId,c);return c;}
    if(!create)return;
    if(caches.size>=roomLimit)caches.delete(caches.keys().next().value!);
    c={high:0,observedHigh:0,headKnown:false,verifiedUntil:0,recent:new Map(),commentary:new Map()};caches.set(matchId,c);return c;
  }
  function prune(c:Cache){
    for(const seq of c.recent.keys())if(seq<=c.high-recentLimit)c.recent.delete(seq);
    for(const seq of c.commentary.keys())if(seq<=c.high-recentLimit)c.commentary.delete(seq);
    while(c.commentary.size>recentLimit)c.commentary.delete(c.commentary.keys().next().value!);
  }
  /** Freshness is owned by the local committed publisher or healthy broker consumer. */
  function trustedHead(c:Cache|undefined) {
    return !!c?.headKnown&&c.high>=c.observedHigh&&(!managedTransport||c.verifiedUntil>Date.now());
  }
  function latest(matchId:string):Ball|undefined {
    if(!healthy)return;
    const c=cached(matchId,false);
    if(c&&trustedHead(c))return c.recent.get(c.high)?.message;
  }
  function readRecent(matchId:string,since:number,high?:number):Ball[]|undefined {
    if(!healthy)return;
    const c=cached(matchId,false); if(!c||(high===undefined&&!trustedHead(c)))return;
    const through=high??c.high;
    if(since>through || through>c.high || through-since>recentLimit)return;
    const result:Ball[]=[];
    for(let seq=since+1;seq<=through;seq++){
      const e=c.recent.get(seq);if(!e)return;
      result.push(e.message);
    }
    return result;
  }
  function entry(ball:Ball):Entry {
    const c=cached(ball.matchId)!;
    const previous=c.recent.get(ball.seq);
    if(previous){
      // A durable DB result may already contain commentary before its asynchronous
      // notification arrives. Never replace enriched text with an older fallback.
      if(ball.commentarySource==='groq' && previous.message.commentarySource!=='groq') {
        previous.message={...previous.message,commentary:ball.commentary,commentarySource:ball.commentarySource};
        previous.wire=undefined;previous.compact=undefined;
      }
      return previous;
    }
    let e=dbEntries.get(ball);
    if(!e){
      const patch=c.commentary.get(ball.seq);
      e={message:patch?{...ball,...patch}:ball};
      dbEntries.set(ball,e);
    }
    if(ball.seq>c.high-recentLimit){
      c.recent.set(ball.seq,e);
      c.high=Math.max(c.high,ball.seq);
      prune(c);
    }
    return e;
  }
  function encode(frame:Frame):Buffer {
    if(!frame.wire){
      const start=performance.now();
      frame.wire=Buffer.from(JSON.stringify(frame.message));
      recordTiming('ws.serialize.full_ms',performance.now()-start);
      recordCount('ws.serialize.full_count');
    }
    return frame.wire;
  }
  function compactEncode(e:Entry,base:Ball):Buffer|null {
    if(e.compact===undefined){
      const start=performance.now();
      const delta=compactBall(base,e.message);
      // The previous base is the same logical sequence for all eligible recipients.
      if(delta){
        const wire=Buffer.from(JSON.stringify(delta));
        e.compact=wire.length<=1024||wire.length<encode(e).length?wire:null;
      }else e.compact=null;
      recordTiming('ws.serialize.compact_ms',performance.now()-start);
      recordCount('ws.serialize.compact_count');
    }
    return e.compact;
  }
  function sendFrame(s:Session,wire:Buffer):boolean{
    if(s.ws.readyState!==WebSocket.OPEN)return false;
    if(s.ws.bufferedAmount>2*1024*1024){
      recordCount('ws.slow_consumers');
      s.ws.close(1013,'Slow consumer, reconnect with last sequence');return false;
    }
    try{s.ws.send(wire,{binary:false});return true;}catch{s.ws.close();return false;}
  }
  function send(s:Session,msg:Frame):boolean{return sendFrame(s,encode(msg));}
  function sendBall(s:Session,e:Entry):boolean {
    const msg=e.message;
    if(msg.seq<=s.watermark)return true;
    if(msg.seq!==s.watermark+1){s.ws.close(1013,'Sequence gap, replay required');return false;}
    const delta=s.compact&&s.base?.seq===msg.seq-1?compactEncode(e,s.base):null;
    const wire=delta??encode(e);
    if(sendFrame(s,wire)){
      s.watermark=msg.seq;
      if(s.compact)s.base=msg;
      recordCount(delta?'ws.bytes.compact':'ws.bytes.legacy',wire.length);
      return true;
    }
    return false;
  }
  function remove(s:Session){
    const group=rooms.get(s.matchId);
    if(group?.delete(s))count--;
    if(group?.size===0)rooms.delete(s.matchId);
  }
  // Share equivalent simultaneous reads during reconnect storms. Results never
  // outlive the in-flight query, so PostgreSQL is still the authoritative fallback.
  function singleFlight<T>(key:string,read:()=>Promise<T>):Promise<T>{
    const existing=inflight.get(key);if(existing)return existing;
    const p=read().finally(()=>{if(inflight.get(key)===p)inflight.delete(key)});
    inflight.set(key,p);return p;
  }
  async function sendReplay(s:Session,balls:Ball[],born:number){
    for(let i=0;i<balls.length;i++){
      if(born!==generation||!healthy||s.ws.readyState!==WebSocket.OPEN)return false;
      if(!sendBall(s,entry(balls[i])))return false;
      if(i%32===31)await new Promise<void>(resolve=>setImmediate(resolve));
    }
    return true;
  }
  async function connect(ws:WebSocket,matchId:string,since:number,compact:boolean){
    const started=performance.now(), born=generation;
    // Register before selecting a high-water. Later commits are buffered.
    const s:Session={ws,matchId,compact,buffering:true,watermark:since,buffer:new Map(),updates:[],alive:true};
    let group=rooms.get(matchId);
    if(!group){group=new Set();rooms.set(matchId,group);}
    group.add(s);count++;
    ws.on('error',()=>remove(s));
    ws.on('close',()=>remove(s));
    ws.on('pong',()=>s.alive=true);
    ws.on('message',()=>{/* score subscriptions are read only */});
    try {
      // A cached committed high-water suffices for a covered replay; otherwise
      // consult the source of truth (including when since > cached high).
      let high:number;
      const known=latest(matchId);
      // A broker reconnect can deliver an old retry before fresh announcements.
      // Require a post-reconnect authoritative high-water read in that epoch.
      // Even during a healthy subscription, revalidate after a short quiet TTL.
      const hit=known && since<=known.seq ? readRecent(matchId,since,known.seq):undefined;
      if(hit){
        high=known!.seq;
        recordCount('ws.replay.cache_hit');
        if(!await sendReplay(s,hit,born))return;
      }else{
        recordCount('ws.replay.db_fallback');
        let match=await singleFlight('match:'+matchId,()=>pool.query('SELECT seq FROM matches WHERE id=$1',[matchId]));
        // A concurrent earlier snapshot may predate the client's REST cursor.
        if(match.rows[0] && since>Number(match.rows[0].seq)) match=await pool.query('SELECT seq FROM matches WHERE id=$1',[matchId]);
        if(born!==generation||!healthy||ws.readyState!==WebSocket.OPEN)return;
        if(!match.rows[0]){send(s,{message:{type:'error',error:'Match not found'}});ws.close(1008,'Unknown match');return;}
        high=Number(match.rows[0].seq);
        const observed=cached(matchId)!;observed.observedHigh=Math.max(observed.observedHigh,high);
        if(since>high){send(s,{message:{type:'error',error:'Cursor ahead of stream',lastSeq:high}});ws.close(1008,'Invalid sequence');return;}
        while(s.watermark<high && ws.readyState===WebSocket.OPEN && born===generation && healthy){
          // Another reconnect may have populated the contiguous recent range.
          const cachedTail=readRecent(matchId,s.watermark,high);
          if(cachedTail){
            if(!await sendReplay(s,cachedTail,born))return;
            break;
          }
          const from=s.watermark;
          const {rows}=await singleFlight(`page:${matchId}:${from}:${high}`,()=>pool.query('SELECT payload FROM balls WHERE match_id=$1 AND seq>$2 AND seq<=$3 ORDER BY seq LIMIT 250',[matchId,from,high]));
          if(born!==generation||!healthy||ws.readyState!==WebSocket.OPEN)return;
          if(!rows.length){ws.close(1013,'Incomplete replay');return;}
          if(!await sendReplay(s,rows.map(row=>row.payload),born))return;
          // Yield and allow pending frames to drain before more DB pages.
          await new Promise<void>(resolve=>setImmediate(resolve));
        }
        if(born===generation&&healthy&&s.watermark>=high){
          const current=cached(matchId,false);
          if(current&&current.high>=high){current.headKnown=true;current.verifiedUntil=Date.now()+3000;}
        }
      }
      // No await between buffer drain and mode switch: live events cannot interleave.
      if(ws.readyState===WebSocket.OPEN && born===generation && healthy){
        for(const e of [...s.buffer.values()].sort((a,b)=>a.message.seq-b.message.seq))if(!sendBall(s,e))return;
        s.buffer.clear();
        for(const message of s.updates)if(!send(s,message))return;
        s.updates.length=0;s.buffering=false;
        // Explicit replay/live boundary; existing consumers ignore other event types.
        send(s,{message:{type:'ready',matchId,seq:s.watermark}});
      }
    }catch(e){console.error('WebSocket replay failed',e);ws.close(1011,'Replay failed');}
    finally{recordTiming('ws.replay_ms',performance.now()-started);}
  }
  const timer=setInterval(()=>{
    for(const group of rooms.values())for(const s of group){
      if(!s.alive){s.ws.terminate();remove(s);continue;}
      s.alive=false;try{s.ws.ping();}catch{s.ws.terminate();remove(s);}
    }
  },25000);timer.unref();
  function unique(id:string):boolean{
    if(seenEvents.has(id))return false;
    seenEvents.set(id,true);
    if(seenEvents.size>4096)seenEvents.delete(seenEvents.keys().next().value!);
    return true;
  }
  /** Broadcast one committed event, whether produced locally or received via broker. */
  function broadcast(matchId:string,msg:any,eventId?:string|number){
    if(stopped||!healthy||typeof msg?.type!=='string')return;
    const start=performance.now();
    let frame:Frame, ball:Entry|undefined;
    if(msg.type==='ball'){
      if(!Number.isSafeInteger(msg.seq)||msg.matchId!==matchId||!msg.state)return;
      // DB replay may have cached a durable ball before the broker announces it.
      // Only a *published* cache entry can suppress its first live fan-out.
      const before=cached(matchId,false), oldHigh=before?.high??0, verified=before?.verifiedUntil??0;
      ball=entry(msg as Ball);
      if(ball.published)return;
      ball.published=true;
      // Gateway-local publish timestamp is wire metadata only, never written
      // to the persistent ball log. Retries retain the first send timestamp.
      ball.message={...ball.message,publishedAt:new Date().toISOString()};
      ball.wire=undefined;ball.compact=undefined;frame=ball;
      const c=cached(matchId,false);
      if(c){
        if(!managedTransport&&msg.seq>=oldHigh)c.headKnown=true;
        else if(msg.seq===oldHigh+1&&verified>0&&c.headKnown)c.verifiedUntil=Date.now()+3000;
        else if(msg.seq>oldHigh+1){c.headKnown=false;c.verifiedUntil=0;}
      }
    }else{
      const chatId=msg.type==='chat'?msg.message?.id:undefined;
      const key=eventId!==undefined?`event:${eventId}`:undefined;
      if(key&&!unique(key))return;
      if(chatId!==undefined&&!unique(`chat:${matchId}:${chatId}`))return;
      // Asynchronously committed AI commentary patches cached balls. Persisted
      // replay payloads carry the same update even after eviction.
      if(msg.type==='commentary' && Number.isSafeInteger(msg.seq) && typeof msg.commentary==='string'){
        const c=cached(matchId)!;
        const existing=c.recent.get(msg.seq!);
        const patch={commentary:msg.commentary,commentarySource:msg.commentarySource};
        if(c.commentary.get(msg.seq!)?.commentary===patch.commentary &&
           c.commentary.get(msg.seq!)?.commentarySource===patch.commentarySource)return;
        if(msg.seq!>c.high-recentLimit){
          c.commentary.set(msg.seq!,patch);prune(c);
        }
        if(existing){
          existing.message={...existing.message,...patch};existing.wire=undefined;existing.compact=undefined;
        }
      }
      frame={message:msg};
    }
    const group=rooms.get(matchId);let delivered=0;
    if(group)for(const s of group){
      if(ball){
        if(ball.message.seq<=s.watermark)continue;
        if(s.buffering){
          s.buffer.set(ball.message.seq,ball);
          if(s.buffer.size>512)s.ws.close(1013,'Replay buffer exceeded');
        }else if(sendBall(s,ball))delivered++;
      }else if(!s.buffering){
        if(send(s,frame))delivered++;
      }else{
        s.updates.push(frame);
        if(s.updates.length>256)s.ws.close(1013,'Replay update buffer exceeded');
      }
    }
    recordTiming('ws.broadcast_ms',performance.now()-start);
    recordCount('ws.broadcast_recipients',delivered);
  }
  /** Invalidate on broker disconnect/reconnect; force every affected cursor to replay. */
  function invalidate(matchId?:string){
    generation++;
    if(matchId===undefined){
      caches.clear();seenEvents.clear();inflight.clear();
    }else{
      caches.delete(matchId);
      // In-flight replay must not repopulate an invalidated cache.
      inflight.clear();
    }
    // A shared generation fences all in-flight reads, therefore all replaying
    // sessions are closed when any room is invalidated.
    for(const [id,group] of rooms)for(const s of group){
      if(matchId===undefined||id===matchId||s.buffering)
        s.ws.close(1013,'Event stream changed; reconnect with last sequence');
    }
  }
  function setTransportHealthy(value:boolean){
    managedTransport=true;
    if(healthy===value)return;
    invalidate();healthy=value;
  }
  function stop(){
    stopped=true;clearInterval(timer);
    for(const group of rooms.values())for(const s of group)s.ws.terminate();
    rooms.clear();caches.clear();seenEvents.clear();inflight.clear();count=0;wss.close();
  }
  return {broadcast,stop,connectionCount:()=>count,latest,readRecent,invalidate,clearCache:invalidate,setTransportHealthy};
}
