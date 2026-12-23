import assert from 'node:assert/strict';
import WebSocket from 'ws';
import {randomUUID} from 'node:crypto';
const base=process.env.TEST_BASE_URL||'http://127.0.0.1:3000';
async function request(path:string,body?:unknown,token?:string){const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});return{status:response.status,body:await response.json() as any};}
const ok:string[]=[];const check=(v:unknown,msg:string)=>{assert(v,msg);ok.push(msg)};
check((await request('/api/health')).body.status==='ok','health exact status');
const u={name:'Contract Test',email:`contract-${randomUUID()}@example.test`,password:'TestOnlyPassword-42!'};
const signup=await request('/api/auth/signup',{...u,role:'admin'});check(signup.status===201&&signup.body.user.role==='fan'&&signup.body.token,'signup & role escalation rejected');let token=signup.body.token;
check((await request('/api/auth/signup',u)).status===409,'duplicate signup rejected');
const login=await request('/api/auth/login',{email:u.email,password:u.password});check(login.status===200&&login.body.token,'login');token=login.body.token;
check((await request('/api/auth/login',{email:u.email,password:'incorrect-password'})).status===401,'invalid login rejected');
check((await request('/api/matches/demo/simulate',{},token)).status===403,'fan cannot simulate');
check((await request('/api/matches/demo/simulate',{})).status===401,'unauthenticated simulation rejected');
const m=(await request('/api/matches/demo')).body.match;check(m.id==='demo','demo match exists');
const balls=(await request('/api/matches/demo/balls?since=0')).body.balls;check(Array.isArray(balls)&&balls.every((b:any,i:number)=>b.seq===i+1),'durable ascending sequence');
check((await request('/api/matches/demo/balls?since=-1')).status===400,'invalid cursor rejected');
const prediction=(await request('/api/matches/demo/predictions/me',undefined,token)).body.openOver;
if(prediction){const first=await request('/api/matches/demo/predictions',{...prediction,bucket:'6-10'},token);check(first.status===201,'prediction stored');check((await request('/api/matches/demo/predictions',{...prediction,bucket:'11+'},token)).status===409,'duplicate prediction rejected');}
const leaderboard=await request('/api/matches/demo/leaderboard');check(leaderboard.status===200&&Array.isArray(leaderboard.body.leaderboard),'leaderboard contract');
const answer=await request('/api/matches/demo/ask',{question:'Who is the top scorer?'},token);check(answer.status===200&&typeof answer.body.answer==='string','grounded answer endpoint');
const refused=await request('/api/matches/demo/ask',{question:'What is the weather today?'},token);check(refused.status===200&&/not available/i.test(refused.body.answer),'unsupported question refused');
for(let i=0;i<5;i++){const r=await request('/api/matches/demo/chat',{text:'fuck you'},token);check(r.status===422,`abuse attempt ${i+1} blocked`)}
check((await request('/api/matches/demo/chat',{text:'hello'},token)).status===429,'sixth chat attempt rate-limited');
check(!(await request('/api/matches/demo/chat')).body.messages.some((x:any)=>x.userId===signup.body.user.id),'blocked chat never persisted');
const wsUrl=new URL('/ws',base);wsUrl.protocol=wsUrl.protocol==='https:'?'wss:':'ws:';wsUrl.searchParams.set('matchId','demo');wsUrl.searchParams.set('since',String(Math.max(0,m.seq-1)));
const expected=Number(wsUrl.searchParams.get('since'))+1;
const got=await new Promise<number[]>((resolve,reject)=>{const ws=new WebSocket(wsUrl);const seqs:number[]=[];const t=setTimeout(()=>{ws.close();reject(new Error('replay timeout'))},15000);ws.on('error',reject);ws.on('message',raw=>{const b=JSON.parse(raw.toString());if(b.type==='ball'){seqs.push(b.seq);if(seqs.length===3){clearTimeout(t);ws.close();resolve(seqs)}}})});
check(got.every((s,i)=>s===expected+i),'reconnect replay contiguous with live events');
console.log(JSON.stringify({passed:ok.length,checks:ok},null,2));
