import WebSocket from 'ws';
import assert from 'node:assert/strict';
import https from 'node:https';
const urls=(process.env.TEST_BASE_URLS||process.env.TEST_BASE_URL||'http://localhost:3000').split(',').map(x=>new URL(x));
const count=Number(process.env.TEST_CLIENTS||50),samples=Number(process.env.TEST_BALLS||10);
const protocol=process.env.TEST_PROTOCOL||'legacy';
const matchId=process.env.TEST_MATCH_ID||'demo';
const limit=Number(process.env.TEST_MAX_LATENCY_MS||1000);
const proxy=process.env.TEST_USE_ENV_PROXY==='1'?new https.Agent({proxyEnv:process.env} as any):undefined;
const status=async(base:URL,path:string)=>{const response=await fetch(new URL(path,base),{signal:AbortSignal.timeout(15000)});assert(response.ok,path+' '+response.status);return response.json() as Promise<any>};
async function calibrate(base:URL){
 const probes:{rtt:number,offset:number}[]=[];
 for(let i=0;i<3;i++){try{const a=Date.now(),r=await status(base,'/api/performance/time'),b=Date.now();probes.push({rtt:b-a,offset:Number(r.serverTime)-(a+b)/2});}catch{break;}}
 return probes.sort((a,b)=>a.rtt-b.rtt)[0]??{rtt:null,offset:0};
}
const calibration=await Promise.all(urls.map(calibrate));
const match=(await status(urls[0],'/api/matches/'+encodeURIComponent(matchId))).match;
const since=Number(match.seq);assert(Number.isSafeInteger(since));
type Receipt={receivedAt:number,latency:number,generation:number|null,generatedAt:number|null,published:number|null,bytes:number,encoding:string};
const clients:WebSocket[]=[],last=Array(count).fill(since),events=new Map<number,Map<number,Receipt>>();
let ready=0,closing=false,firstEligible=Infinity;
const anomalies:string[]=[];
let finish!:()=>void,fail!:(e:Error)=>void;
const done=new Promise<void>((r,j)=>{finish=r;fail=j});
const timer=setTimeout(()=>fail(new Error('benchmark timed out')),samples*4000+35000);
function complete(){return [...events.entries()].filter(([,r])=>r.size===count).sort(([a],[b])=>a-b)}
try{
 for(let i=0;i<count;i++){
  const base=urls[i%urls.length],url=new URL('/ws',base);url.protocol=base.protocol==='https:'?'wss:':'ws:';
  url.searchParams.set('matchId',matchId);url.searchParams.set('since',String(since));url.searchParams.set('protocol',protocol);
  const socket=new WebSocket(url,{handshakeTimeout:20000,...(proxy?{agent:proxy}:{})});clients.push(socket);
  let replayReady=false;
  socket.on('error',e=>{if(!closing)fail(e)});
  socket.on('close',()=>{if(!closing)fail(new Error('unexpected socket close '+i))});
  socket.on('message',buf=>{
    const now=Date.now(), m=JSON.parse(buf.toString());if(m.type==='ready'){if(m.matchId!==matchId||m.seq!==last[i])anomalies.push('incorrect ready watermark');if(!replayReady){replayReady=true;ready++;}return;}if(m.type!=='ball')return;
    if(m.matchId!==matchId)anomalies.push('cross-room delivery '+m.matchId);
    if(m.seq!==last[i]+1)anomalies.push(`client ${i}: expected ${last[i]+1}, got ${m.seq}`);
    last[i]=m.seq;
    if(ready!==count){firstEligible=Math.max(Number.isFinite(firstEligible)?firstEligible:since,m.seq+1);return}
    if(!Number.isFinite(firstEligible))firstEligible=m.seq;
    if(m.seq<firstEligible)return;
    const row=events.get(m.seq)??new Map<number,Receipt>();events.set(m.seq,row);
    const offset=calibration[i%urls.length].offset, receivedAt=now+offset;
    row.set(i,{receivedAt:now,latency:receivedAt-Date.parse(m.createdAt),generation:m.generatedAt?receivedAt-Date.parse(m.generatedAt):null,generatedAt:m.generatedAt?Date.parse(m.generatedAt):null,published:m.publishedAt?receivedAt-Date.parse(m.publishedAt):null,bytes:Buffer.byteLength(buf.toString()),encoding:m.protocol??(m.baseSeq!==undefined?'compact':'legacy')});
    if(complete().length>=samples+2)finish();
  });
 }
 await done;
 const rows=complete().slice(2,2+samples);
 assert.equal(rows.length,samples);
 assert.deepEqual(anomalies,[]);
 for(let i=1;i<rows.length;i++)assert.equal(rows[i][0],rows[i-1][0]+1,'missing live sequence');
 const receipts=rows.flatMap(([,r])=>[...r.values()]);
 const p=(arr:number[],q:number)=>{const a=arr.filter(Number.isFinite).sort((x,y)=>x-y);return a.length?Math.round(a[Math.max(0,Math.ceil(q*a.length)-1)]*100)/100:null};
 const spread=rows.map(([,r])=>{const a=[...r.values()].map(x=>x.receivedAt);return Math.max(...a)-Math.min(...a)});
 const generation=receipts.flatMap(r=>r.generation===null?[]:[r.generation]);
 const latency=receipts.map(r=>r.latency);
 const published=receipts.flatMap(r=>r.published===null?[]:[r.published]);
 const timestamps=rows.map(([,r])=>r.values().next().value?.generatedAt??null);
 const gaps=timestamps.slice(1).flatMap((t,i)=>t!==null&&timestamps[i]!==null?[t-timestamps[i]!]:[]);
 const report={matchId,clients:count,protocol,gateways:urls.length,ballSamples:samples,delivered:receipts.length,sequenceErrors:anomalies.length,fromSeq:rows[0][0],toSeq:rows.at(-1)?.[0],
  calibration,createdToReceiptMs:{p50:p(latency,.5),p95:p(latency,.95),max:p(latency,1)},generationToReceiptMs:{p50:p(generation,.5),p95:p(generation,.95),max:p(generation,1)},publishToReceiptMs:{p50:p(published,.5),p95:p(published,.95),max:p(published,1)},maxFanoutSpreadMs:p(spread,1),maxGenerationGapMs:p(gaps,1),medianPayloadBytes:p(receipts.map(r=>r.bytes),.5),maxPayloadBytes:p(receipts.map(r=>r.bytes),1)};
 console.log(JSON.stringify(report,null,2));
 assert((report.createdToReceiptMs.max??Infinity)<limit,'created-to-receipt latency target exceeded');
 if(generation.length)assert((report.generationToReceiptMs.max??Infinity)<limit,'generation-to-receipt latency target exceeded');
 assert((report.maxFanoutSpreadMs??Infinity)<limit,'fan-out spread target exceeded');
 if(process.env.TEST_MAX_BALL_GAP_MS)assert((report.maxGenerationGapMs??Infinity)<=Number(process.env.TEST_MAX_BALL_GAP_MS),'ball cadence target exceeded');
}finally{closing=true;clearTimeout(timer);for(const s of clients)s.terminate();}
