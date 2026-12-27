import 'dotenv/config';
import express from 'express';
import {createServer} from 'node:http';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {createPool,migrateCore} from './db';
import {requireAuth} from './auth';
import {createCore} from './core';
import {FEATURED_MATCH_ID} from './scoring';
import {createEngagement,migrateEngagement} from './engagement';
import {createEventBus} from './event-bus';
import {perfSnapshot,stopPerf} from './performance';
import {registerAiStatus} from './ai-status';
import {registerEvidence} from './evidence';
import {registerInsights} from './insights';
import {registerAnalytics} from './analytics';

async function main(){
  if(process.env.NODE_ENV==='production' && (process.env.JWT_SECRET?.length??0)<32) throw new Error('JWT_SECRET must be at least 32 characters in production');
  const app=express(); const server=createServer(app); const pool=createPool();
  app.disable('x-powered-by');
  app.use((_req,res,next)=>{res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');res.setHeader('X-Frame-Options','DENY');next();});
  app.use(express.json({limit:'16kb'}));
  await migrateCore(pool); await migrateEngagement(pool);
  registerAiStatus(app,pool);
  registerEvidence(app,pool);
  registerInsights(app,pool);
  registerAnalytics(app,pool);
  // Public clock endpoint is intentionally minimal, for synchronizing external benchmark clocks.
  app.get('/api/performance/time',(_req,res)=>res.setHeader('Cache-Control','no-store').json({serverTime:Date.now()}));
  if(process.env.PERFORMANCE_METRICS==='true')app.get('/api/performance',(_req,res)=>res.setHeader('Cache-Control','no-store').json(perfSnapshot()));
  app.get('/api/health',async(_req,res)=>{try{await pool.query('SELECT 1');res.json({status:'ok'});}catch{res.status(503).json({status:'unavailable'});}});
  // Both modules share one transaction and fan-out hub; initialized below.
  let core: Awaited<ReturnType<typeof createCore>>;
  let bus:Awaited<ReturnType<typeof createEventBus>>=null;
  const distributed=process.env.EVENT_BUS==='redis';
  const publishCommitted=distributed?()=>bus?.wake():undefined;
  const engagement=await createEngagement({pool,app,requireAuth:requireAuth(pool),broadcast:(matchId:string,event:unknown)=>core.hub.broadcast(matchId,event),publishCommitted,hasAudience:()=>Boolean(core?.hub.connectionCount())});
  core=await createCore(app,server,pool,{onBall:engagement.onBall,afterBall:engagement.afterBall,publishCommitted},process.env.SIMULATION_MATCH_IDS??FEATURED_MATCH_ID);
  bus=await createEventBus(pool,core.hub);
  app.use('/api',(_req,res)=>res.status(404).json({error:'Endpoint not found'}));
  const assets=resolve(process.cwd(),'web/dist');
  if(existsSync(resolve(assets,'index.html'))){app.use(express.static(assets));app.get(/.*/,(_req,res)=>res.sendFile(resolve(assets,'index.html')));}
  app.use((err:unknown,_req:express.Request,res:express.Response,_next:express.NextFunction)=>{const status=(err as {status?:number})?.status===400?400:500; if(status===500)console.error('API request failed',err instanceof Error?err.message:'Unknown error');res.status(status).json({error:status===400?'Invalid request body':'Internal server error'});});
  const port=Number(process.env.PORT??3000);
  server.listen(port,'0.0.0.0',()=>{console.log(`Krikbuzz Live ready on port ${port}`); core.start();engagement.startWorker();});
  const perfLog=setInterval(()=>console.log('Performance',JSON.stringify(perfSnapshot())),60000);perfLog.unref();
  let stopping=false;async function stop(){if(stopping)return;stopping=true;clearInterval(perfLog);await engagement.stopWorker();await bus?.stop();await core.stop();server.close();await pool.end();stopPerf();}
  process.on('SIGTERM',()=>void stop());process.on('SIGINT',()=>void stop());
}
main().catch(error=>{console.error('Startup failed:',error instanceof Error?error.message:'unknown');process.exitCode=1;});

