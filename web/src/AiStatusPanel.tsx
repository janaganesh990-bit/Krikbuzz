import React,{useEffect,useRef,useState} from 'react';
import {api,humanError} from './api';

type Availability={allowed:boolean;retryAfterMs:number;reason?:string};
type Status={configured:boolean;asOf:string;budget:{limits:{perMinute:number;perDay:number;commentaryPerMinute:number;commentaryPerDay:number};usage:{lastMinute:number;lastDay:number;commentaryLastMinute:number;commentaryLastDay:number};blockedUntil:string|null;available:{commentary:Availability;interactive:Availability}};queue:{status:string;total:number;recent:number}[]};
const count=(n:number)=>Number.isFinite(n)?n.toLocaleString():'—';
function waitLabel(a:Availability){
  if(a.allowed)return 'Available';
  const seconds=Math.ceil(Math.max(0,a.retryAfterMs)/1000);
  return seconds>=60?`Waiting · ${Math.ceil(seconds/60)} min`:`Waiting · ${seconds} sec`;
}
/** No automatic polling, no provider calls. Server still enforces admin access. */
export function AiStatusPanel({token}:{token:string}){
  const [status,setStatus]=useState<Status|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>pending.current?.abort(),[token]);
  async function refresh(){
    pending.current?.abort();const ctrl=new AbortController();pending.current=ctrl;
    setBusy(true);setError('');
    try{const value=await api<Status>('/api/admin/ai/status',token,undefined,ctrl.signal);if(!ctrl.signal.aborted)setStatus(value)}
    catch(e){if(!ctrl.signal.aborted)setError(humanError(e))}
    finally{if(!ctrl.signal.aborted)setBusy(false)}
  }
  const budget=status?.budget;
  return <section className="panel ai-status-panel" aria-label="AI service diagnostics">
    <div className="panel-heading"><div><h2>AI service</h2><p className="muted">Admin diagnostics</p></div><button type="button" className="button button-light small" disabled={busy} onClick={refresh}>{busy?'Checking…':status?'Refresh':'Check status'}</button></div>
    {error&&<p className="error-text" role="alert">{error}</p>}
    {status&&budget&&<div aria-live="polite">
      <p className="muted">{status.configured?'Provider configured':'Provider not configured'} · {new Date(status.asOf).toLocaleString()}</p>
      {budget.blockedUntil&&Date.parse(budget.blockedUntil)>Date.parse(status.asOf)&&<p className="ai-status-wait">Provider cooldown until {new Date(budget.blockedUntil).toLocaleString()}</p>}
      <dl className="ai-status-dl">
        <div><dt>Requests · 24h</dt><dd>{count(budget.usage.lastDay)} / {count(budget.limits.perDay)}</dd></div>
        <div><dt>Commentary · 24h</dt><dd>{count(budget.usage.commentaryLastDay)} / {count(budget.limits.commentaryPerDay)}</dd></div>
        <div><dt>Commentary</dt><dd>{status.configured?waitLabel(budget.available.commentary):'Not configured'}</dd></div>
        <div><dt>Chat and Q&amp;A</dt><dd>{status.configured?waitLabel(budget.available.interactive):'Not configured'}</dd></div>
        {status.queue.map(row=><div key={row.status}><dt>Jobs · {row.status}</dt><dd>{count(row.total)}</dd></div>)}
      </dl><p className="muted">App-side request budget, not the provider's exact account quota. This check does not call Groq.</p>
    </div>}
  </section>
}
