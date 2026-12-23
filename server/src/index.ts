import 'dotenv/config';
import express from 'express';
import {createServer} from 'node:http';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {createPool,migrateCore} from './db';
import {requireAuth} from './auth';
import {createCore} from './core';
import {createEngagement,migrateEngagement} from './engagement';

async function main(){
  if(process.env.NODE_ENV==='production' && (process.env.JWT_SECRET?.length??0)<32) throw new Error('JWT_SECRET must be at least 32 characters in production');
  const app=express(); const server=createServer(app); const pool=createPool();
  app.disable('x-powered-by');
  app.use((_req,res,next)=>{res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');res.setHeader('X-Frame-Options','DENY');next();});
  app.use(express.json({limit:'16kb'}));
  await migrateCore(pool); await migrateEngagement(pool);
  app.get('/api/health',async(_req,res)=>{try{await pool.query('SELECT 1');res.json({status:'ok'});}catch{res.status(503).json({status:'unavailable'});}});
  // Both modules share one transaction and fan-out hub; initialized below.
  let core: Awaited<ReturnType<typeof createCore>>;
  const engagement=await createEngagement({pool,app,requireAuth:requireAuth(pool),broadcast:(matchId:string,event:unknown)=>core.hub.broadcast(matchId,event)});
  core=await createCore(app,server,pool,{onBall:engagement.onBall});
  app.use('/api',(_req,res)=>res.status(404).json({error:'Endpoint not found'}));
  const assets=resolve(process.cwd(),'web/dist');
  if(existsSync(resolve(assets,'index.html'))){app.use(express.static(assets));app.get(/.*/,(_req,res)=>res.sendFile(resolve(assets,'index.html')));}
  app.use((err:unknown,_req:express.Request,res:express.Response,_next:express.NextFunction)=>{const status=(err as {status?:number})?.status===400?400:500; if(status===500)console.error('API request failed',err instanceof Error?err.message:'Unknown error');res.status(status).json({error:status===400?'Invalid request body':'Internal server error'});});
  const port=Number(process.env.PORT??3000);
  server.listen(port,'0.0.0.0',()=>{console.log(`Krikbuzz Live ready on port ${port}`); core.start();engagement.startWorker();});
  let stopping=false;async function stop(){if(stopping)return;stopping=true;engagement.stopWorker();await core.stop();server.close();await pool.end();}
  process.on('SIGTERM',()=>void stop());process.on('SIGINT',()=>void stop());
}
main().catch(error=>{console.error('Startup failed:',error instanceof Error?error.message:'unknown');process.exitCode=1;});
