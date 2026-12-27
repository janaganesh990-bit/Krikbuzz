/** Real app + disposable local PostgreSQL; run with Vite and API active.
 * CHROME_PATH=/path/to/chromium node tests/auth-browser.mjs */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import WebSocket from 'ws';
const base=new URL(process.env.TEST_BASE_URL||'http://127.0.0.1:5173');
assert(['127.0.0.1','localhost'].includes(base.hostname),'local QA only');
const profile=await mkdtemp(join(tmpdir(),'krikbuzz-auth-browser-'));
const chrome=spawn(process.env.CHROME_PATH||'chromium',['--headless','--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
let ws,id=0;const pending=new Map(),errors=[],checks=[];
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label,timeout=12000){const start=Date.now();while(Date.now()-start<timeout){const result=await fn();if(result)return result;await pause(100)}throw Error('Timed out: '+label)}
function call(method,params={}){const n=++id;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(n);reject(Error(method+' timeout'))},8000);pending.set(n,{resolve,reject,timer});ws.send(JSON.stringify({id:n,method,params}))})}
const ev=async expression=>{try{return (await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})).result?.value}catch(e){if(/navigated|context.*destroyed|Cannot find context/i.test(String(e)))return false;throw e}};
const check=async(fn,label)=>{await until(fn,label);checks.push(label)};
const click=async text=>{await check(()=>ev(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)}&&!b.disabled);if(!b)return false;b.click();return true})()`),'click '+text)};
const fill=async(selector,value)=>{await check(()=>ev(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)return false;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}));return true})()`),'fill '+selector)};
const email='submission-qa-'+randomUUID()+'@example.test',password='Local-QA-Only-42!';
try{
 const port=await until(async()=>{try{return Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0])||false}catch{return false}},'Chrome start',20000);
 const targets=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();ws=new WebSocket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);
 await new Promise((r,j)=>{ws.once('open',r);ws.once('error',j)});
 ws.on('message',raw=>{const m=JSON.parse(raw.toString());if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);const p=pending.get(m.id);if(p){clearTimeout(p.timer);pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}});
 await call('Runtime.enable');await call('Page.enable');
 await call('Page.navigate',{url:base.href});
 await click('Create account');
 await check(()=>ev("document.querySelector('h1')?.textContent==='Join Krikbuzz Live'"),'signup page');
 await fill('input[autocomplete=name]','Submission QA Fan');await fill('input[type=email]',email);await fill('input[type=password]',password);
 await click('Create fan account');
 await check(()=>ev("new URLSearchParams(location.search).get('view')==='match'&&JSON.parse(sessionStorage.getItem('krikbuzz_session')||'null')?.user?.role==='fan'"),'real signup created fan session');
 await check(()=>ev("document.body.textContent.includes('Live connection')"),'live WebSocket after signup');
 await check(()=>ev("fetch('/api/auth/me',{headers:{Authorization:'Bearer '+JSON.parse(sessionStorage.getItem('krikbuzz_session')).token}}).then(r=>r.ok)"),'real bearer token accepted');
 await call('Page.navigate',{url:new URL('/?view=auth&mode=login&match=demo',base).href});
 await check(()=>ev("document.querySelector('h1')?.textContent==='Welcome back'"),'login page');
 await ev("sessionStorage.removeItem('krikbuzz_session')");
 await fill('input[type=email]',email);await fill('input[type=password]','wrong-password');
 await click('Sign in');await check(()=>ev("document.querySelector('[role=alert]')?.textContent.includes('Invalid email or password')"),'wrong password clear error');
 await fill('input[type=password]',password);await click('Sign in');
 await check(()=>ev("new URLSearchParams(location.search).get('view')==='match'&&!!JSON.parse(sessionStorage.getItem('krikbuzz_session')||'null')?.token"),'existing fan login succeeds');
 await call('Page.reload');await check(()=>ev("document.body.textContent.includes('Submission QA Fan')"),'session retained on reload');
 await check(()=>ev("!!document.querySelector('.ask-tab')"),'Ask tab ready');
 await ev("document.querySelector('.ask-tab').click()");
 await click('Who is the top scorer?');
 await check(()=>ev("document.querySelector('.answer')?.textContent.includes('Stored-data answer')"),'canonical Ask answer without provider');
 await check(()=>ev("!![...document.querySelectorAll('summary')].find(s=>s.textContent.startsWith('More match questions'))"),'expanded catalogue available');
 await ev("[...document.querySelectorAll('summary')].find(s=>s.textContent.startsWith('More match questions')).click()");
 await click('How many balls are left?');
 await check(()=>ev("document.querySelector('.answer')?.textContent.includes('legal deliveries remaining')"),'expanded prompt returns a valid answer');
 await click('Who is bowling now?');
 await check(()=>ev("document.querySelector('.answer')?.textContent.includes('is bowling over')"),'player question grounded');
 await ev("document.querySelector('.close-button').click()");
 // New default fixture is exercised against the real API rather than a mock.
 if(process.env.TEST_EXPECT_FEATURED_MATCH==='true'){
   await check(()=>ev("Array.from(document.querySelectorAll('#match-select option')).some(o=>o.value==='south-derby')"),'featured match is selectable');
   await ev("(()=>{const s=document.querySelector('#match-select');s.value='south-derby';s.dispatchEvent(new Event('change',{bubbles:true}))})()");
   await check(()=>ev("new URLSearchParams(location.search).get('match')==='south-derby'&&document.body.textContent.includes('Bengaluru Strikers')&&document.body.textContent.includes('Hyderabad Titans')"),'featured match renders distinct teams');
   await check(()=>ev("document.body.textContent.includes('Live connection')"),'featured live connection');
   await ev("document.querySelector('.ask-tab').click()");
   await click('What is the current score?');
   await check(()=>ev("document.querySelector('.answer')?.textContent.includes('Bengaluru Strikers')||document.querySelector('.answer')?.textContent.includes('Hyderabad Titans')"),'featured Ask uses its own score');
   await ev("document.querySelector('.close-button').click()");
   await ev("(()=>{const s=document.querySelector('#match-select');s.value='demo';s.dispatchEvent(new Event('change',{bubbles:true}))})()");
   await check(()=>ev("new URLSearchParams(location.search).get('match')==='demo'&&document.body.textContent.includes('Chennai Falcons')"),'switch back to original match');
 }
 // Provider is intentionally disabled in this local release test.
 if(process.env.TEST_EXPECT_GROQ_DISABLED==='true'){
   await click('Chat');
   await fill('input#expanded-chat','Testing arbitrary text when the provider is unavailable');
   await click('Send');
   await check(()=>ev("document.body.textContent.includes('AI moderation is temporarily unavailable')"),'moderation outage explained');
   await click('Great shot!');
   await check(()=>ev("[...document.querySelectorAll('.chat-message')].some(m=>m.textContent.includes('Great shot!'))"),'pre-approved reaction delivered during outage');
 }
 await ev("sessionStorage.setItem('krikbuzz_session',JSON.stringify({token:'invalid-test-token',user:{id:'invalid',email:'invalid@example.test',name:'Invalid QA',role:'fan'}}))");
 await call('Page.reload');
 await check(()=>ev("!sessionStorage.getItem('krikbuzz_session')&&[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Sign in')"),'expired or invalid session is revoked');
 assert.deepEqual(errors,[],'browser exceptions');
 console.log(JSON.stringify({passed:checks.length,checks,browserExceptions:errors.length,account:email,origin:base.origin}));
}finally{ws?.close();chrome.kill();await pause(300);await rm(profile,{recursive:true,force:true}).catch(()=>{})}
