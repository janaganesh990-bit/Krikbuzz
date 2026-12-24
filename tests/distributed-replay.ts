import assert from 'node:assert/strict';
import WebSocket from 'ws';
const urls=(process.env.TEST_BASE_URLS||'http://localhost:3000,http://localhost:3001').split(',');
assert.equal(urls.length,2,'Provide writer and second gateway URLs');
const head=async(base:string)=>{const r=await fetch(base+'/api/matches/demo');assert(r.ok);return Number((await r.json() as any).match.seq)};
async function receive(base:string,since:number,count:number){
  const url=new URL('/ws',base);url.protocol=url.protocol==='https:'?'wss:':'ws:';
  url.searchParams.set('matchId','demo');url.searchParams.set('since',String(since));
  const s=new WebSocket(url),got:number[]=[];
  try{return await new Promise<number[]>((resolve,reject)=>{
    const t=setTimeout(()=>reject(new Error('replay timed out')),20000);
    s.on('error',e=>{clearTimeout(t);reject(e)});
    s.on('message',raw=>{
      const m=JSON.parse(raw.toString());if(m.type!=='ball')return;
      got.push(Number(m.seq));if(got.length===count){clearTimeout(t);resolve(got)}
    });
  })}finally{s.terminate()}
}
const initial=await head(urls[0]),a=await receive(urls[0],initial,3);
assert.deepEqual(a,[initial+1,initial+2,initial+3]);
const last=a.at(-1)!;const until=Date.now()+15000;
while(await head(urls[1])<last+2){if(Date.now()>until)throw new Error('writer stalled');await new Promise(r=>setTimeout(r,250))}
const b=await receive(urls[1],last,3);
assert.deepEqual(b,[last+1,last+2,last+3]);
console.log(JSON.stringify({initial,firstGateway:a,secondGateway:b,orderedCrossGatewayReplay:true}));
