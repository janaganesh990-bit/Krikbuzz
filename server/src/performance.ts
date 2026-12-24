import {monitorEventLoopDelay, performance} from 'node:perf_hooks';

const WINDOW=512;
type Series={samples:number[],next:number,count:number,sum:number,max:number};
const series=new Map<string,Series>();
const counters=new Map<string,number>();
const started=performance.now();
const eventLoop=monitorEventLoopDelay({resolution:20});
eventLoop.enable();

/** Names are static application-defined labels; never use user or request data. */
export function recordTiming(name:string,ms:number){
  if(!Number.isFinite(ms)||ms<0)return;
  let s=series.get(name);
  if(!s){if(series.size>=64)return;s={samples:[],next:0,count:0,sum:0,max:0};series.set(name,s);}
  s.samples[s.next]=ms;s.next=(s.next+1)%WINDOW;s.count++;s.sum+=ms;s.max=Math.max(s.max,ms);
}
export function recordCount(name:string,n=1){
  if(!Number.isFinite(n)||(!counters.has(name)&&counters.size>=64))return;
  counters.set(name,(counters.get(name)??0)+n);
}
export function perfSnapshot(){
  const round=(v:number)=>Math.round(v*100)/100;
  const timings=Object.fromEntries([...series].map(([name,s])=>{
    const a=[...s.samples].sort((x,y)=>x-y);
    const q=(p:number)=>round(a[Math.max(0,Math.ceil(a.length*p)-1)]??0);
    return [name,{count:s.count,window:a.length,p50:q(.5),p95:q(.95),p99:q(.99),windowMax:q(1),max:round(s.max),mean:round(s.sum/s.count)}];
  }));
  const r=process.memoryUsage();
  return {uptimeMs:Math.round(performance.now()-started),timings,counters:Object.fromEntries(counters),
    eventLoop:{p95Ms:round(eventLoop.percentile(95)/1e6),p99Ms:round(eventLoop.percentile(99)/1e6),maxMs:round(eventLoop.max/1e6)},
    memory:{rssBytes:r.rss,heapUsedBytes:r.heapUsed}};
}
export function stopPerf(){eventLoop.disable();}
