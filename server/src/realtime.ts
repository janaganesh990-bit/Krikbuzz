import type { Server } from 'node:http';
import type { Pool } from 'pg';
import { WebSocket, WebSocketServer } from 'ws';
type Session={ws:WebSocket,matchId:string,buffering:boolean,watermark:number,buffer:Map<number,any>,updates:any[],alive:boolean};
export function createHub(server:Server,pool:Pool) {
  const sockets=new Set<Session>();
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
    const matchId=url.searchParams.get('matchId'),raw=url.searchParams.get('since')??'0';
    const since=Number(raw);
    if(!matchId||!Number.isSafeInteger(since)||since<0||!/^\d+$/.test(raw)||!allowed(req.headers.origin,req.headers.host)){
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');socket.destroy();return;
    }
    wss.handleUpgrade(req,socket,head,ws=>{
      void connect(ws,matchId,since);
    });
  });
  function send(s:Session,msg:any):boolean{
    if(s.ws.readyState!==WebSocket.OPEN)return false;
    if(s.ws.bufferedAmount>2*1024*1024){s.ws.close(1013,'Slow consumer, reconnect with last sequence');return false;}
    try{s.ws.send(JSON.stringify(msg));return true;}catch{s.ws.close();return false;}
  }
  function sendBall(s:Session,msg:any):boolean {
    if(msg.seq<=s.watermark)return true;
    if(msg.seq!==s.watermark+1){s.ws.close(1013,'Sequence gap, replay required');return false;}
    if(send(s,msg)){s.watermark=msg.seq;return true;}return false;
  }
  async function connect(ws:WebSocket,matchId:string,since:number){
    // Register before the high-water read. Any later committed delivery is buffered.
    const s:Session={ws,matchId,buffering:true,watermark:since,buffer:new Map(),updates:[],alive:true};
    sockets.add(s);
    ws.on('error',()=>sockets.delete(s));
    ws.on('close',()=>sockets.delete(s));
    ws.on('pong',()=>s.alive=true);
    ws.on('message',()=>{/* score subscriptions are read only */});
    try {
      const match=await pool.query('SELECT seq FROM matches WHERE id=$1',[matchId]);
      if(!match.rows[0]){send(s,{type:'error',error:'Match not found'});ws.close(1008,'Unknown match');return;}
      const high=Number(match.rows[0].seq);
      if(since>high){send(s,{type:'error',error:'Cursor ahead of stream',lastSeq:high});ws.close(1008,'Invalid sequence');return;}
      while(s.watermark<high && ws.readyState===WebSocket.OPEN){
        const {rows}=await pool.query('SELECT payload FROM balls WHERE match_id=$1 AND seq>$2 AND seq<=$3 ORDER BY seq LIMIT 250',[matchId,s.watermark,high]);
        if(!rows.length){ws.close(1013,'Incomplete replay');return;}
        for(const row of rows) if(!sendBall(s,row.payload))return;
        // Yield and allow pending frames to drain before more DB pages.
        await new Promise<void>(resolve=>setImmediate(resolve));
      }
      // No await between buffer drain and mode switch: live events cannot interleave.
      if(ws.readyState===WebSocket.OPEN){
        for(const msg of [...s.buffer.values()].sort((a,b)=>a.seq-b.seq)) if(!sendBall(s,msg))return;
        s.buffer.clear();
        for(const message of s.updates)if(!send(s,message))return;
        s.updates.length=0;
        s.buffering=false;
      }
    } catch(e){console.error('WebSocket replay failed',e);ws.close(1011,'Replay failed');}
  }
  const timer=setInterval(()=>{
    for(const s of sockets){if(!s.alive){s.ws.terminate();sockets.delete(s);continue;}s.alive=false;try{s.ws.ping();}catch{s.ws.terminate();}}
  },25000); timer.unref();
  function broadcast(matchId:string,msg:any){
    for(const s of sockets){
      if(s.matchId!==matchId)continue;
      if(msg.type==='ball'){
        if(s.buffering){
          s.buffer.set(msg.seq,msg);
          if(s.buffer.size>10000)s.ws.close(1013,'Replay buffer exceeded');
        } else sendBall(s,msg);
      }else if(!s.buffering)send(s,msg);
      else{
        s.updates.push(msg);
        if(s.updates.length>1000)s.ws.close(1013,'Replay update buffer exceeded');
      }
    }
  }
  function stop(){clearInterval(timer);for(const s of sockets)s.ws.terminate();wss.close();}
  return {broadcast,stop,connectionCount:()=>sockets.size};
}
