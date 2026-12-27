import React, {memo, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Activity, ListOrdered, Target, MessageCircle, Sparkles, ArrowRight, Trophy, Radio, ChevronRight, ChartNoAxesCombined, ArrowLeft, Eye, EyeOff} from 'lucide-react';
import {api,ApiError,humanError} from './api';
import {CHAT_PRESETS} from '../../shared/chat-presets';
import {availableQuestions} from '../../shared/ask-questions';
import {AiStatusPanel} from './AiStatusPanel';
import {useLive, type EngagementEvent} from './useLive';
import type {Session, Ball, InningsState, Bucket, Prediction, Leader, Chat, Answer, OpenOver, Match} from './types';
import { battingStatus, snapshotQuestion, SNAPSHOT_QUESTIONS } from './matchPresentation';
import {LandingBrand, LandingPage, type CatalogMatch} from './LandingPage';
import {DEFAULT_MATCH,parseRoute,routeHref,type AppRoute,type AuthMode} from './appRoute';
import './styles.css';

// Analytics is loaded only when selected; default live score payload stays small.
const AnalyticsPanel=React.lazy(()=>import('./AnalyticsPanel').then(m=>({default:m.AnalyticsPanel})));
function matchPath(matchId:string) {return '/api/matches/'+encodeURIComponent(matchId)}
const BUCKETS:Bucket[]=['0-5','6-10','11+'];
type Tab='live'|'scorecard'|'analytics'|'predict'|'chat';
const INITIAL_TAB:Tab='live';
function validSession(s:unknown):s is Session {
  const v=s as Partial<Session>|null;
  return !!v&&typeof v.token==='string'&&v.token.length>0&&typeof v.user?.id==='string'&&typeof v.user.email==='string'&&typeof v.user.name==='string'&&['fan','admin'].includes(v.user.role);
}
function readSession():Session|null {try{const v=JSON.parse(sessionStorage.getItem('krikbuzz_session')||'null');if(validSession(v))return v;sessionStorage.removeItem('krikbuzz_session');return null}catch{return null}}
function formatNumber(n:number|undefined,decimals=2) {return Number.isFinite(Number(n))?Number(n).toFixed(decimals):'—'}
function ballMark(b:Ball) {
  if(b.wicket)return 'W';
  if(!b.legal) return (b.extraType || '').toLowerCase().includes('wide')?'WD'+(b.runs>1?'+'+(b.runs-1):''):'NB'+(b.runs>1?'+'+(b.runs-1):'');
  return String(b.runs);
}
function colorMark(b:Ball) {return b.wicket?'wicket':b.runs===4||b.runs===6?'boundary':!b.legal?'extra':''}
function short(s?:string) {return s||'—'}
function ballDescription(b:Ball) {return b.commentary || (b.wicket?b.batter+' is out.':!b.legal?'Extra delivery — '+b.runs+' run'+(b.runs===1?'':'s')+'.':b.runs===0?'Dot ball.':b.runs+' run'+(b.runs===1?'':'s')+' scored.')}
function connectionText(connection:string) {return connection==='live'?'Live connection':connection==='reconnecting'?'Reconnecting…':connection==='offline'?'Offline · last known score':connection==='connecting'?'Connecting…':'Loading match…'}
function initials(s:string) {return s.split(/\s+/).slice(0,2).map(w=>w[0]).join('').toUpperCase() || '?'}
function timeText(date:string) {const d=new Date(date);return isNaN(d.getTime())?'':d.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}

function App() {
  const [route,setRoute]=useState<AppRoute>(()=>parseRoute(location.pathname,location.search));
  const [session,setSession]=useState<Session|null>(readSession);
  useEffect(()=>{const pop=()=>setRoute(parseRoute(location.pathname,location.search));window.addEventListener('popstate',pop);return()=>window.removeEventListener('popstate',pop)},[]);
  const navigate=useCallback((next:AppRoute,replace=false)=>{
    const href=routeHref(next);
    if(location.pathname+location.search+location.hash!==href)history[replace?'replaceState':'pushState'](null,'',href);
    setRoute(next);window.scrollTo({top:0,behavior:'auto'});
  },[]);
  const saveSession=useCallback((s:Session|null)=>{
    setSession(s);try{if(s)sessionStorage.setItem('krikbuzz_session',JSON.stringify(s));else sessionStorage.removeItem('krikbuzz_session')}catch{/* session remains available in memory */}
  },[]);
  // Check the saved session after reload; only revoke it on an authoritative 401.
  // Keep offline sessions intact during intermittent connectivity.
  useEffect(()=>{if(!session?.token)return;const controller=new AbortController();
    api<{user:Session['user']}>('/api/auth/me',session.token,undefined,controller.signal).catch(e=>{
      if(!controller.signal.aborted&&e instanceof ApiError&&e.status===401)saveSession(null)
    });return()=>controller.abort()
  },[session?.token,saveSession]);
  const goLanding=useCallback(()=>navigate({view:'landing'}),[navigate]);
  const goMatch=useCallback((id=DEFAULT_MATCH)=>navigate({view:'match',matchId:id}),[navigate]);
  const matchId=route.view==='landing'?DEFAULT_MATCH:route.matchId;
  const openAuth=useCallback((mode:AuthMode)=>navigate({view:'auth',mode,matchId,from:route.view==='match'?'match':'landing'}),[navigate,matchId,route.view]);
  const [matches,setMatches]=useState<CatalogMatch[]>([]);
  const [listError,setListError]=useState('');
  const [loadingMatches,setLoadingMatches]=useState(true);
  const [refresh,setRefresh]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setLoadingMatches(true);
    api<{matches:CatalogMatch[]}>('/api/matches',undefined,undefined,controller.signal).then(result=>{
      if(!Array.isArray(result.matches))throw new Error('Invalid match list');
      if(!controller.signal.aborted){
        setMatches(result.matches.filter(m=>typeof m.id==='string'));
        setListError('');
      }
    }).catch(()=>{if(!controller.signal.aborted)setListError('Could not load other matches.')})
    .finally(()=>{if(!controller.signal.aborted)setLoadingMatches(false)});
    return ()=>controller.abort();
  },[refresh]);
  return route.view==='landing'?<LandingPage matches={matches} loadingMatches={loadingMatches} listError={listError} onRetry={()=>setRefresh(n=>n+1)} isSignedIn={!!session} userName={session?.user.name} onExploreMatches={goMatch} onGetStarted={()=>openAuth('signup')} onSignIn={()=>openAuth('login')}/>:route.view==='auth'?<AuthPage key={route.mode} mode={route.mode} onHome={goLanding} onBack={()=>navigate(route.from==='match'?{view:'match',matchId:route.matchId}:{view:'landing'},true)} setMode={mode=>navigate({...route,mode},true)} onSession={s=>{saveSession(s);navigate({view:'match',matchId:route.matchId},true)}}/>:<MatchCentre key={matchId} matchId={matchId} matches={matches} onMatch={goMatch} session={session} saveSession={saveSession} onAuth={openAuth} onHome={goLanding} listError={listError} loadingMatches={loadingMatches} refreshMatches={()=>setRefresh(n=>n+1)}/>;
}

function MatchCentre({matchId,matches,onMatch,session,saveSession,onAuth,onHome,listError,loadingMatches,refreshMatches}:{matchId:string;matches:CatalogMatch[];onMatch:(id:string)=>void;session:Session|null;saveSession:(s:Session|null)=>void;onAuth:(mode:AuthMode)=>void;onHome:()=>void;listError:string;loadingMatches:boolean;refreshMatches:()=>void}) {
  const PATH=matchPath(matchId);
  const [tab,setTab]=useState<Tab>(INITIAL_TAB);
  const [askOpen,setAskOpen]=useState(false);
  const [leaders,setLeaders]=useState<Leader[]>([]);
  const [messages,setMessages]=useState<Chat[]>([]);
  const [leaderError,setLeaderError]=useState('');
  const [chatError,setChatError]=useState('');
  const [engagementLoading,setEngagementLoading]=useState(true);
  const [predictions,setPredictions]=useState<Prediction[]>([]);
  const [openOver,setOpenOver]=useState<OpenOver|null>(null);
  const [predictionVersion,setPredictionVersion]=useState(0);
  const [adminBusy,setAdminBusy]=useState(false);
  const [adminError,setAdminError]=useState('');
  const [chatVersion,setChatVersion]=useState(0);
  const [leaderVersion,setLeaderVersion]=useState(0);
  const leaderLiveVersion=useRef(0);
  const upsertMessage=useCallback((message:Chat)=>{
    if(!message?.id)return;
    setMessages(old=>old.some(x=>x.id===message.id)?old:[...old,message].sort((a,b)=>a.createdAt.localeCompare(b.createdAt)).slice(-150));
  },[]);
  const handleEvent=useCallback((event: EngagementEvent)=>{
    if(event.type==='chat' && event.message)upsertMessage(event.message as Chat);
    else if(event.type==='leaderboard' && Array.isArray(event.leaderboard)){leaderLiveVersion.current++;setLeaders(event.leaderboard as Leader[]);setLeaderError('');}
    else if(event.type==='prediction_settled'||event.type==='prediction_locked') {
      setPredictionVersion(n=>n+1);setLeaderVersion(n=>n+1);
    }
  },[upsertMessage]);
  const {match,score,balls,connection,lastSeq,syncedAt,fromCache,error,retry}=useLive(matchId,handleEvent);
  const paused=(match?.simulationActive??matches.find(m=>m.id===matchId)?.simulationActive)===false;
  const requireAuth=useCallback(()=>onAuth('login'),[onAuth]);
  const submitPrediction=useCallback((p:Prediction)=>{setPredictions(old=>[p,...old.filter(x=>x.innings!==p.innings||x.over!==p.over)]);setPredictionVersion(n=>n+1)},[]);
  const retryLeaderboard=useCallback(()=>setLeaderVersion(v=>v+1),[]);
  const retryChat=useCallback(()=>setChatVersion(v=>v+1),[]);
  // Refresh each history independently. Every prediction settlement previously
  // re-fetched chat as well, adding avoidable database load in busy matches.
  useEffect(()=>{
    const ctrl=new AbortController(),version=leaderLiveVersion.current;
    setEngagementLoading(true);
    api<{leaderboard:Leader[]}>(PATH+'/leaderboard',session?.token,undefined,ctrl.signal)
      .then(r=>{if(!ctrl.signal.aborted&&version===leaderLiveVersion.current){setLeaders(r.leaderboard);setLeaderError('')}})
      .catch(()=>{if(!ctrl.signal.aborted&&version===leaderLiveVersion.current)setLeaderError('Leaderboard unavailable.')})
      .finally(()=>{if(!ctrl.signal.aborted)setEngagementLoading(false)});
    return ()=>ctrl.abort();
  },[session?.token,connection==='live',leaderVersion]);
  useEffect(()=>{
    const ctrl=new AbortController();
    api<{messages:Chat[]}>(PATH+'/chat',session?.token,undefined,ctrl.signal)
      .then(r=>{if(!ctrl.signal.aborted){setMessages(old=>Array.from(new Map([...r.messages,...old].map(m=>[m.id,m])).values()).sort((a,b)=>a.createdAt.localeCompare(b.createdAt)).slice(-150));setChatError('')}})
      .catch(()=>{if(!ctrl.signal.aborted)setChatError('Chat history unavailable.')});
    return ()=>ctrl.abort();
  },[session?.token,connection==='live',chatVersion]);
  useEffect(()=>{
    if(!session){setPredictions([]);setOpenOver(null);return;}
    const ctrl=new AbortController();
    api<{predictions:Prediction[];openOver:OpenOver|null}>(PATH+'/predictions/me',session.token,undefined,ctrl.signal)
      .then(r=>{if(!ctrl.signal.aborted){setPredictions(r.predictions);setOpenOver(r.openOver)}})
      .catch(()=>{if(!ctrl.signal.aborted)setOpenOver(null)});
    return ()=>ctrl.abort();
  },[session?.token,score?.innings,score?.currentOver,score?.predictionOver,predictionVersion,connection==='live']);
  const displayOver=useMemo(()=>session?openOver:(score?.predictionOver!=null?{innings:score.predictionInnings||score.innings,over:score.predictionOver}:null),[session,openOver,score?.predictionInnings,score?.predictionOver,score?.innings]);
  const currentPrediction=displayOver?predictions.find(p=>p.innings===displayOver.innings&&p.over===displayOver.over):undefined;
  async function simulate(){if(!session)return;setAdminBusy(true);setAdminError('');try{await api(PATH+'/simulate',session.token,{})}catch(e){setAdminError(humanError(e))}finally{setAdminBusy(false)}}
  function nav(t:Tab){setTab(t);const tabs=document.getElementById('match-tabs');if(tabs&&tabs.getBoundingClientRect().top<0)tabs.scrollIntoView({behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'start'})}
  const predictionProps={path:PATH,session,displayOver,currentPrediction,connected:connection==='live'&&!paused,onAuth:requireAuth,onSubmitted:submitPrediction};
  return <div className="app">
    <header className="site-header">
      <div className="header-inner">
        <a className="brand" href="/" aria-label="Krikbuzz Live home" onClick={e=>{if(!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!e.altKey&&e.button===0){e.preventDefault();onHome()}}}><span className="brand-mark" aria-hidden="true"><Activity size={22} strokeWidth={2.7}/></span><span>krikbuzz<span className="brand-dot">.</span><span className="brand-live">LIVE</span></span></a>
        <nav className="global-nav" aria-label="Main navigation"><button className={'nav-link '+(tab==='live'?'active':'')} onClick={()=>nav('live')}>Match centre</button><button className={'nav-link '+(tab==='scorecard'?'active':'')} onClick={()=>nav('scorecard')}>Scorecard</button><button className={'nav-link '+(tab==='predict'?'active':'')} onClick={()=>nav('predict')}>Predictions</button></nav>
        <div className="header-actions">
          {session?<><span className="account-pill"><span className="avatar-small">{initials(session.user.name)}</span><span className="account-name">{session.user.name}</span>{session.user.role==='admin'&&<span className="badge">Admin</span>}</span><button className="button button-light small" onClick={()=>saveSession(null)}>Sign out</button></>:<><button className="button button-light small" onClick={requireAuth}>Sign in</button><button className="button button-primary small" onClick={()=>onAuth('signup')}>Join</button></>}
        </div>
      </div>
    </header>
    <main className="page-shell">
      <div className="inner-back-bar"><button className="global-back-btn" onClick={onHome}><ArrowLeft size={16} aria-hidden="true"/> Back to home</button></div>
      <div className="page-intro">
        <div><p className="eyebrow"><Radio size={14} aria-hidden="true"/> MATCH CENTRE</p><h1>Matchday<span className="title-dot">.</span></h1><p className="subtitle">{score?.battingTeam?.name&&score?.bowlingTeam?.name?score.battingTeam.name+' vs '+score.bowlingTeam.name:'Simulated T20 cricket'}</p></div>
        <div className="match-controls"><div className={'connection '+(paused?'paused':connection)}><span className="connection-dot" />{paused&&connection==='live'?'Simulation paused':connectionText(connection)}</div>
          {syncedAt&&<time className="sync-time" dateTime={syncedAt}>{fromCache?'Cached as of':'Last synced'} {new Date(syncedAt).toLocaleString([], {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'})}</time>}</div>
      </div>
      <div className="match-selector">
        <label htmlFor="match-select">Match</label>
        <select id="match-select" value={matchId} onChange={e=>onMatch(e.target.value)}>
          {!matches.some(m=>m.id===DEFAULT_MATCH)&&<option value={DEFAULT_MATCH}>Demo T20</option>}
          {matchId!==DEFAULT_MATCH&&!matches.some(m=>m.id===matchId)&&<option value={matchId}>{matchId}</option>}
          {matches.map(m=><option key={m.id} value={m.id}>{m.id===DEFAULT_MATCH?'Demo T20':(m.state?.battingTeam?.name&&m.state?.bowlingTeam?.name?m.state.battingTeam.name+' vs '+m.state.bowlingTeam.name+' · '+m.id:m.id)}{m.simulationActive===false?' (paused)':''}</option>)}
        </select>
        {loadingMatches&&<span className="muted">Loading matches…</span>}
        {listError&&<span className="muted">{listError} <button className="text-button" onClick={refreshMatches}>Retry</button></span>}
        {!loadingMatches&&!listError&&<button type="button" className="text-button" onClick={refreshMatches}>Refresh matches</button>}
      </div>
      <section aria-label="Live scoreboard" className="scoreboard">
        <div className="score-top"><span className={'live-label '+(connection==='live'&&!paused?'is-live':'is-stale')}><span/> {score?.matchResult?'RESULT':paused?'PAUSED':fromCache?'CACHED':connection==='live'?'LIVE':'SYNCING'}</span><span className="muted">{matchId===DEFAULT_MATCH?'Demo T20':'Simulated T20'} {score?.cycle? '· Match '+score.cycle:''}</span><span className="muted score-sequence">Event #{lastSeq.toLocaleString()}</span></div>
        {score?<Scoreboard score={score} balls={balls}/>:<div className="score-skeleton" role="status"><div className="skeleton line-long"/><div className="skeleton line-short"/><div className="skeleton line-long"/><p className="muted">Connecting to the match…</p></div>}
        {score?.matchResult&&<div className="result-banner">{score.matchResult}</div>}
        {fromCache&&<div className="notice warning">Showing saved scoreboard from a previous visit. This is not a live score.</div>}{!fromCache&&connection!=='live'&&score&&<div className="notice warning">Showing last known score. Attempting to reconnect automatically.</div>}{paused&&!fromCache&&connection==='live'&&<div className="notice warning">Automatic simulation is paused for this match.</div>}
        {error&&<div className="notice error">{error} <button className="text-button" onClick={retry}>Retry</button></div>}
        <div className="score-bottom"><span>Simulated match · not a real sporting event</span>{session?.user.role==='admin'&&<button className="button button-light small" disabled={adminBusy} onClick={simulate}>{adminBusy?'Sending…':'Simulate delivery'}</button>}{adminError&&<span className="error-text">{adminError}</span>}</div>
      </section>
      <nav className="match-tabs" id="match-tabs" aria-label="Match sections">
        {([{id:'live',label:'Live',icon:Activity},{id:'scorecard',label:'Scorecard',icon:ListOrdered},{id:'analytics',label:'Analytics',icon:ChartNoAxesCombined},{id:'predict',label:'Predict',icon:Target},{id:'chat',label:'Chat',icon:MessageCircle}] as const).map(t=><button className={tab===t.id?'tab active':'tab'} key={t.id} onClick={()=>nav(t.id)} aria-current={tab===t.id?'page':undefined}><t.icon size={18} aria-hidden="true"/>{t.label}</button>)}
        <button className="tab ask-tab" onClick={()=>setAskOpen(true)}><Sparkles size={18} aria-hidden="true"/> <span>Ask the match</span><ChevronRight size={16} className="ask-chevron" aria-hidden="true"/></button>
      </nav>
      <div className="content-grid" id="match-content">
        <div className="primary-content">
          {tab==='live'&&<><BallFeed balls={balls} connection={paused?'paused':connection}/><CurrentPlayers score={score}/></>}
          {tab==='scorecard'&&<Scorecard score={score}/>}
          {tab==='analytics'&&<React.Suspense fallback={<section className="panel empty-state" role="status">Loading analytics…</section>}><AnalyticsPanel matchId={matchId} lastSeq={lastSeq} live={connection==='live'&&!paused&&!fromCache}/></React.Suspense>}
          {tab==='predict'&&<><PredictionPanel {...predictionProps}/><section className="panel"><div className="panel-heading"><h2>Your predictions</h2><span className="badge">{predictions.length}</span></div>{!session?<p className="empty-state">Sign in to track your predictions.</p>:predictions.length?<div className="history-list">{predictions.map(p=><div className="history-row" key={p.id}><span>Innings {p.innings} · Over {p.over}</span><strong>{p.bucket} runs</strong><span className="badge">{p.status}{p.points!=null?' · '+p.points+' pts':''}</span></div>)}</div>:<p className="empty-state">No predictions yet. Pick a bucket for the next over.</p>}</section></>}
          {tab==='chat'&&<ChatPanel path={PATH} messages={messages} session={session} onAuth={requireAuth} onMessage={upsertMessage} historyError={chatError} onRetry={retryChat} expanded />}
        </div>
        <aside className="sidebar">
          {tab!=='predict'&&<PredictionPanel {...predictionProps}/>}
          {session?.user.role==='admin'&&<AiStatusPanel key={session.user.id} token={session.token}/>}
          <Leaderboard leaders={leaders} loading={engagementLoading} error={leaderError} user={session?.user.id} onRetry={retryLeaderboard}/>
          <section className="panel ask-card"><div className="ask-symbol"><Sparkles size={22} aria-hidden="true"/></div><div><h2>Ask the match</h2><p className="muted">Get answers from the stored match statistics.</p></div><button className="button button-light full" onClick={()=>setAskOpen(true)}>Ask a question <ArrowRight size={16} aria-hidden="true"/></button></section>
          {tab!=='chat'&&<ChatPanel path={PATH} messages={messages} session={session} onAuth={requireAuth} onMessage={upsertMessage} historyError={chatError} onRetry={retryChat} />}
        </aside>
      </div>
      <footer className="site-footer"><strong>krikbuzz live</strong><span>Built for cricket fans · simulated T20 data</span></footer>
    </main>
    {askOpen&&<AskDialog path={PATH} score={score} lastSeq={lastSeq} session={session} onClose={()=>setAskOpen(false)} onAuth={()=>{setAskOpen(false);requireAuth()}}/>}
  </div>;
}

const Scoreboard=memo(function Scoreboard({score,balls}:{score:InningsState;balls:Ball[]}) {
  const prev=score.inningsHistory?.slice(-1)[0];
  const latest=balls.filter(b=>b.innings===score.innings&&b.over===score.currentOver).slice(-12);
  const remaining=score.target!=null?Math.max(0,score.target-score.runs):null;
  const remainingBalls=Math.max(0,120-score.legalBalls);
  return <>
    <div className="score-grid">
      <div className="team-score main-team">
        <div className="team-info"><span className="team-crest primary">{short(score.battingTeam?.shortName)}</span><span><strong>{score.battingTeam?.name||'Batting team'}</strong><small>Batting · innings {score.inningsNumber||((score.innings-1)%2+1)}</small></span></div>
        <div className="score-number" role="status" aria-live="polite">{score.runs}<span>/{score.wickets}</span><small>{score.overs} overs</small></div>
      </div>
      <div className="vs-mark">vs</div>
      <div className="team-score away-team">
        <div className="team-info"><span className="team-crest secondary">{short(score.bowlingTeam?.shortName)}</span><span><strong>{score.bowlingTeam?.name||'Bowling team'}</strong><small>{score.target!=null?'First innings':'Bowling'}</small></span></div>
        {score.target!=null?<div className="other-score">{prev?.runs??score.target-1}<span>/{prev?.wickets??'–'}</span><small>{prev?.overs?prev.overs+' overs':'Target '+score.target}</small></div>:<div className="other-score other-pending">Yet to bat</div>}
      </div>
    </div>
    <div className="score-detail">
      <div><span className="metric-label" title="Current run rate">CRR</span><strong>{formatNumber(score.runRate)}</strong></div>
      {score.target!=null&&<><div><span className="metric-label">Target</span><strong>{score.target}</strong></div><div><span className="metric-label">Required run rate</span><strong>{remainingBalls?formatNumber((remaining||0)*6/remainingBalls):'—'}</strong></div></>}
      <div className="current-over"><span className="metric-label">Over {score.currentOver}</span><div className="ball-marks">{latest.length?latest.map(b=><span key={b.seq} className={'ball-mark '+colorMark(b)} title={ballDescription(b)}>{ballMark(b)}</span>):<span className="muted">Awaiting delivery</span>}</div></div>
    </div>
    {remaining!=null&&<div className="chase-message">{score.battingTeam?.name} need <strong>{remaining} runs</strong> from <strong>{remainingBalls} balls</strong>.</div>}
  </>;
});
const CurrentPlayers=memo(function CurrentPlayers({score}:{score:InningsState|null}) {
  if(!score)return null;
  const inPlay=[score.striker,score.nonStriker].filter(Boolean);
  return <section className="panel player-panel"><div className="panel-heading"><h2>At the crease</h2><span className="subtle-label">Live figures</span></div>
    <div className="table-wrap"><table><thead><tr><th scope="col">Batter</th><th scope="col">R</th><th scope="col">B</th><th scope="col">4s</th><th scope="col">6s</th><th scope="col">SR</th></tr></thead><tbody>{(score.batting||[]).filter(p=>inPlay.includes(p.player)).map(p=><tr key={p.player}><th scope="row">{p.player}{p.player===score.striker&&<span className="striker-mark"> *</span>}</th><td><strong>{p.runs}</strong></td><td>{p.balls}</td><td>{p.fours}</td><td>{p.sixes}</td><td>{p.balls?formatNumber(p.runs*100/p.balls,1):'0.0'}</td></tr>)}</tbody></table></div>
    <div className="bowler-strip"><span>Current bowler</span><strong>{score.bowler||'—'}</strong>{(score.bowling||[]).filter(b=>b.player===score.bowler).map(b=><span key={b.player}>{b.wickets}/{b.runs} · {b.overs} ov</span>)}</div>
  </section>
});
const BallFeed=memo(function BallFeed({balls,connection}:{balls:Ball[];connection:string}) {
  const [limit,setLimit]=useState(12);
  const shown=useMemo(()=>balls.slice(-limit).reverse(),[balls,limit]);
  return <section className="panel feed-panel"><div className="panel-heading"><div><h2>Latest action</h2><p className="muted">Ball-by-ball commentary</p></div><span className={'badge '+(connection==='live'?'live-badge':'')}>{connection==='live'&&<span className="status-dot"/>}{connection==='live'?'Updating':connection==='paused'?'Paused':connectionText(connection)}</span></div>
    {!shown.length?<div className="empty-state">Waiting for the first delivery…</div>:<ol className="timeline">
      {shown.map((b,i)=><BallFeedRow key={b.seq} b={b} startsOver={i===0||shown[i-1]?.innings!==b.innings||shown[i-1]?.over!==b.over}/>)}
    </ol>}
    {balls.length>limit&&<button className="button button-light full feed-more" onClick={()=>setLimit(n=>n+24)}>Show older deliveries</button>}
  </section>
});
// Existing rows retain object identity; commentary only updates the affected row.
const BallFeedRow=memo(function BallFeedRow({b,startsOver}:{b:Ball;startsOver:boolean}){
  return <>
    {startsOver&&<li className="over-label">Innings {b.state?.inningsNumber||((b.innings-1)%2+1)} · Over {b.over}</li>}
    <li className="timeline-event"><span className={'timeline-mark '+colorMark(b)}>{ballMark(b)}</span><div className="timeline-detail"><div className="event-top"><strong>{b.wicket?'Wicket':b.runs===6?'Six runs':b.runs===4?'Four runs':!b.legal?'Extra delivery':b.runs===0?'Dot ball':b.runs+' run'+(b.runs===1?'':'s')}</strong><span>{(b.over-1)+'.'+b.ballNumber} · #{b.seq}</span></div><p>{ballDescription(b)}</p><div className="event-meta">{b.bowler&&b.batter?<span>{b.bowler} to {b.batter}</span>:null}{b.commentarySource==='groq'?<span className="ai-tag">AI commentary</span>:<span className="commentary-source">Data commentary{b.commentarySource==='fallback'?' · fallback':''}</span>}</div></div></li>
  </>;
});
const Scorecard=memo(function Scorecard({score}:{score:InningsState|null}) {
  const [selection,setSelection]=useState('current');
  if(!score)return <section className="panel empty-state">Loading scorecard…</section>;
  const history=score.inningsHistory||[];
  const s=selection==='current'?score:history[Number(selection)]||score;
  return <section className="panel"><div className="panel-heading"><h2>Full scorecard</h2><select aria-label="Select innings" value={selection} onChange={e=>setSelection(e.target.value)}><option value="current">Current innings</option>{history.map((h,i)=><option value={i} key={i}>{h.battingTeam?.name||'Innings '+(i+1)}</option>)}</select></div>
    <div className="scorecard-banner"><strong>{s.battingTeam?.name||'Batting team'}</strong><span>{s.runs}/{s.wickets} ({s.overs} ov)</span></div>
    <div className="table-wrap"><table><thead><tr><th scope="col">Batting</th><th scope="col">R</th><th scope="col">B</th><th scope="col">4s</th><th scope="col">6s</th><th scope="col">SR</th></tr></thead><tbody>{(s.batting||[]).map((p,index)=>{const status=battingStatus(p,index,s);const yet=status==='Yet to bat';return <tr key={p.player}><th scope="row">{p.player}<small className="table-small">{status}</small></th><td><strong>{yet?'—':p.runs}</strong></td><td>{yet?'—':p.balls}</td><td>{yet?'—':p.fours}</td><td>{yet?'—':p.sixes}</td><td>{yet?'—':p.balls?formatNumber(p.runs*100/p.balls,1):'0.0'}</td></tr>})}</tbody></table></div>
    <div className="summary-row"><span>Extras</span><strong>{s.extras}</strong><span>Total</span><strong>{s.runs}/{s.wickets}</strong></div>
    <div className="section-divider"/><div className="panel-heading"><h2>Bowling</h2></div>
    <div className="table-wrap"><table><thead><tr><th scope="col">Bowler</th><th scope="col">O</th><th scope="col">R</th><th scope="col">W</th><th scope="col">Econ</th></tr></thead><tbody>{(s.bowling||[]).map(p=><tr key={p.player}><th scope="row">{p.player}</th><td>{p.overs}</td><td>{p.runs}</td><td><strong>{p.wickets}</strong></td><td>{formatNumber(p.economy)}</td></tr>)}</tbody></table></div>
  </section>
});
interface PredictionProps {path:string;session:Session|null;displayOver:OpenOver|null;currentPrediction?:Prediction;connected:boolean;onAuth:()=>void;onSubmitted:(p:Prediction)=>void}
const PredictionPanel=memo(function PredictionPanel({path,session,displayOver,currentPrediction,connected,onAuth,onSubmitted}:PredictionProps) {
  const [chosen,setChosen]=useState<Bucket|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const key=displayOver?displayOver.innings+':'+displayOver.over:'closed';
  useEffect(()=>{setChosen(null);setError('')},[key]);
  async function submit() {
    if(!session){onAuth();return}
    if(!displayOver||!chosen||!connected||busy)return;
    setBusy(true);setError('');
    try {const r=await api<{prediction:Prediction}>(path+'/predictions',session.token,{...displayOver,bucket:chosen});onSubmitted(r.prediction)}
    catch(e){setError(humanError(e))}
    finally{setBusy(false)}
  }
  const selected=currentPrediction?.bucket||chosen;
  return <section className="panel prediction-card"><div className="panel-heading"><div><h2><Target className="heading-icon" size={17} aria-hidden="true"/> Predict the next over</h2><p className="muted">Earn points for the right run range.</p></div><span className={'badge '+(displayOver&&connected?'live-badge':'')}>{displayOver&&connected?(currentPrediction?'Submitted':'Open'):'Locked'}</span></div>
    <div className="prediction-target"> {displayOver?'Innings '+((displayOver.innings-1)%2+1)+' · Over '+displayOver.over:'Waiting for the next open over'}</div>
    <div className="bucket-group" role="group" aria-label="Predict runs">{BUCKETS.map(b=><button key={b} className={'bucket '+(selected===b?'selected':'')} disabled={!displayOver||!connected||!!currentPrediction||busy} aria-pressed={selected===b} onClick={()=>setChosen(b)}><strong>{b}</strong><small>runs</small></button>)}</div>
    <div className="points-note"><span><b>10</b> exact</span><span><b>3</b> adjacent</span><span><b>0</b> other</span></div>
    <button className="button button-primary full" onClick={()=>session?void submit():onAuth()} disabled={session?(!chosen||!displayOver||!connected||!!currentPrediction||busy):false}>{!session?'Sign in to predict':currentPrediction?'Prediction submitted':busy?'Submitting…':'Confirm prediction'}</button>
    {error&&<p role="alert" className="error-text">{error}</p>}
  </section>
});
const Leaderboard=memo(function Leaderboard({leaders,loading,error,user,onRetry}:{leaders:Leader[];loading:boolean;error:string;user?:string;onRetry:()=>void}) {
  return <section className="panel leaderboard"><div className="panel-heading"><div><h2><Trophy className="heading-icon" size={17} aria-hidden="true"/> Fan leaderboard</h2><p className="muted">Prediction points</p></div><span className="badge">Rankings</span></div>
    {loading&&!leaders.length?<p className="empty-state">Loading rankings…</p>:leaders.length?<ol className="rank-list">{leaders.slice(0,10).map((l,i)=><li key={l.userId} className={user===l.userId?'rank-self':''}><span className={'rank '+(i===0?'rank-top':'')}>{l.rank||i+1}</span><span className="avatar-small">{initials(l.name||'Fan')}</span><span className="rank-name"><strong>{l.name}{user===l.userId?' (you)':''}</strong><small>{l.predictions} predictions</small></span><strong className="rank-points">{l.points}<small>pts</small></strong></li>)}</ol>:<div className="empty-state">No rankings yet. Make the first prediction.</div>}
    {error&&<p className="muted">{error} <button onClick={onRetry} className="text-button">Retry</button></p>}
  </section>
});
const ChatPanel=memo(function ChatPanel({path,messages,session,onAuth,onMessage,expanded=false,historyError,onRetry}:{path:string;messages:Chat[];session:Session|null;onAuth:()=>void;onMessage:(m:Chat)=>void;expanded?:boolean;historyError?:string;onRetry:()=>void}) {
  const [text,setText]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[quick,setQuick]=useState(false);
  const listRef=useRef<HTMLDivElement|null>(null);
  useEffect(()=>{const div=listRef.current;if(div&&div.scrollHeight-div.scrollTop-div.clientHeight<200)div.scrollTop=div.scrollHeight;},[messages]);
  async function postChat(message:string){if(!session){onAuth();return}if(!message.trim()||busy)return;setBusy(true);setError('');try {const r=await api<{message:Chat}>(path+'/chat',session.token,{text:message.trim()});onMessage(r.message);if(message===text)setText('');}catch(e){if(e instanceof ApiError&&e.status===503){setQuick(true);setError('AI moderation is temporarily unavailable. You can send a quick reaction or retry later.')}else setError(humanError(e))}finally{setBusy(false)}}
  function send(e:React.FormEvent){e.preventDefault();void postChat(text)}
  return <section className={'panel chat-panel '+(expanded?'expanded':'')}><div className="panel-heading"><div><h2><MessageCircle className="heading-icon" size={17} aria-hidden="true"/> Fan chat</h2><p className="muted">Talk cricket with other fans.</p></div><span className="badge live-badge">Moderated</span></div>
    <div className="chat-messages" ref={listRef} role="log" aria-live="polite">{messages.length?messages.slice(-100).map(m=><article className="chat-message" key={m.id}><span className="avatar-small">{initials(m.name||'Fan')}</span><div><div className="chat-name"><strong>{m.name}</strong><time>{timeText(m.createdAt)}</time></div><p>{m.text}</p></div></article>):<div className="empty-state">No messages yet. Start the conversation.</div>}</div>
    {session?<form onSubmit={send} className="chat-compose"><label className="sr-only" htmlFor={expanded?'expanded-chat':'compact-chat'}>Chat message</label><input id={expanded?'expanded-chat':'compact-chat'} value={text} onChange={e=>setText(e.target.value.slice(0,500))} placeholder="Write a message…" maxLength={500}/><button className="button button-primary" disabled={!text.trim()||busy}>{busy?'…':'Send'}</button></form>:<button className="button button-light full" onClick={onAuth}>Sign in to chat</button>}
    {quick&&session&&<div className="suggestions" aria-label="Quick chat reactions">{CHAT_PRESETS.map(p=><button className="suggestion" type="button" key={p} disabled={busy} onClick={()=>void postChat(p)}>{p}</button>)}</div>}{historyError&&<p className="muted">{historyError} <button className="text-button" onClick={onRetry}>Retry</button></p>}{error&&<p role="alert" className="error-text">{error}</p>}<small className="muted chat-note">5 messages per 10 seconds · be respectful</small>
  </section>
});
function DialogShell({title,onClose,children}:{title:string;onClose:()=>void;children:React.ReactNode}) {
  const ref=useRef<HTMLDivElement>(null);
  useEffect(()=>{const previous=document.activeElement as HTMLElement|null;const el=ref.current;el?.focus();function escape(e:KeyboardEvent){if(e.key==='Escape')onClose();if(e.key==='Tab'&&el){const controls=Array.from(el.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),a[href]'));if(!controls.length)return;const first=controls[0],last=controls[controls.length-1];if(e.shiftKey&&(document.activeElement===first||document.activeElement===el)){e.preventDefault();last.focus()}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus()}}}document.addEventListener('keydown',escape);return()=>{document.removeEventListener('keydown',escape);previous?.focus()}},[]);
  return <div className="dialog-backdrop" onClick={onClose}><div ref={ref} tabIndex={-1} className="dialog" role="dialog" aria-modal="true" aria-label={title} onClick={e=>e.stopPropagation()}><div className="panel-heading"><h2>{title}</h2><button className="close-button" onClick={onClose} aria-label="Close dialog">×</button></div>{children}</div></div>
}
function AuthPage({mode,setMode,onBack,onHome,onSession}:{mode:AuthMode;setMode:(mode:AuthMode)=>void;onBack:()=>void;onHome:()=>void;onSession:(s:Session)=>void}) {
  const [name,setName]=useState(''),[email,setEmail]=useState(''),[password,setPassword]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[show,setShow]=useState(false);
  const active=useRef<AbortController|null>(null), heading=useRef<HTMLHeadingElement>(null);
  const signup=mode==='signup';
  useEffect(()=>{heading.current?.focus();return()=>active.current?.abort()},[]);
  async function submit(e:React.FormEvent){
    e.preventDefault();if(active.current)return;
    const ctrl=new AbortController();active.current=ctrl;setBusy(true);setError('');
    try{const s=await api<Session>('/api/auth/'+mode,undefined,signup?{name,email,password}:{email,password},ctrl.signal);if(!validSession(s))throw new Error('Invalid sign-in response. Check that the backend is running.');if(!ctrl.signal.aborted)onSession(s)}
    catch(e){if(!ctrl.signal.aborted)setError(e instanceof ApiError&&e.status===401?'Invalid email or password.':humanError(e))}
    finally{active.current=null;if(!ctrl.signal.aborted)setBusy(false)}
  }
  return <div className="landing-shell auth-shell"><header className="landing-nav-wrap"><div className="landing-container landing-nav"><LandingBrand onClick={onHome}/></div></header><main className="landing-container auth-view">
    <div className="auth-topbar"><button className="global-back-btn auth-back" onClick={onBack}><ArrowLeft size={16} aria-hidden="true"/> Go back</button></div>
    <section className="auth-page-card panel">
      <div className="auth-illustration-col"><div className="auth-art-mark"><Activity size={56} strokeWidth={1.8} aria-hidden="true"/></div><div className="auth-illustration-caption"><h2>Make every ball count.</h2><p>Predict the next over, climb the fan leaderboard and join the conversation.</p></div><div className="auth-art-icons" aria-hidden="true"><Target size={22}/><Trophy size={22}/><MessageCircle size={22}/></div></div>
      <div className="auth-form-col"><h1 ref={heading} tabIndex={-1}>{signup?'Join Krikbuzz Live':'Welcome back'}</h1><p className="muted">{signup?'Create a fan account.':'Sign in to your fan account.'}</p>
        <form className="auth-form" onSubmit={submit}>{signup&&<label>Full name<input required value={name} maxLength={80} autoComplete="name" onChange={e=>setName(e.target.value)}/></label>}<label>Email address<input required type="email" value={email} autoComplete="email" onChange={e=>setEmail(e.target.value)}/></label><label>Password<span className="password-field"><input required type={show?'text':'password'} minLength={signup?8:1} value={password} autoComplete={signup?'new-password':'current-password'} onChange={e=>setPassword(e.target.value)}/><button type="button" className="password-toggle" aria-label={show?'Hide password':'Show password'} aria-pressed={show} onClick={()=>setShow(v=>!v)}>{show?<EyeOff size={18} aria-hidden="true"/>:<Eye size={18} aria-hidden="true"/>}</button></span></label>{signup&&<small className="muted">At least 8 characters.</small>}{error&&<p className="error-text" role="alert">{error}</p>}<button className="landing-btn landing-btn-primary full auth-submit" disabled={busy}>{busy?'Please wait…':signup?'Create fan account':'Sign in'}</button></form>
        <p className="switch-mode">{signup?'Already registered?':'New to Krikbuzz?'} <button className="text-button" onClick={()=>setMode(signup?'login':'signup')} disabled={busy}>{signup?'Sign in':'Create account'}</button></p>
      </div>
    </section>
  </main></div>
}
function AskDialog({path,score,lastSeq,session,onClose,onAuth}:{path:string;score:InningsState|null;lastSeq:number;session:Session|null;onClose:()=>void;onAuth:()=>void}) {
  const [question,setQuestion]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[answer,setAnswer]=useState<Answer|null>(null);
  const samples=availableQuestions(score,!!session);
  async function ask(q:string){
    if(busy||!q.trim())return;
    setQuestion(q);setError('');setAnswer(null);
    if(!session){
      const result=snapshotQuestion(q,score);
      if(result!==null){setAnswer({answer:result,source:'local-snapshot',asOfSeq:lastSeq});return;}
      onAuth();return;
    }
    setBusy(true);try{setAnswer(await api<Answer>(path+'/ask',session.token,{question:q.trim()}))}catch(e){setError(humanError(e))}finally{setBusy(false)}
  }
  return <DialogShell title="Ask the match" onClose={onClose}><p className="muted">Match intelligence based on stored cricket statistics, not external speculation.</p>{!session&&<p className="muted">Try the sample questions from the scoreboard snapshot. Sign in to ask in your own words or explore past overs.</p>}
    <div className="suggestions">{(samples.length?samples.slice(0,4).map(q=>q.question):[...SNAPSHOT_QUESTIONS]).map(q=><button className="suggestion" disabled={busy} key={q} onClick={()=>ask(q)}>{q}</button>)}</div>
    {samples.length>4&&<details className="answer-evidence"><summary>More match questions ({samples.length-4})</summary><div className="suggestions">{samples.slice(4).map(({question:q})=><button className="suggestion" type="button" disabled={busy} key={q} onClick={()=>ask(q)}>{q}</button>)}</div></details>}
    <form className="ask-form" onSubmit={e=>{e.preventDefault();ask(question)}}><label htmlFor="ask-question">Your question</label><textarea id="ask-question" maxLength={500} rows={3} value={question} onChange={e=>setQuestion(e.target.value)} placeholder="Ask about this match…"/><button className="button button-primary full" disabled={!question.trim()||busy}>{busy?'Checking match data…':!session?'Try sample / sign in':'Get answer'}</button></form>
    {error&&<p className="error-text" role="alert">{error}</p>}{answer&&<div className="answer" role="status"><span className="ai-tag">{answer.source==='local-snapshot'?'Deterministic snapshot answer · not AI':answer.source==='groq'?'AI-classified · stored facts':'Stored-data answer'}</span><p>{answer.answer}</p>{answer.asOfSeq!=null&&<small>{answer.source==='local-snapshot'?'Scoreboard snapshot':'Stored match data'} · Sequence {answer.asOfSeq}</small>}{answer.evidence&&<details className="answer-evidence"><summary>View source evidence</summary><p className="muted">Match {answer.evidence.cycle} · Innings {answer.evidence.inningsNumber}</p>{answer.evidence.facts.length>0?<dl>{answer.evidence.facts.map(f=><React.Fragment key={f.label}><dt>{f.label}</dt><dd>{f.value}</dd></React.Fragment>)}</dl>:<p className="muted">No qualifying deliveries recorded.</p>}{answer.evidence.range&&<p>Deliveries #{answer.evidence.range.firstSeq}–#{answer.evidence.range.lastSeq}</p>}{(answer.evidence.range?.lastSeq??answer.evidence.asOfSeq)>0&&<a href={path+'/evidence/'+(answer.evidence.range?.lastSeq??answer.evidence.asOfSeq)} target="_blank" rel="noopener noreferrer">Open recorded scoring snapshot (JSON)</a>}</details>}</div>}
  </DialogShell>
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);

