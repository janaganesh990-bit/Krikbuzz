import {createClient} from 'redis';
import type {Pool,PoolClient} from 'pg';
import {performance} from 'node:perf_hooks';
import {recordCount,recordTiming} from './performance';

const CHANNEL='krikbuzz:events:v1';
type Hub={broadcast(matchId:string,event:any,eventId?:string):void;setTransportHealthy(healthy:boolean):void};

/** Redis is a fast notification transport; the DB outbox is the durable queue. */
export async function createEventBus(pool:Pool,hub:Hub){
  if(process.env.EVENT_BUS!=='redis')return null;
  const url=process.env.REDIS_URL;
  if(!url)throw new Error('REDIS_URL is required when EVENT_BUS=redis');
  const publisher=createClient({url,disableOfflineQueue:true,socket:{connectTimeout:5000}});
  const subscriber=publisher.duplicate();
  let subscribed=false,stopping=false,working=false,lastCleanup=0;
  let timer:ReturnType<typeof setInterval>|undefined;
  const failed=()=>{hub.setTransportHealthy(false);recordCount('redis_disconnect');};
  publisher.on('error',()=>recordCount('redis_publish_error'));
  subscriber.on('error',failed);subscriber.on('reconnecting',failed);subscriber.on('end',failed);
  subscriber.on('ready',()=>{if(subscribed&&!stopping)hub.setTransportHealthy(true);});
  hub.setTransportHealthy(false);
  try{
    await Promise.all([publisher.connect(),subscriber.connect()]);
    await subscriber.subscribe(CHANNEL,message=>{
      try{
        const data=JSON.parse(message);
        if(typeof data.matchId!=='string'||typeof data.id!=='string'||typeof data.event?.type!=='string')return;
        hub.broadcast(data.matchId,data.event,data.id);
      }catch{recordCount('redis_invalid_event');}
    });
    subscribed=true;hub.setTransportHealthy(true);
  }catch(e){publisher.destroy();subscriber.destroy();throw e;}
  async function pump(){
    if(stopping||working||!publisher.isReady)return;
    working=true;let c:PoolClient|undefined;
    const start=performance.now();
    try{
      c=await pool.connect();
      await c.query('BEGIN');
      // One ordered relay at a time across replicas. Scoring never waits on this lock.
      const held=(await c.query('SELECT pg_try_advisory_xact_lock(817240019) AS held')).rows[0].held;
      if(held){
        const pending=await c.query('SELECT id,match_id,event FROM event_outbox WHERE published_at IS NULL ORDER BY id LIMIT 64 FOR UPDATE');
        for(const row of pending.rows){
          const recipients=await publisher.publish(CHANNEL,JSON.stringify({id:String(row.id),matchId:row.match_id,event:row.event}));
          if(recipients===0)break; // keep durable record pending until a gateway is present
          await c.query('UPDATE event_outbox SET published_at=clock_timestamp() WHERE id=$1',[row.id]);
          recordCount('outbox_published');
        }
      }
      await c.query('COMMIT');
      // Keep durable ball history forever; only prune delivered relay bookkeeping.
      if(held&&Date.now()-lastCleanup>60_000){
        lastCleanup=Date.now();
        await c.query(`DELETE FROM event_outbox WHERE id IN (
          SELECT id FROM event_outbox WHERE published_at < clock_timestamp()-interval '24 hours'
          ORDER BY published_at LIMIT 1000)`);
      }
    }catch{recordCount('outbox_relay_error');if(c)await c.query('ROLLBACK').catch(()=>undefined);}
    finally{c?.release();working=false;recordTiming('outbox_pump_ms',performance.now()-start);}
  }
  // Fast wake after commit, plus poll to recover crash-before-wake.
  timer=setInterval(()=>void pump(),100);timer.unref();
  void pump();
  return {wake:()=>void pump(),async stop(){stopping=true;clearInterval(timer);hub.setTransportHealthy(false);
    // Closing publisher also unblocks an in-flight publish.
    if(publisher.isOpen)publisher.destroy();
    if(subscriber.isOpen)subscriber.destroy();
    const until=Date.now()+5000;while(working&&Date.now()<until)await new Promise(r=>setTimeout(r,25));
  }};
}
