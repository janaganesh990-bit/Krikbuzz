import React, {memo,useCallback,useEffect,useRef,useState} from 'react';
import {BarChart3,ChevronLeft,ChevronRight,RefreshCw,TrendingUp} from 'lucide-react';
import {api,humanError} from './api';
import './analytics.css';

export interface OverPoint {
  over:number; runs:number; cumulativeRuns:number; legalBalls:number; cumulativeLegalBalls:number;
  wickets:number; cumulativeWickets:number; complete:boolean; seq:number;
}
export interface WicketPoint {
  seq:number; over:number; ballNumber:number; legalBalls:number; runs:number; wickets:number; batter:string; bowler:string;
}
export interface AnalyticsInnings {
  innings:number; inningsNumber:number; teamId:string; teamName:string; runs:number; wickets:number; overs:string;
  legalBalls:number; runRate:number; extras:number; complete:boolean; target:number|null; oversData:OverPoint[]; wicketsTimeline:WicketPoint[];
}
export interface AnalyticsResponse {
  matchId:string; cycle:number; currentCycle:number; asOfSeq:number; matchResult:string|null; innings:AnalyticsInnings[];
}
type Bucket='0-5'|'6-10'|'11+';
export interface InsightsResponse {
  matchId:string; asOfSeq:number; battingTeam:string; inningsNumber:number; source:'trained-cricsheet'|'simulation-baseline';
  modelVersion:string; estimateMethod?:string; winProbability:number|null; tieProbability?:number|null; bowlingWinProbability?:number|null;
  projectedScore:number|null; nextOverBuckets:{bucket:Bucket;probability:number}[]|null;
}
type Snapshot={asOfSeq:number; matchId:string};
type Remote<T>={path:string;value:T|null;loading:boolean;error:string};
type Validator<T>=(value:unknown,matchId:string)=>value is T;
const isObject=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x);
const finite=(x:unknown):x is number=>typeof x==='number'&&Number.isFinite(x)&&x>=0;
const whole=(x:unknown):x is number=>finite(x)&&Number.isSafeInteger(x);
const positive=(x:unknown):x is number=>whole(x)&&x>0;
const text=(x:unknown):x is string=>typeof x==='string';
const prob=(x:unknown):x is number=>finite(x)&&x<=1;
const optionalProb=(x:unknown)=>x===undefined||x===null||prob(x);
const nullableProb=(x:unknown)=>x===null||prob(x);
const buckets=['0-5','6-10','11+'] as const;
const overPoint=(x:unknown)=>isObject(x)&&positive(x.over)&&x.over<=20&&whole(x.runs)&&whole(x.cumulativeRuns)&&whole(x.legalBalls)&&x.legalBalls<=6&&whole(x.cumulativeLegalBalls)&&x.cumulativeLegalBalls<=120&&whole(x.wickets)&&whole(x.cumulativeWickets)&&typeof x.complete==='boolean'&&positive(x.seq);
const wicketPoint=(x:unknown)=>isObject(x)&&positive(x.seq)&&positive(x.over)&&x.over<=20&&whole(x.ballNumber)&&whole(x.legalBalls)&&x.legalBalls<=120&&whole(x.runs)&&whole(x.wickets)&&text(x.batter)&&text(x.bowler);
const inning=(x:unknown)=>isObject(x)&&positive(x.innings)&&positive(x.inningsNumber)&&x.inningsNumber<=2&&text(x.teamId)&&text(x.teamName)&&whole(x.runs)&&whole(x.wickets)&&text(x.overs)&&whole(x.legalBalls)&&x.legalBalls<=120&&finite(x.runRate)&&whole(x.extras)&&typeof x.complete==='boolean'&&(x.target===null||whole(x.target))&&Array.isArray(x.oversData)&&x.oversData.length<=20&&x.oversData.every(overPoint)&&Array.isArray(x.wicketsTimeline)&&x.wicketsTimeline.length<=10&&x.wicketsTimeline.every(wicketPoint);
export function isAnalyticsResponse(x:unknown,matchId:string):x is AnalyticsResponse {
  return isObject(x)&&x.matchId===matchId&&whole(x.asOfSeq)&&positive(x.cycle)&&positive(x.currentCycle)&&x.cycle<=x.currentCycle&&(x.matchResult===null||text(x.matchResult))&&Array.isArray(x.innings)&&x.innings.length<=2&&x.innings.every(inning)&&new Set(x.innings.map(i=>i.inningsNumber)).size===x.innings.length;
}
export function isInsightsResponse(x:unknown,matchId:string):x is InsightsResponse {
  return isObject(x)&&x.matchId===matchId&&whole(x.asOfSeq)&&text(x.battingTeam)&&positive(x.inningsNumber)&&x.inningsNumber<=2&&(x.source==='trained-cricsheet'||x.source==='simulation-baseline')&&text(x.modelVersion)&&(x.estimateMethod===undefined||text(x.estimateMethod))&&nullableProb(x.winProbability)&&optionalProb(x.bowlingWinProbability)&&optionalProb(x.tieProbability)&&(x.projectedScore===null||finite(x.projectedScore))&&(x.nextOverBuckets===null||
    (Array.isArray(x.nextOverBuckets)&&x.nextOverBuckets.length===3&&x.nextOverBuckets.every(b=>isObject(b)&&buckets.includes(b.bucket as Bucket)&&prob(b.probability))&&new Set(x.nextOverBuckets.map(b=>b.bucket)).size===3&&Math.abs(x.nextOverBuckets.reduce((s,b)=>s+b.probability,0)-1)<0.02));
}

// Automatic updates occur only while this tab is active and the playhead has advanced.
export const ANALYTICS_REFRESH_MS=15_000;
export function needsSnapshotRefresh(seenSeq:number|null,liveSeq:number,live:boolean){return live&&(seenSeq===null||liveSeq>seenSeq);}
function usePublicSnapshot<T extends Snapshot>(path:string,matchId:string,lastSeq:number,live:boolean,validate:Validator<T>) {
  const [state,setState]=useState<Remote<T>>({path,value:null,loading:true,error:''});
  const latest=useRef({lastSeq,live});
  const refreshRef=useRef(()=>{});
  useEffect(()=>{latest.current={lastSeq,live}},[lastSeq,live]);
  const refresh=useCallback(()=>refreshRef.current(),[]);
  useEffect(()=>{
    let disposed=false,value:T|null=null,controller:AbortController|null=null;
    let timeout:ReturnType<typeof setTimeout>|undefined;
    let startedAt=0;
    let wake:ReturnType<typeof setTimeout>|undefined;
    async function load(manual=false) {
      if(disposed||controller||(!manual&&!needsSnapshotRefresh(value?.asOfSeq??null,latest.current.lastSeq,latest.current.live)))return;
      // Even repeated manual clicks cannot generate a burst of analytics requests.
      const wait=1_500-(Date.now()-startedAt);
      if(wait>0){if(wake===undefined)wake=setTimeout(()=>{wake=undefined;void load(manual)},wait);return;}
      startedAt=Date.now();
      const ctrl=new AbortController(); controller=ctrl;
      setState({path,value,loading:true,error:''});
      let timedOut=false;
      timeout=setTimeout(()=>{timedOut=true;ctrl.abort()},12_000);
      try {
        const result=await api<unknown>(path,undefined,undefined,ctrl.signal);
        if(!validate(result,matchId))throw new Error('This feature did not return valid match data.');
        if(!disposed&&!ctrl.signal.aborted) {if(!value||result.asOfSeq>=value.asOfSeq)value=result;setState({path,value,loading:false,error:''});}
      } catch(error) {
        if(!disposed&&(!ctrl.signal.aborted||timedOut))setState({path,value,loading:false,error:timedOut?'Connection timed out. Please retry.':humanError(error)});
      } finally {if(timeout!==undefined)clearTimeout(timeout);controller=null;}
    }
    refreshRef.current=()=>{void load(true)};
    setState({path,value:null,loading:true,error:''});
    void load(true);
    const timer=setInterval(()=>void load(),ANALYTICS_REFRESH_MS);
    return ()=>{disposed=true;clearInterval(timer);if(timeout!==undefined)clearTimeout(timeout);if(wake!==undefined)clearTimeout(wake);controller?.abort();refreshRef.current=()=>{}};
  },[path,matchId,validate]);
  const current=state.path===path?state:{path,value:null,loading:true,error:''};
  return {...current,refresh};
}

function Freshness({data,lastSeq,live,loading,error,historical=false}:{data:Snapshot|null;lastSeq:number;live:boolean;loading:boolean;error:string;historical?:boolean}) {
  if(!data)return loading?<p className="analytics-status" role="status">Loading match data…</p>:null;
  return <div className="analytics-status" role="status">
    <span>{historical?'Match history indexed through event #':'Stored through event #'}{data.asOfSeq.toLocaleString()}</span>
    <span>{loading?'Refreshing…':error?'Last successful snapshot':historical?'Historical replay':!live?'Offline or paused snapshot':lastSeq>data.asOfSeq?'Updates periodically':'Current snapshot'}</span>
  </div>;
}
const formatRate=(n:number)=>n.toFixed(2);
const percent=(n:number)=>Math.round(n*1000)/10;
function readableProbability(n:number){if(n>0&&n<.001)return '<0.1%';if(n<1&&n>.999)return '>99.9%';return percent(n).toLocaleString(undefined,{maximumFractionDigits:1})+'%';}
function displayOvers(n:number){return Math.floor(n/6)+'.'+n%6;}
const SERIES_COLORS=['#63962f','#5470a5'];
function colorForInnings(n:number){return SERIES_COLORS[n===2?1:0];}
function allOverPoints(innings:AnalyticsInnings[]) {return innings.flatMap(i=>i.oversData);}
export function chartCeiling(values:number[],step:number) {
  return Math.max(step,Math.ceil(Math.max(0,...values)/step)*step);
}

function Legend({innings}:{innings:AnalyticsInnings[]}) {
  return <div className="analytics-legend">{innings.map(i=><span key={i.innings}><i style={{backgroundColor:colorForInnings(i.inningsNumber)}} aria-hidden="true"/>{i.teamName} · innings {i.inningsNumber}</span>)}</div>;
}
function ManhattanChart({innings}:{innings:AnalyticsInnings[]}) {
  const max=chartCeiling(allOverPoints(innings).map(o=>o.runs),5);
  const maps=innings.map(i=>new Map(i.oversData.map(o=>[o.over,o])));
  return <div className="analytics-chart" aria-hidden="true">
    <div className="analytics-bars" style={{'--bar-max':max} as React.CSSProperties}>
      <div className="analytics-bar-axis"><span>{max}</span><span>{max/2}</span><span>0</span></div>
      <div className="analytics-bar-grid">{Array.from({length:20},(_,idx)=>{
        const over=idx+1;
        return <div className="analytics-bar-slot" key={over}>
          <div className="analytics-bar-pair">{maps.map((map,j)=>{
            const v=map.get(over);
            return <span key={innings[j].innings} className={'analytics-bar'+(v&&!v.complete?' partial':'')} style={{height:v?v.runs>0?(v.runs/max*100)+'%':'2px':'0',background:colorForInnings(innings[j].inningsNumber)}} title={v?innings[j].teamName+' · Over '+over+': '+v.runs+' runs'+(!v.complete?' (partial over)':''):undefined}/>;
          })}</div><span className="analytics-bar-label">{over===1||over%5===0?over:''}</span>
        </div>;
      })}</div>
    </div>
    <div className="analytics-axis-caption">Overs (partial overs shown lighter)</div>
  </div>;
}
export function wormCoordinates(points:OverPoint[]) {
  return [{x:0,y:0},...points.map(o=>({x:o.cumulativeLegalBalls/6,y:o.cumulativeRuns}))];
}
function WormChart({innings}:{innings:AnalyticsInnings[]}) {
  const max=chartCeiling(allOverPoints(innings).map(o=>o.cumulativeRuns),25);
  const ref=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const canvas=ref.current;
    if(!canvas)return;
    const draw=()=>{
      const width=Math.floor(canvas.clientWidth),height=Math.floor(canvas.clientHeight);
      if(width<1||height<1)return;
      const dpr=Math.min(2,Math.max(1,window.devicePixelRatio||1));
      canvas.width=width*dpr;canvas.height=height*dpr;
      const ctx=canvas.getContext('2d');if(!ctx)return;
      ctx.setTransform(dpr,0,0,dpr,0,0);
      const left=34,right=10,top=12,bottom=22;
      const x=(n:number)=>left+n/20*(width-left-right);
      const y=(n:number)=>height-bottom-n/max*(height-top-bottom);
      ctx.lineWidth=1;ctx.font='11px system-ui,sans-serif';ctx.textBaseline='middle';
      for(const val of [0,max/2,max]){ctx.strokeStyle='#dbe3eb';ctx.setLineDash(val===0?[]:[3,4]);ctx.beginPath();ctx.moveTo(left,y(val));ctx.lineTo(width-right,y(val));ctx.stroke();ctx.fillStyle='#526075';ctx.textAlign='right';ctx.fillText(String(val),left-5,y(val));}
      ctx.setLineDash([]);ctx.textAlign='center';for(const o of [0,5,10,15,20]){ctx.fillStyle='#526075';ctx.fillText(String(o),x(o),height-8);}
      for(const inning of innings){
        if(!inning.oversData.length)continue;
        const points=wormCoordinates(inning.oversData);
        ctx.strokeStyle=colorForInnings(inning.inningsNumber);ctx.lineWidth=2.5;ctx.lineJoin='round';ctx.lineCap='round';
        ctx.beginPath();points.forEach((p,i)=>{if(i)ctx.lineTo(x(p.x),y(p.y));else ctx.moveTo(x(p.x),y(p.y));});ctx.stroke();
        const p=points[points.length-1];ctx.beginPath();ctx.arc(x(p.x),y(p.y),3.5,0,Math.PI*2);ctx.fillStyle=colorForInnings(inning.inningsNumber);ctx.fill();
      }
    };
    draw();
    if(typeof ResizeObserver!=='undefined'){const resize=new ResizeObserver(draw);resize.observe(canvas);return ()=>resize.disconnect();}
    window.addEventListener('resize',draw);return ()=>window.removeEventListener('resize',draw);
  },[innings,max]);
  return <div className="analytics-chart" aria-hidden="true"><canvas className="analytics-worm" ref={ref}/><div className="analytics-axis-caption">Overs (legal deliveries)</div></div>;
}
function OverTable({innings}:{innings:AnalyticsInnings[]}) {
  return <details className="analytics-table-details"><summary>View chart data as a table</summary>
    {innings.map(i=><div className="analytics-table-wrap table-wrap" key={i.innings}><table>
      <caption>{i.teamName} · innings {i.inningsNumber}</caption><thead><tr><th scope="col">Over</th><th scope="col">Runs</th><th scope="col">Total</th><th scope="col">Wickets</th><th scope="col">Through (ov)</th></tr></thead>
      <tbody>{i.oversData.map(o=><tr key={o.over}><th scope="row">{o.over}{o.complete?'':'*'}</th><td>{o.runs}</td><td>{o.cumulativeRuns}</td><td>{o.wickets}</td><td>{displayOvers(o.cumulativeLegalBalls)}</td></tr>)}</tbody>
    </table>{!i.oversData.length&&<p className="empty-state">No deliveries in this innings yet.</p>}</div>)}
    <p className="analytics-footnote">* Partial over (in progress or ended early). Over notation uses legal deliveries only; extras are included in runs.</p>
  </details>;
}
export const AnalyticsView=memo(function AnalyticsView({data}:{data:AnalyticsResponse}) {
  const hasDeliveries=allOverPoints(data.innings).length>0;
  if(!data.innings.length)return <p className="empty-state">No innings recorded for this match cycle.</p>;
  return <>
    {data.matchResult&&<p className="analytics-result">{data.matchResult}</p>}
    <div className="analytics-summary-grid">{data.innings.map(i=><article className="analytics-summary" key={i.innings}>
      <div className="analytics-summary-title"><i aria-hidden="true" style={{background:colorForInnings(i.inningsNumber)}}/>{i.teamName} <span>Innings {i.inningsNumber}</span></div>
      <div className="analytics-summary-score"><strong>{i.runs}/{i.wickets}</strong><span>{i.overs} ov</span></div>
      <dl><div><dt>Run rate</dt><dd>{formatRate(i.runRate)}</dd></div><div><dt>Extras</dt><dd>{i.extras}</dd></div>{i.target!=null&&<div><dt>Target</dt><dd>{i.target}</dd></div>}</dl>
      <p className="analytics-footnote">{i.complete?'Innings complete':i.legalBalls===0&&!i.oversData.length?'Awaiting first delivery':'In progress'}</p>
    </article>)}</div>
    {!hasDeliveries?<p className="empty-state">Charts will appear after the first delivery of this cycle.</p>:<>
      <section className="analytics-chart-section" aria-label="Runs per over">
        <div className="analytics-chart-heading"><h3>Runs per over</h3><span className="analytics-footnote">Manhattan chart</span></div>
        <Legend innings={data.innings}/><ManhattanChart innings={data.innings}/>
      </section>
      <section className="analytics-chart-section" aria-label="Cumulative runs by over">
        <div className="analytics-chart-heading"><h3>Scoring progression</h3><span className="analytics-footnote">Worm chart</span></div>
        <Legend innings={data.innings}/><WormChart innings={data.innings}/>
      </section>
      <OverTable innings={data.innings}/>
    </>}
    <section className="analytics-wickets">
      <h3>Fall of wickets</h3>
      {data.innings.every(i=>!i.wicketsTimeline.length)?<p className="empty-state">No wickets have fallen yet.</p>:data.innings.filter(i=>i.wicketsTimeline.length).map(i=><div key={i.innings}>
        <h4>{i.teamName}</h4><ol>{i.wicketsTimeline.map(w=><li key={w.seq}><strong>{w.runs}/{w.wickets}</strong><span>{w.batter}<small>{displayOvers(w.legalBalls)} ov · Event #{w.seq.toLocaleString()}</small></span><span className="analytics-wicket-bowler">{w.bowler}</span></li>)}</ol>
      </div>)}
    </section>
  </>;
});

function ProbabilityBar({label,value,color}:{label:string;value:number;color:string}) {
  return <div className="analytics-probability"><div><span>{label}</span><strong>{readableProbability(value)}</strong></div><div className="analytics-probability-track" aria-hidden="true"><span style={{width:(value*100)+'%',background:color}}/></div></div>;
}
export const InsightsView=memo(function InsightsView({data}:{data:InsightsResponse}) {
  const trained=data.source==='trained-cricsheet';
  const next=data.nextOverBuckets;
  return <>
    <div className="analytics-model-label"><span>{data.estimateMethod==='observed-result'?(data.projectedScore!==null&&data.winProbability===null?'Observed innings total':'Observed match result'):trained?'Historical T20I model':'Simulation baseline · not historically trained'}</span><small>{data.modelVersion}</small></div>
    {data.winProbability!==null?<div className="analytics-win">
      <div className="analytics-win-number"><strong>{readableProbability(data.winProbability)}</strong><span>{data.battingTeam} {data.estimateMethod==='observed-result'?'recorded result':'win probability'}</span></div>
      {data.bowlingWinProbability!=null&&<ProbabilityBar label="Bowling side win" value={data.bowlingWinProbability} color="#8ca5d5"/>}
      {data.tieProbability!=null&&<ProbabilityBar label="Tie" value={data.tieProbability} color="#e9b246"/>}
    </div>:data.projectedScore!==null?<div className="analytics-win">
      <div className="analytics-win-number"><strong>{Math.round(data.projectedScore).toLocaleString()}</strong><span>{data.battingTeam} {data.estimateMethod==='observed-result'?'recorded innings total':'projected innings score'}</span></div>
    </div>:<p className="analytics-model-note">A score projection or chase probability is not yet available for this match state.</p>}
    <div className="analytics-next-over"><h3>Next over estimate</h3>
      {next?buckets.map((bucket,j)=>{const item=next.find(b=>b.bucket===bucket)!;return <ProbabilityBar key={bucket} label={bucket+' runs'} value={item.probability} color={['#8ca5d5','#b8f34a','#f5b544'][j]}/>})
        :<p className="analytics-model-note">Available before an eligible full over starts.</p>}
    </div>
    <p className="analytics-model-note">{data.estimateMethod==='observed-result'?(data.projectedScore!==null&&data.winProbability===null?'Completed innings score, not a forecast.':'Completed match result, not a forecast.'):trained?'Trained on real historical T20 internationals, applied to fictional teams. Accuracy on this simulated match has not been established.':'Estimated from the simulation baseline; no historical model accuracy claimed.'} Estimates are not guarantees or betting advice.</p>
    <p className="analytics-model-links">{trained&&<a href="https://cricsheet.org/licensing/">Model trained on Cricsheet (ODC-BY)</a>}<a href="/api/models/cricket">Model card &amp; evaluation</a></p>
  </>;
});

export function AnalyticsPanel({matchId,lastSeq,live}:{matchId:string;lastSeq:number;live:boolean}) {
  return <MatchAnalytics key={matchId} matchId={matchId} lastSeq={lastSeq} live={live}/>;
}
function MatchAnalytics({matchId,lastSeq,live}:{matchId:string;lastSeq:number;live:boolean}) {
  const base='/api/matches/'+encodeURIComponent(matchId);
  const [selectedCycle,setSelectedCycle]=useState<number|null>(null);
  const [knownCycle,setKnownCycle]=useState<number|null>(null);
  const analytics=usePublicSnapshot(base+'/analytics'+(selectedCycle!==null?'?cycle='+selectedCycle:''),matchId,lastSeq,live&&selectedCycle===null,isAnalyticsResponse);
  const insights=usePublicSnapshot(base+'/insights',matchId,lastSeq,live,isInsightsResponse);
  useEffect(()=>{if(analytics.value)setKnownCycle(analytics.value.currentCycle)},[analytics.value]);
  const currentCycle=analytics.value?.currentCycle??knownCycle;
  const visibleCycle=selectedCycle??analytics.value?.cycle??knownCycle;

  return <div className="analytics-stack">
    <section className="panel analytics-panel" aria-label="Cricket match analytics">
      <div className="panel-heading"><div><h2><BarChart3 className="heading-icon" size={18} aria-hidden="true"/> Match analytics</h2><p className="muted">Stored score history · simulated T20</p></div>
        <button type="button" className="button button-light small analytics-refresh" disabled={analytics.loading} onClick={analytics.refresh} aria-label="Refresh match analytics"><RefreshCw size={15} aria-hidden="true"/><span>Refresh</span></button>
      </div>
      {visibleCycle!==null&&<div className="analytics-cycle">
        <div><span className="analytics-cycle-label">Match cycle {visibleCycle}</span><small>{selectedCycle===null?'Latest cycle':currentCycle!==null?'Of '+currentCycle+' recorded cycles':'Historical cycle'}</small></div>
        <div className="analytics-cycle-controls">
          <button className="button button-light small" type="button" disabled={analytics.loading||visibleCycle<=1} aria-label="Previous match cycle" onClick={()=>setSelectedCycle(visibleCycle-1)}><ChevronLeft size={17} aria-hidden="true"/></button>
          <button className="button button-light small" type="button" disabled={analytics.loading||selectedCycle===null||currentCycle===null||visibleCycle>=currentCycle} aria-label="Next match cycle" onClick={()=>setSelectedCycle(currentCycle!==null&&visibleCycle+1>=currentCycle?null:visibleCycle+1)}><ChevronRight size={17} aria-hidden="true"/></button>
          {selectedCycle!==null&&<button className="button button-light small" type="button" onClick={()=>setSelectedCycle(null)}>Latest</button>}
        </div>
      </div>}
      <Freshness data={analytics.value} lastSeq={lastSeq} live={live} loading={analytics.loading} error={analytics.error} historical={selectedCycle!==null}/>
      {analytics.error&&<div className="notice error" role="alert">{analytics.error} <button type="button" className="text-button" onClick={analytics.refresh}>Retry</button></div>}
      {analytics.value&&<AnalyticsView data={analytics.value}/>}
    </section>
    <section className="panel analytics-model" aria-label="Live model insights">
      <div className="panel-heading"><div><h2><TrendingUp size={18} aria-hidden="true"/> Model insights</h2><p>Current match estimates{selectedCycle!==null?' · independent of historical cycle selected':''}</p></div>
        <button className="button button-light small analytics-refresh" type="button" onClick={insights.refresh} disabled={insights.loading} aria-label="Refresh model insights"><RefreshCw size={15} aria-hidden="true"/><span>Refresh</span></button>
      </div>
      <Freshness data={insights.value} lastSeq={lastSeq} live={live} loading={insights.loading} error={insights.error}/>
      {insights.error&&<div className="analytics-model-error" role="alert">{insights.error} <button type="button" onClick={insights.refresh}>Retry</button></div>}
      {insights.value&&<InsightsView data={insights.value}/>}
    </section>
  </div>;
}
