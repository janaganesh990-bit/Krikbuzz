import WebSocket from 'ws';
import assert from 'node:assert/strict';
const url = new URL(process.env.TEST_BASE_URL || 'http://localhost:3000');
const wsBase = new URL('/ws',url); wsBase.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
const count=Number(process.env.TEST_CLIENTS || 50); const sampleCount=Number(process.env.TEST_BALLS || 10);
const fetchJson=async(path:string)=>{const r=await fetch(new URL(path,url)); assert(r.ok,`${path}: ${r.status}`);return r.json() as Promise<any>};
const match=await fetchJson('/api/matches'); const entry=(Array.isArray(match)?match:match.matches).find((x:any)=>x.id==='demo'); assert(entry,'demo missing');
const since=Number(entry.seq??entry.lastSeq??entry.last_seq??entry.state?.seq??0);
const clients:WebSocket[]=[]; const receipts=new Map<number, Map<number,number>>(); const delays:number[]=[]; const lastSeq=Array(count).fill(since); const anomalies:string[]=[];
let finish!:()=>void; const done=new Promise<void>(r=>finish=r); let opened=0; let startSeq=Infinity; let timer:ReturnType<typeof setTimeout>;
try {
 await Promise.all(Array.from({length:count},(_,i)=>new Promise<void>((resolve,reject)=>{
  const wsURL=new URL(wsBase); wsURL.searchParams.set('matchId','demo');wsURL.searchParams.set('since',String(since)); const ws=new WebSocket(wsURL);clients.push(ws);
  ws.on('open',()=>{opened++;resolve()});ws.on('error',reject);
  ws.on('message',raw=>{try{const event=JSON.parse(raw.toString()); if(event.type!=='ball')return; const seq=Number(event.seq); if(seq!==lastSeq[i]+1)anomalies.push(`client ${i}: expected ${lastSeq[i]+1}, got ${seq}`);lastSeq[i]=seq; if(opened<count){startSeq=Math.max(Number.isFinite(startSeq)?startSeq:0,seq+1);return} if(!Number.isFinite(startSeq))startSeq=seq; if(seq<startSeq)return; const stamp=Date.now(); let map=receipts.get(seq);if(!map){map=new Map();receipts.set(seq,map)}map.set(i,stamp); const created=event.createdAt??event.timestamp??event.created_at; if(created){const latency=stamp-(typeof created==='number'?created:Date.parse(created));if(Number.isFinite(latency))delays.push(latency)} if([...receipts.values()].filter(x=>x.size===count).length>=sampleCount)finish();}catch(e){anomalies.push(String(e))}});
 })));
 await Promise.race([done,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('load test timed out')),sampleCount*4000+15000)})]);
 const complete=[...receipts.entries()].filter(([,v])=>v.size===count).sort((a,b)=>a[0]-b[0]).slice(0,sampleCount);
 assert.equal(complete.length,sampleCount);assert.deepEqual(anomalies,[],'sequence anomalies'); for(let i=1;i<complete.length;i++)assert.equal(complete[i][0],complete[i-1][0]+1,'missing complete ball');
 const spreads=complete.map(([,v])=>Math.max(...v.values())-Math.min(...v.values())); const sorted=[...delays].sort((a,b)=>a-b);const report={clients:count,completeBalls:complete.length,delivered:count*complete.length,firstSequence:complete[0][0],lastSequence:complete.at(-1)?.[0],maxFanoutSpreadMs:Math.max(...spreads),maxTimestampLatencyMs:sorted.at(-1)??null,p95TimestampLatencyMs:sorted[Math.floor(sorted.length*.95)]??null,anomalies};console.log(JSON.stringify(report,null,2));assert(Math.max(...spreads)<1000,'fanout spread exceeds one second');if(sorted.length)assert(sorted.at(-1)!<1000,'event timestamp latency exceeds one second');
} finally {clearTimeout(timer!);for(const c of clients)c.close();}
