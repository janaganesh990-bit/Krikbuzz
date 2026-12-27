/**
 * Optional browser smoke/profile test for the actual built React UI.
 * Run after npm run build:
 *   CHROME_PATH=/path/to/chromium node --import tsx tests/frontend-browser.mjs
 * Tests against an isolated local mock backend, not the production database.
 */
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import express from 'express';
import WebSocket,{WebSocketServer} from 'ws';
import {applyBall,initialState} from '../server/src/scoring.ts';
import {compactBall} from '../server/src/compact.ts';

const dot={runs:0,batRuns:0,extras:0,extraType:null,wicket:false,legal:true};
const four={...dot,runs:4,batRuns:4};
const wide={...dot,runs:1,extras:1,extraType:'wide',legal:false};
const balls=[];
let state=initialState();
function produce(outcome){
 const progress=applyBall(state,outcome);state=progress.state;
 const event={type:'ball',seq:balls.length+1,matchId:'demo',innings:state.innings,over:progress.over,
  ballNumber:progress.ballNumber,legal:outcome.legal,legalBalls:state.legalBalls,runs:outcome.runs,
  batRuns:outcome.batRuns,extras:outcome.extras,extraType:outcome.extraType,wicket:outcome.wicket,
  batter:progress.batter,bowler:progress.bowler,score:{runs:state.runs,wickets:state.wickets,
  overs:state.overs,runRate:state.runRate,legalBalls:state.legalBalls},state,
  commentary:'Local test delivery',commentarySource:'fallback',createdAt:new Date().toISOString()};
 balls.push(event);return event;
}
const one=produce(dot),two=produce(four);
const alphaProgress=applyBall(initialState(),{...dot,runs:6,batRuns:6});
const alphaState=alphaProgress.state;
const alphaBall={...one,matchId:'qa-alpha',seq:1,runs:6,batRuns:6,state:alphaState,
  score:{runs:alphaState.runs,wickets:alphaState.wickets,overs:alphaState.overs,runRate:alphaState.runRate,legalBalls:alphaState.legalBalls},
  commentary:'Alpha test six'};
let alphaSnapshotUnavailable=false;
const requests=[],connections=[];
const app=express();
app.get('/api/matches',(_,res)=>res.json({matches:[{id:'demo',seq:balls.length,status:'live',simulationActive:true,state},
 {id:'qa-alpha',seq:1,status:'live',simulationActive:false,state:alphaState}]}));
app.get('/api/matches/qa-alpha',(_,res)=>{requests.push('alpha-snapshot');if(alphaSnapshotUnavailable)return res.status(503).json({error:'Test reconnect'});res.json({match:{id:'qa-alpha',seq:1,status:'live',simulationActive:false,state:alphaState}})});
app.get('/api/matches/qa-alpha/leaderboard',(_,res)=>{requests.push('alpha-leaderboard');res.json({leaderboard:[{userId:'alpha-user',name:'Alpha fan',rank:1,points:10,predictions:1}]})});
app.get('/api/matches/qa-alpha/chat',(_,res)=>{requests.push('alpha-chat');res.json({messages:[{id:'alpha-chat',userId:'alpha-user',name:'Alpha fan',text:'Alpha room only',createdAt:new Date().toISOString()}]})});
app.get('/api/matches/qa-alpha/balls',(req,res)=>res.json({balls:[alphaBall].filter(b=>b.seq>Number(req.query.since))}));
app.get('/api/matches/demo',(_,res)=>res.json({match:{id:'demo',seq:balls.length,status:'live',state}}));
app.get('/api/matches/demo/leaderboard',(_,res)=>{requests.push('leaderboard');res.json({leaderboard:[]})});
app.get('/api/matches/demo/chat',(_,res)=>{requests.push('chat');res.json({messages:[]})});
app.get('/api/matches/demo/balls',(req,res)=>res.json({balls:balls.filter(b=>b.seq>Number(req.query.since))}));
app.use(express.static(resolve('web/dist')));
const server=createServer(app),hub=new WebSocketServer({server,path:'/ws'});
hub.on('connection',(socket,req)=>{
 const url=new URL(req.url,'http://localhost'),since=Number(url.searchParams.get('since')),compact=url.searchParams.get('protocol')==='compact';
 const matchId=url.searchParams.get('matchId');
 connections.push({socket,since,compact,matchId});
 let previous;
 for(const b of (matchId==='qa-alpha'?[alphaBall]:balls).filter(b=>b.seq>since)){
  socket.send(JSON.stringify(compact&&compactBall(previous,b)||b));previous=b;
 }
});
function pause(ms){return new Promise(r=>setTimeout(r,ms));}
async function until(fn, description, timeout=8000){
 const start=Date.now();
 while(Date.now()-start<timeout){const result=await fn();if(result)return result;await pause(50);}
 throw Error('Timed out: '+description);
}
const profile=await mkdtemp(join(tmpdir(),'krikbuzz-browser-'));
let chrome,cdp;
const replies=new Map();
const browserErrors=[];
try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const port=server.address().port;
 // Isolated browser profile; no user account or credentials are involved.
 chrome=spawn(process.env.CHROME_PATH||'chromium',['--headless','--no-sandbox','--disable-dev-shm-usage','--disable-gpu',
  '--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],
  {stdio:'ignore'});
 let chromeError;
 chrome.on('error',err=>{chromeError=err});
 const debugPort=await until(async()=>{
   if(chromeError)throw chromeError;
   if(chrome.exitCode!==null)throw Error('Chromium exited before remote debugging was available: '+chrome.exitCode);
   try{return Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0])||null}catch{return null}
 },'Chromium debugging port',15000);
 const tabs=await (await fetch('http://127.0.0.1:'+debugPort+'/json/list')).json();
 cdp=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);
 await new Promise((r,j)=>{cdp.once('open',r);cdp.once('error',j)});
 let counter=0;
 function call(method,params={}){const id=++counter;return new Promise((resolve,reject)=>{const timeout=setTimeout(()=>{replies.delete(id);reject(Error(method+' timed out'))},5000);replies.set(id,{resolve,reject,timeout});cdp.send(JSON.stringify({id,method,params}))});}
 cdp.on('message',m=>{
 const data=JSON.parse(m.toString());
 if(data.method==='Runtime.exceptionThrown')browserErrors.push(data.params.exceptionDetails.text);
 const pending=replies.get(data.id);if(pending){clearTimeout(pending.timeout);replies.delete(data.id);data.error?pending.reject(Error(data.error.message)):pending.resolve(data.result)}
 });
 const evalJs=async expression=>(await call('Runtime.evaluate',{expression,returnByValue:true})).result.value;
 await call('Runtime.enable');
 await call('Page.navigate',{url:'http://127.0.0.1:'+port+'/?view=match&match=demo'});
 await until(()=>evalJs("document.querySelector('.score-sequence')?.textContent?.includes('#2')&&document.querySelector('.score-number')?.textContent?.startsWith('4/0')"),'initial score snapshot');
 const compact=await until(()=>connections.find(c=>c.compact),'compact websocket');
 await until(()=>evalJs("document.querySelectorAll('.timeline-event').length===2"),'ordered initial history replay');
 const three=produce(wide);compact.socket.send(JSON.stringify(compactBall(two,three)));
 await until(()=>evalJs("document.querySelector('.score-sequence')?.textContent?.includes('#3')&&document.querySelector('.score-number')?.textContent?.startsWith('5/0')"),'compact live scoreboard');
 const measure=seq=>until(()=>evalJs("performance.getEntriesByName('krikbuzz:ball-receipt-to-frame').filter(e=>e.detail?.seq==="+seq+").map(e=>e.duration).length?performance.getEntriesByName('krikbuzz:ball-receipt-to-frame').filter(e=>e.detail?.seq==="+seq+").map(e=>e.duration):null"),'receipt-to-frame metric seq '+seq);
 const metrics=await measure(3);
 compact.socket.send(JSON.stringify({type:'commentary',seq:3,commentary:'AI updated test commentary',commentarySource:'groq'}));
 await until(()=>evalJs("document.querySelector('.timeline-event')?.textContent?.includes('AI updated test commentary')"),'commentary patch');
 // Collect multiple visible-frame samples, with enough separation to observe
 // each render instead of a browser coalescing several updates.
 let previous=three;
 for(let i=0;i<7;i++){
  const next=produce(dot);compact.socket.send(JSON.stringify(compactBall(previous,next)));
  metrics.push(...await measure(next.seq));previous=next;
 }
 const beforeFallback=previous.seq;
 const fallbackBall=produce(dot);
 compact.socket.send(JSON.stringify({...compactBall(previous,fallbackBall),baseSeq:0}));
 const fallback=await until(()=>connections.find(c=>!c.compact&&c.since===beforeFallback),'legacy fallback from last good sequence');
 assert.equal(fallback.since,beforeFallback);
 await until(()=>evalJs("document.querySelector('.score-sequence')?.textContent?.includes('#"+fallbackBall.seq+"')&&document.querySelectorAll('.timeline-event').length==="+fallbackBall.seq),'fallback restored score and history');
 assert.equal(await evalJs("document.querySelector('.score-number')?.textContent?.startsWith('5/0')"),true);
 await until(()=>evalJs("document.querySelector('.connection')?.textContent?.includes('Live connection')"),'live sign after replay');
 // Independent history refreshes: settlement should not trigger chat fetch.
 await pause(300);
 const chatBefore=requests.filter(r=>r==='chat').length;
 const leaderBefore=requests.filter(r=>r==='leaderboard').length;
 fallback.socket.send(JSON.stringify({type:'prediction_settled',innings:1,over:1,bucket:'0-5',status:'settled'}));
 await until(()=>requests.filter(r=>r==='leaderboard').length>leaderBefore,'leaderboard refresh');
 await pause(200);
 assert.equal(requests.filter(r=>r==='chat').length,chatBefore);
 if(process.env.TEST_SCREENSHOTS_DIR){
  await mkdir(process.env.TEST_SCREENSHOTS_DIR,{recursive:true});
  await call('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  await pause(150);
  const desktop=await call('Page.captureScreenshot',{format:'png'});
  await writeFile(join(process.env.TEST_SCREENSHOTS_DIR,'desktop.png'),Buffer.from(desktop.data,'base64'));
 }
 await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await pause(100);
 assert.equal(await evalJs("document.documentElement.scrollWidth<=window.innerWidth&&!!document.querySelector('.score-number')"),true,'390px viewport has no horizontal overflow');
 assert.equal(await evalJs("document.querySelector('.scoreboard')&&getComputedStyle(document.querySelector('.scoreboard')).backgroundImage.includes('gradient')"),true,'Matchday scoreboard theme');
 if(process.env.TEST_SCREENSHOTS_DIR){
  const mobile=await call('Page.captureScreenshot',{format:'png'});
  await writeFile(join(process.env.TEST_SCREENSHOTS_DIR,'mobile.png'),Buffer.from(mobile.data,'base64'));
 }
 for(const [label,selector] of [['Scorecard','.scorecard-banner'],['Predict','.prediction-card'],['Chat','.expanded.chat-panel'],['Live','.feed-panel']]){
  await evalJs("Array.from(document.querySelectorAll('#match-tabs button')).find(b=>b.textContent.trim()==="+JSON.stringify(label)+").click()");
  await until(()=>evalJs("!!document.querySelector("+JSON.stringify(selector)+")"),label+' tab');
  assert.equal(await evalJs("document.documentElement.scrollWidth<=window.innerWidth"),true,label+' has no mobile horizontal overflow');
 }
 await evalJs("document.querySelector('.ask-tab').click()");
 await until(()=>evalJs("!!document.querySelector('[role=dialog] textarea')"),'Ask dialog');
 await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
 await until(()=>evalJs("!document.querySelector('[role=dialog]')"),'Escape closes dialog');
 await call('Emulation.setDeviceMetricsOverride',{width:320,height:740,deviceScaleFactor:1,mobile:true});
 await pause(100);
 assert.equal(await evalJs("document.documentElement.scrollWidth<=window.innerWidth"),true,'320px viewport has no horizontal overflow');
 // Regression: all match-scoped UI state, network cursors and cached public
 // scorecards are independent when switching and reconnecting.
 await until(()=>evalJs("Array.from(document.querySelectorAll('#match-select option')).some(o=>o.value==='qa-alpha')"),'match catalog loaded');
 const switchMatch=(id)=>evalJs("(()=>{const el=document.querySelector('#match-select');el.value="+JSON.stringify(id)+";el.dispatchEvent(new Event('change',{bubbles:true}));})()");
 await switchMatch('qa-alpha');
 await until(()=>evalJs("document.querySelector('.score-number')?.textContent?.startsWith('6/0')&&document.querySelector('.live-label')?.textContent.includes('PAUSED')"),'alpha score and paused label');
 await until(()=>connections.some(c=>c.matchId==='qa-alpha'&&c.since===0),'alpha connection independently starts at 0');
 await until(()=>evalJs("document.body.textContent.includes('Alpha room only')&&document.querySelector('.rank-list')?.textContent.includes('Alpha fan')"),'alpha chat and leaderboard');
 assert.equal(await evalJs("Array.from(document.querySelectorAll('.bucket')).every(b=>b.disabled)"),true,'paused predictions disabled');
 await evalJs("Array.from(document.querySelectorAll('#match-tabs button')).find(b=>b.textContent.trim()==='Scorecard').click()");
 await until(()=>evalJs("Array.from(document.querySelectorAll('th .table-small')).filter(x=>x.textContent==='Yet to bat').length===9"),'yet-to-bat labels');
 await evalJs("document.querySelector('.ask-tab').click()");
 await until(()=>evalJs("!!document.querySelector('.suggestion')"),'anonymous sample dialog');
 await evalJs("document.querySelector('.suggestion').click()");
 await until(()=>evalJs("document.querySelector('.answer')?.textContent.includes('6 runs')&&document.querySelector('.answer')?.textContent.includes('not AI')"),'guest answer uses alpha facts, correctly labeled');
 await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
 const cacheKey='krikbuzz-public-score-snapshots-v1';
 await until(()=>evalJs("JSON.parse(localStorage.getItem('"+cacheKey+"')||'[]').some(s=>s.matchId==='qa-alpha'&&s.seq===1)"),'alpha public scoreboard cached');
 await switchMatch('demo');
 await until(()=>evalJs("document.querySelector('.score-number')?.textContent?.startsWith('5/0')&&!document.body.textContent.includes('Alpha room only')&&!document.querySelector('.rank-list')?.textContent.includes('Alpha fan')"),'demo restored without alpha chat, score, or rank');
 assert.equal(await evalJs("JSON.parse(localStorage.getItem('"+cacheKey+"')||'[]').some(s=>s.matchId==='demo')"),true,'both scoreboards cached separately');
 // A stale or invalid cached sequence is display-only, never a resume cursor.
 alphaSnapshotUnavailable=true;
 await evalJs("(()=>{const key='"+cacheKey+"';const rows=JSON.parse(localStorage.getItem(key));rows.find(s=>s.matchId==='qa-alpha').seq=999;localStorage.setItem(key,JSON.stringify(rows));})()");
 const alphaConnections=connections.filter(c=>c.matchId==='qa-alpha').length;
 await switchMatch('qa-alpha');
 await until(()=>evalJs("document.querySelector('.sync-time')?.textContent.includes('Cached as of')&&document.querySelector('.score-sequence')?.textContent.includes('#999')&&document.body.textContent.includes('This is not a live score')"),'offline cache clearly marked as stale');
 assert.equal(connections.filter(c=>c.matchId==='qa-alpha').length,alphaConnections,'stale cache never starts websocket');
 alphaSnapshotUnavailable=false;
 await until(()=>connections.filter(c=>c.matchId==='qa-alpha').length>alphaConnections,'retry uses new alpha snapshot',7000);
 assert.equal(connections.filter(c=>c.matchId==='qa-alpha').at(-1).since,0,'new snapshot, not cached sequence, sets replay cursor');
 await until(()=>evalJs("document.querySelector('.score-sequence')?.textContent.includes('#1')&&!document.querySelector('.sync-time')?.textContent.includes('Cached as of')"),'authoritative snapshot replaces stale cache');
 assert.deepEqual(browserErrors,[]);
 metrics.sort((a,b)=>a-b);
 console.log(JSON.stringify({passed:true,compactReplay:true,legacyFallback:true,commentaryPatch:true,independentHistoryRefresh:true,mobile390px:true,mobile320px:true,tabNavigation:true,askDialog:true,multiMatchSwitch:true,pausedPrediction:true,guestSnapshotAnswer:true,scorecardStatus:true,offlineCacheAndCursor:true,browserExceptions:browserErrors.length,receiptToFrameMs:{samples:metrics.length,p50:metrics[Math.floor(metrics.length*.5)],p95:metrics[Math.ceil(metrics.length*.95)-1],max:metrics.at(-1)}},null,2));
}finally{
 if(cdp)cdp.terminate();
 if(chrome)chrome.kill('SIGKILL');
 for(const s of hub.clients)s.terminate();
 hub.close();server.close();
 await rm(profile,{recursive:true,force:true});
}

