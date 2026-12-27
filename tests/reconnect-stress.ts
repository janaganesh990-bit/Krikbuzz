/** Read-only soak: disconnect multiple fans in each match, wait for missed balls,
 * reconnect and prove all replayed frames plus the next live event match PostgreSQL
 * REST history. Runs against local or explicitly selected public deployment. */
import assert from 'node:assert/strict';
import https from 'node:https';
import WebSocket from 'ws';
import {decodeBall} from '../web/src/liveProtocol.js';
import type {Ball} from '../web/src/types.js';
const base=new URL(process.env.TEST_BASE_URL||'http://127.0.0.1:3000');
const ids=(process.env.TEST_MATCH_IDS||'demo,south-derby').split(',');
const count=Number(process.env.TEST_RECONNECT_CLIENTS||10);
const missed=Number(process.env.TEST_MISSED_BALLS||4);
const agent=process.env.TEST_USE_ENV_PROXY==='1'?new https.Agent({proxyEnv:process.env} as any):undefined;
const sockets=new Set<WebSocket>();
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const get=async(path:string)=>{const r=await fetch(new URL(path,base),{signal:AbortSignal.timeout(15000)});assert(r.ok,path+' '+r.status);return r.json() as Promise<any>};
const head=async(id:string)=>Number((await get('/api/matches/'+id)).match.seq);
function receive(id:string,since:number,protocol:string){
 const url=new URL('/ws',base);url.protocol=base.protocol==='https:'?'wss:':'ws:';
 url.searchParams.set('matchId',id);url.searchParams.set('since',String(since));url.searchParams.set('protocol',protocol);
 const start=performance.now(),ws=new WebSocket(url,{handshakeTimeout:20000,...(agent?{agent}:{})});sockets.add(ws);
 return new Promise<{id:string,protocol:string,frames:Ball[],ready:number,readyMs:number}>((resolve,reject)=>{
   let last=since,previous:Ball|null=null,ready:number|null=null,readyMs=0,done=false;
   const frames:Ball[]=[];
   const finish=(error?:unknown)=>{if(done)return;done=true;clearTimeout(timer);ws.terminate();sockets.delete(ws);if(error)reject(error);else resolve({id,protocol,frames,ready:ready!,readyMs})};
   const timer=setTimeout(()=>finish(Error('replay/live timeout: '+id)),45000);
   ws.on('error',e=>finish(e));ws.on('close',()=>{if(!done)finish(Error('unexpected close '+id))});
   ws.on('message',buf=>{try{
     const raw=JSON.parse(buf.toString());
     if(raw.type==='ready'){
       assert.equal(raw.matchId,id);assert.equal(raw.seq,last,'ready watermark must follow replay');ready=last;readyMs=performance.now()-start;return;
     }
     if(raw.type!=='ball')return;
     assert.equal(raw.matchId,id,'cross-room event');assert.equal(raw.seq,last+1,'missing or duplicated sequence');
     const decoded=decodeBall(raw,previous);assert(decoded,'invalid compact/full event');previous=decoded;last=decoded.seq;frames.push(decoded);
     if(ready!==null&&last===ready+1)finish();
   }catch(e){finish(e)}});
 });
}
try{
 const starts=await Promise.all(ids.map(async id=>({id,seq:await head(id)})));
 const initial=await Promise.all(starts.flatMap(({id,seq})=>Array.from({length:count},(_,i)=>receive(id,seq,i%2?'compact':'legacy'))));
 const disconnected=initial.map(r=>({id:r.id,protocol:r.protocol,last:r.frames.at(-1)!.seq}));
 const deadline=Date.now()+45000;
 let caughtUp=false;
 while(Date.now()<deadline){
   const heads=new Map(await Promise.all(ids.map(async id=>[id,await head(id)] as const)));
   if(disconnected.every(r=>heads.get(r.id)!-r.last>=missed)){caughtUp=true;break}
   await sleep(1000);
 }
 assert(caughtUp,'matches did not advance while clients offline');
 const resumed=await Promise.all(disconnected.map(r=>receive(r.id,r.last,r.protocol)));
 const result=await Promise.all(ids.map(async id=>{
   const rows=resumed.filter(r=>r.id===id),old=disconnected.filter(r=>r.id===id);
   const min=Math.min(...old.map(r=>r.last));
   const history=(await get('/api/matches/'+id+'/balls?since='+min)).balls as Ball[];
   let replayed=0;
   for(let i=0;i<rows.length;i++){
     const r=rows[i],last=old[i].last;assert(r.ready-last>=missed,'not enough missed balls');
     assert.equal(r.frames.length,r.ready-last+1,'replayed all missing balls and next live delivery');
     replayed+=r.ready-last;
     for(const b of r.frames){const durable=history.find(x=>x.seq===b.seq);assert(durable);assert.deepEqual(b.state,durable.state,'authoritative state differs from reconstructed event');assert.equal(b.matchId,durable.matchId)}
   }
   return {matchId:id,clients:rows.length,replayed,liveAfterReconnect:rows.length,sequenceErrors:0,maxReadyMs:Math.round(Math.max(...rows.map(r=>r.readyMs)))};
 }));
 console.log(JSON.stringify({results:result,totalClients:resumed.length},null,2));
}finally{for(const ws of sockets)ws.terminate()}
