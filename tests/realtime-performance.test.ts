import {describe,it,expect} from 'vitest';
import {createServer} from 'node:http';
import {WebSocket} from 'ws';
import type {AddressInfo} from 'node:net';
import type {Pool} from 'pg';
import {createHub} from '../server/src/realtime.js';
import {compactBall} from '../server/src/compact.js';
import {advanceInnings,applyBall,initialState} from '../server/src/scoring.js';
import type {BallOutcome,State} from '../server/src/scoring.js';
import {perfSnapshot} from '../server/src/performance.js';

const dot:BallOutcome={runs:0,batRuns:0,extras:0,extraType:null,legal:true,wicket:false};
const four:BallOutcome={...dot,runs:4,batRuns:4};
const one:BallOutcome={...dot,runs:1,batRuns:1};
const wide:BallOutcome={runs:1,batRuns:0,extras:1,extraType:'wide',legal:false,wicket:false};
const wicket:BallOutcome={...dot,wicket:true};
function nextBall(seq:number,before:State,outcome:BallOutcome){
  const p=applyBall(advanceInnings(before),outcome),s=p.state;
  return {type:'ball',matchId:'demo',seq,innings:s.innings,inningsNumber:s.inningsNumber,cycle:s.cycle,
    over:p.over,ballNumber:p.ballNumber,legal:outcome.legal,legalBalls:s.legalBalls,runs:outcome.runs,
    batRuns:outcome.batRuns,extras:outcome.extras,extraType:outcome.extraType,wicket:outcome.wicket,
    batter:p.batter,bowler:p.bowler,score:{runs:s.runs,wickets:s.wickets,overs:s.overs,runRate:s.runRate,legalBalls:s.legalBalls},
    state:s,commentary:'Deterministic commentary',commentarySource:'fallback',createdAt:new Date().toISOString(),generatedAt:new Date().toISOString()};
}
function applyDelta(previous:any,patch:any){
  const state={...previous.state,...patch.statePatch.set};
  for(const key of ['batting','bowling']){
    if(!patch.statePatch.rows?.[key])continue;
    state[key]=[...state[key]];
    for(const [index,set] of patch.statePatch.rows[key])state[key][index]={...state[key][index],...set};
  }
  const {statePatch:_patch,baseSeq:_base,...rest}=patch;
  return {...rest,state};
}
const waitFor=async(fn:()=>boolean)=>{
  const end=Date.now()+3000;
  while(!fn()){if(Date.now()>end)throw new Error('timed out waiting for WebSocket events');await new Promise(r=>setTimeout(r,5));}
};

describe('compact WebSocket protocol',()=>{
  it('round-trips authoritative state across runs, illegals, wickets, overs, innings and demo cycles',()=>{
    let state=initialState(),prev:any,by=0,fby=0,n=0,resets=0;
    const choices=[dot,one,wide,four,dot,wicket,dot,one,four,one,dot];
    for(let seq=1;seq<=400;seq++){
      let ball={...nextBall(seq,state,choices[(seq-1)%choices.length]),publishedAt:new Date().toISOString()};state=ball.state;
      const raw=compactBall(prev,ball);
      if(raw){
        const wire=JSON.parse(JSON.stringify(raw));
        expect(wire.baseSeq).toBe(seq-1);
        expect(applyDelta(prev,wire)).toEqual(ball);
        const bytes=Buffer.byteLength(JSON.stringify(wire));
        expect(bytes).toBeLessThan(1100);
        by+=bytes;fby+=Buffer.byteLength(JSON.stringify(ball));n++;
      }else resets++;
      prev=ball;
    }
    expect(resets).toBeGreaterThan(2);
    expect(n).toBeGreaterThan(390);
    expect(by/fby).toBeLessThan(.22);
    console.info('Compact delta mean bytes:',(by/n).toFixed(1),'Full mean bytes:',(fby/n).toFixed(1),'Reduction:',(1-by/fby).toFixed(3));
  });
  it('does not send a patch across a missing sequence or removed field',()=>{
    const a=nextBall(1,initialState(),dot),b=nextBall(2,a.state,one);
    expect(compactBall(a,{...b,seq:3})).toBeNull();
    const state:Record<string,unknown>={...b.state};delete state.freeHit;
    expect(compactBall(a,{...b,state})).toBeNull();
  });
});

describe('realtime cache, protocol and broker recovery',()=>{
  it('shares encodings, preserves DB-ahead fan-out, enriches cached replay, and invalidates on broker loss',async()=>{
    const persisted=new Map<number,any>();
    let dbQueries=0;
    const pool={async query(sql:string,args:any[]){
      dbQueries++;
      if(sql.startsWith('SELECT seq FROM matches'))return {rows:[{seq:persisted.size}]};
      if(sql.startsWith('SELECT payload FROM balls'))return {rows:[...persisted.values()].filter(x=>x.seq>args[1]&&x.seq<=args[2]).slice(0,250).map(payload=>({payload}))};
      throw new Error('unexpected SQL '+sql);
    }} as unknown as Pool;
    const server=createServer(),hub=createHub(server,pool);
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const base='ws://127.0.0.1:'+(server.address() as AddressInfo).port+'/ws?matchId=demo';
    const sockets:WebSocket[]=[];
    async function client(since:number,compact=false){
      const ws=new WebSocket(base+'&since='+since+(compact?'&protocol=compact':''));
      sockets.push(ws);const received:any[]=[];
      const ready:any[]=[];
      ws.on('message',data=>{const event=JSON.parse(String(data));if(event.type==='ready')ready.push(event);else received.push(event);});
      await new Promise<void>((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});
      return {ws,received,ready};
    }
    try{
      const a=await client(0);
      await waitFor(()=>dbQueries>0);
      const b1=nextBall(1,initialState(),four);persisted.set(1,b1);
      // Another reconnect sees the committed row before broker publication.
      const b=await client(0,true);await waitFor(()=>b.received.length===1);
      expect(b.received[0]).toEqual(b1);
      expect(a.received.length).toBe(0);
      hub.broadcast('demo',b1,'ball-1');await waitFor(()=>a.received.length===1);
      expect(a.received[0]).toEqual({...b1,publishedAt:expect.any(String)});
      hub.broadcast('demo',b1,'ball-1'); // at-least-once retry
      const countBefore=dbQueries;
      const many=await Promise.all(Array.from({length:12},()=>client(0,true)));
      await waitFor(()=>many.every(x=>x.received.length===1));
      expect(dbQueries).toBe(countBefore);
      const countersBefore=perfSnapshot().counters;
      const b2=nextBall(2,b1.state,wide);persisted.set(2,b2);hub.broadcast('demo',b2,'ball-2');
      await waitFor(()=>a.received.length===2&&b.received.length===2&&many.every(x=>x.received.length===2));
      expect(b.received[1].state).toBeUndefined();
      expect(applyDelta(b.received[0],b.received[1])).toEqual({...b2,publishedAt:expect.any(String)});
      expect(a.received[1]).toEqual({...b2,publishedAt:b.received[1].publishedAt});
      expect(many.every(x=>JSON.stringify(x.received[1])===JSON.stringify(b.received[1]))).toBe(true);
      const countersAfter=perfSnapshot().counters;
      expect((countersAfter['ws.serialize.full_count']??0)-(countersBefore['ws.serialize.full_count']??0)).toBe(1);
      expect((countersAfter['ws.serialize.compact_count']??0)-(countersBefore['ws.serialize.compact_count']??0)).toBe(1);
      const patch={type:'commentary',seq:2,matchId:'demo',commentary:'AI verified',commentarySource:'groq'};
      persisted.set(2,{...b2,commentary:patch.commentary,commentarySource:patch.commentarySource});
      hub.broadcast('demo',patch,'commentary-2');
      await waitFor(()=>a.received.length===3);
      expect(hub.readRecent('demo',1)?.[0].commentary).toBe('AI verified');
      expect(hub.latest('demo')?.commentarySource).toBe('groq');
      const c=await client(1,true);await waitFor(()=>c.received.length===1);
      expect(c.received[0].commentary).toBe('AI verified');
      expect(c.received[0].state).toEqual(b2.state);
      hub.setTransportHealthy(false);
      await waitFor(()=>hub.connectionCount()===0);
      expect(hub.latest('demo')).toBeUndefined();
      expect(hub.readRecent('demo',0)).toBeUndefined();
      const b3=nextBall(3,b2.state,dot);persisted.set(3,b3); // missed broadcast
      hub.setTransportHealthy(true);
      // A broker may retry a historical publication first, even though later
      // messages were lost while this gateway was disconnected.
      hub.broadcast('demo',b1,'old-retry');
      const d=await client(0);await waitFor(()=>d.received.length===3&&d.ready.length===1);
      expect(d.received[2]).toEqual(b3);
      expect(d.ready[0].seq).toBe(3);
      expect(dbQueries).toBeGreaterThan(countBefore);
    }finally{
      for(const ws of sockets)ws.terminate();
      hub.stop();await new Promise<void>(resolve=>server.close(()=>resolve()));
    }
  },10000);
});

it('does not mistake a partially loaded cold history page for the durable head',async()=>{
  const history=Array.from({length:300},(_,i)=>({type:'ball',seq:i+1,matchId:'demo',state:{innings:1,runs:i}}));
  let secondPageStarted=false,release!:()=>void;
  const pendingPage=new Promise<void>(resolve=>{release=resolve;});
  const pool={async query(sql:string,args:any[]){
    if(sql.startsWith('SELECT seq FROM matches'))return {rows:[{seq:history.length}]};
    if(args[1]>=250){secondPageStarted=true;await pendingPage;}
    return {rows:history.filter(b=>b.seq>args[1]&&b.seq<=args[2]).slice(0,250).map(payload=>({payload}))};
  }} as unknown as Pool;
  const server=createServer(),hub=createHub(server,pool),sockets:WebSocket[]=[];
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='ws://127.0.0.1:'+(server.address() as AddressInfo).port+'/ws?matchId=demo&since=0';
  function client(){
    const ws=new WebSocket(url),seq:number[]=[],ready:number[]=[];sockets.push(ws);
    ws.on('message',buf=>{const event=JSON.parse(String(buf));if(event.type==='ball')seq.push(event.seq);if(event.type==='ready')ready.push(event.seq)});
    return {ws,seq,ready};
  }
  try{
    const first=client();await waitFor(()=>secondPageStarted&&first.seq.length===250);
    expect(hub.latest('demo')).toBeUndefined();
    first.ws.terminate();
    const next=client();await waitFor(()=>next.seq.length===250);
    release();await waitFor(()=>next.ready.length===1);
    expect(next.seq).toEqual(history.map(b=>b.seq));expect(next.ready).toEqual([300]);
    expect(hub.latest('demo')?.seq).toBe(300);
  }finally{
    release();for(const ws of sockets)ws.terminate();hub.stop();await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
},10000);
