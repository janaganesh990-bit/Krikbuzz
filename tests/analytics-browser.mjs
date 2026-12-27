/**
 * Browser smoke test for the Phase 3 Analytics tab, against isolated fixtures.
 * Run after npm run build:
 * CHROME_PATH=/usr/bin/chromium node --import tsx tests/analytics-browser.mjs
 */
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import express from 'express';
import WebSocket,{WebSocketServer} from 'ws';
import {initialState,applyBall} from '../server/src/scoring.ts';

const seed=initialState();
const outcome={runs:4,batRuns:4,extras:0,extraType:null,wicket:false,legal:true};
const state=applyBall(seed,outcome).state;
const matches=[{id:'demo',seq:400,status:'live',simulationActive:true,state},{id:'qa-alpha',seq:1,status:'live',simulationActive:false,state}];
const app=express(),requests=[];
let rejectAnalytics=false;
const snapshot=(id,cycle=2)=>({matchId:id,cycle,currentCycle:id==='demo'?2:1,asOfSeq:id==='demo'?400:1,matchResult:cycle===1&&id==='demo'?'Falcons won':null,innings:[{
  innings:cycle*2-1,inningsNumber:1,teamId:'a',teamName:id==='demo'?'Falcons':'Alpha test team',runs:16,wickets:1,overs:'1.2',legalBalls:8,runRate:12,extras:0,complete:false,target:null,
  oversData:[{over:1,runs:12,cumulativeRuns:12,legalBalls:6,cumulativeLegalBalls:6,wickets:0,cumulativeWickets:0,complete:true,seq:15},{over:2,runs:4,cumulativeRuns:16,legalBalls:2,cumulativeLegalBalls:8,wickets:1,cumulativeWickets:1,complete:false,seq:17}],
  wicketsTimeline:[{seq:17,over:2,ballNumber:2,legalBalls:8,runs:16,wickets:1,batter:'Wicket fixture',bowler:'Bowler fixture'}]
}]});
app.get('/api/matches',(_,res)=>res.json({matches}));
app.get('/api/matches/:id',(req,res)=>res.json({match:matches.find(m=>m.id===req.params.id)}));
app.get('/api/matches/:id/balls',(_,res)=>res.json({balls:[]}));
app.get('/api/matches/:id/leaderboard',(_,res)=>res.json({leaderboard:[]}));
app.get('/api/matches/:id/chat',(_,res)=>res.json({messages:[]}));
app.get('/api/matches/:id/analytics',(req,res)=>{
  requests.push({feature:'analytics',id:req.params.id,cycle:req.query.cycle??null});
  if(rejectAnalytics)return res.status(503).json({error:'Test analytics overload'});
  res.json(snapshot(req.params.id,req.query.cycle?Number(req.query.cycle):req.params.id==='demo'?2:1));
});
app.get('/api/matches/:id/insights',(req,res)=>{
  requests.push({feature:'insights',id:req.params.id});
  res.json({matchId:req.params.id,asOfSeq:req.params.id==='demo'?400:1,battingTeam:req.params.id==='demo'?'Falcons':'Alpha test team',inningsNumber:2,source:'trained-cricsheet',modelVersion:'fixture-model',winProbability:.7,bowlingWinProbability:.28,tieProbability:.02,projectedScore:null,nextOverBuckets:[{bucket:'0-5',probability:.2},{bucket:'6-10',probability:.5},{bucket:'11+',probability:.3}]});
});
app.use(express.static(resolve('web/dist')));
const server=createServer(app),hub=new WebSocketServer({server,path:'/ws'});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,description,timeout=8000){
 const start=Date.now();
 while(Date.now()-start<timeout){const result=await fn();if(result)return result;await pause(50);}
 throw Error('Timed out: '+description);
}
const profile=await mkdtemp(join(tmpdir(),'krikbuzz-analytics-browser-'));
let chrome,cdp;
const replies=new Map(),errors=[];
try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const port=server.address().port;
 chrome=spawn(process.env.CHROME_PATH||'chromium',['--headless','--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
 let chromeError;
 chrome.on('error',e=>{chromeError=e});
 const debugPort=await until(async()=>{
   if(chromeError)throw chromeError;
   if(chrome.exitCode!==null)throw Error('Browser exited: '+chrome.exitCode);
   try{return Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0])||null}catch{return null}
 },'Chromium debug port',15000);
 const tabs=await (await fetch('http://127.0.0.1:'+debugPort+'/json/list')).json();
 cdp=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);
 await new Promise((r,j)=>{cdp.once('open',r);cdp.once('error',j)});
 let counter=0;
 function call(method,params={}){const id=++counter;return new Promise((resolve,reject)=>{
  const timeout=setTimeout(()=>{replies.delete(id);reject(Error(method+' timed out'))},5000);
  replies.set(id,{resolve,reject,timeout});cdp.send(JSON.stringify({id,method,params}));
 })}
 cdp.on('message',m=>{
  const response=JSON.parse(m.toString());if(response.method==='Runtime.exceptionThrown')errors.push(response.params.exceptionDetails.text);
  const pending=replies.get(response.id);if(pending){clearTimeout(pending.timeout);replies.delete(response.id);response.error?pending.reject(Error(response.error.message)):pending.resolve(response.result)}
 });
 const evalJs=async expression=>(await call('Runtime.evaluate',{expression,returnByValue:true})).result.value;
 const selectTab=label=>evalJs("Array.from(document.querySelectorAll('#match-tabs button')).find(b=>b.textContent.trim()==="+JSON.stringify(label)+").click()");
 await call('Runtime.enable');await call('Page.navigate',{url:'http://127.0.0.1:'+port+'/?view=match&match=demo'});
 await until(()=>evalJs("document.querySelector('.score-number')?.textContent.includes('4/0')"),'initial scoreboard');
 assert.equal(requests.length,0,'analytics endpoints not used by default');
 await selectTab('Analytics');
 await until(()=>evalJs("document.querySelector('.analytics-summary-score')?.textContent.includes('16/1')&&document.querySelector('.analytics-win-number')?.textContent.includes('70%')"),'both analytics responses rendered');
 const initialAnalyticsRequests=requests.filter(r=>r.feature==='analytics').length;
 const initialInsightRequests=requests.filter(r=>r.feature==='insights').length;
 assert(initialAnalyticsRequests>=1&&initialAnalyticsRequests<=2,'bounded initial analytics request count');
 assert(initialInsightRequests>=1&&initialInsightRequests<=2,'bounded initial insight request count');
 assert.equal(await evalJs("document.querySelector('.analytics-legend')?.textContent.includes('Falcons')&&document.querySelector('.analytics-table-details summary')?.textContent.includes('View chart data')"),true);
 assert.equal(await evalJs("(()=>{const c=document.querySelector('canvas.analytics-worm');return c.width>0&&c.getContext('2d').getImageData(0,0,c.width,c.height).data.some((v,i)=>i%4===3&&v>0)})()"),true,'canvas actually painted');
 assert.equal(await evalJs("document.querySelector('.analytics-model-links')?.textContent.includes('Cricsheet')"),true,'attribution');
 await evalJs("document.querySelector('[aria-label=\"Previous match cycle\"]').click()");
 await until(()=>evalJs("document.querySelector('.analytics-result')?.textContent==='Falcons won'"),'historical cycle loaded');
 assert.equal(requests.filter(r=>r.feature==='insights').length,initialInsightRequests,'history navigation does not reload current forecasts');
 await evalJs("Array.from(document.querySelectorAll('.analytics-cycle button')).find(b=>b.textContent==='Latest').click()");
 await until(()=>evalJs("document.querySelector('.analytics-cycle-label')?.textContent==='Match cycle 2'&&!document.querySelector('.analytics-result')&&!!document.querySelector('.analytics-summary-score')"),'returned to current match cycle');
 // A failure in one service must not hide the other.
 rejectAnalytics=true;
 await evalJs("document.querySelector('[aria-label=\"Refresh match analytics\"]').click()");
 await until(()=>evalJs("document.querySelector('.analytics-panel [role=alert]')?.textContent.includes('temporarily unavailable')"),'analytics endpoint failure');
 assert.equal(await evalJs("!!document.querySelector('.analytics-summary-score')&&document.querySelector('.analytics-win-number')?.textContent.includes('70%')"),true,'last good snapshot and separate model stay visible');
 rejectAnalytics=false;
 await evalJs("document.querySelector('[aria-label=\"Refresh match analytics\"]').click()");
 await until(()=>evalJs("!document.querySelector('.analytics-panel [role=alert]')&&!document.querySelector('[aria-label=\"Refresh match analytics\"]').disabled"),'manual recovery');
 for(const width of [390,320]){
  await call('Emulation.setDeviceMetricsOverride',{width,height:820,deviceScaleFactor:1,mobile:true});
  await pause(150);
  assert.equal(await evalJs("document.documentElement.scrollWidth<=window.innerWidth"),true,width+'px no page overflow');
  const info=await evalJs("(()=>{let e=document.querySelector('canvas.analytics-worm');let b=e.getBoundingClientRect();return {left:b.left,right:b.right}})()");
  assert(info.left>=0&&info.right<=width,width+'px chart retained in viewport');
 }
 await selectTab('Live');
 assert.equal(await evalJs("!!document.querySelector('.analytics-stack')"),false,'analytics unmounted');
 await until(()=>evalJs("Array.from(document.querySelectorAll('#match-select option')).some(o=>o.value==='qa-alpha')"),'second match listed');
 await evalJs("(()=>{const e=document.querySelector('#match-select');e.value='qa-alpha';e.dispatchEvent(new Event('change',{bubbles:true}));})()");
 await selectTab('Analytics');
 await until(()=>evalJs("document.querySelector('.analytics-summary-title')?.textContent.includes('Alpha test team')"),'new match analytics isolated');
 assert.equal(await evalJs("!document.querySelector('.analytics-panel')?.textContent.includes('Falcons')"),true,'old match snapshot not displayed');
 assert.deepEqual(errors,[]);
 console.log(JSON.stringify({passed:true,lazyTabFetch:true,chartRendered:true,historicalNavigation:true,independentApiFailures:true,manualRecovery:true,mobile390:true,mobile320:true,matchIsolation:true,browserExceptions:errors.length,requestCount:requests.length},null,2));
}finally{
 if(cdp)cdp.terminate();if(chrome)chrome.kill('SIGKILL');for(const socket of hub.clients)socket.terminate();hub.close();server.close();await rm(profile,{recursive:true,force:true});
}
