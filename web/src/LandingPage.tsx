import { Activity, ArrowRight, ChartNoAxesCombined, MessageCircle, Sparkles, Target } from 'lucide-react';
import type { Match } from './types';

export type CatalogMatch = Match & { simulationActive?: boolean };

interface LandingPageProps {
  matches: CatalogMatch[];
  loadingMatches: boolean;
  listError: string;
  onRetry: () => void;
  isSignedIn: boolean;
  userName?: string;
  onExploreMatches: (matchId?: string) => void;
  onGetStarted: () => void;
  onSignIn: () => void;
}

const features = [
  {Icon:Activity, title:'Ball by ball', description:'Follow each delivery, live scores and automatic reconnect replay.'},
  {Icon:ChartNoAxesCombined, title:'Full scorecard', description:'Follow batting, bowling and innings totals.'},
  {Icon:Target, title:'Predict the next over', description:'Compete on the fan leaderboard with virtual points.'},
  {Icon:Sparkles, title:'Ask the match', description:'Get grounded answers from recorded match statistics.'},
  {Icon:MessageCircle, title:'Fan chat', description:'Join the moderated conversation with fellow cricket fans.'},
];

export function LandingBrand({onClick}:{onClick?:()=>void}) {
  return <a href="/" className="landing-brand" aria-label="Krikbuzz Live home" onClick={onClick?e=>{if(!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!e.altKey&&e.button===0){e.preventDefault();onClick()}}:undefined}>
    <span className="landing-brand-mark" aria-hidden="true"><Activity size={20} strokeWidth={2.7}/></span>
    <span className="landing-brand-text">krikbuzz<span className="landing-brand-dot">.</span><span className="landing-brand-live">LIVE</span></span>
  </a>;
}

function MatchPreview({match,loading,onOpen}:{match?:CatalogMatch;loading:boolean;onOpen:()=>void}) {
  const state=match?.state;
  return <div className="landing-preview">
    <div className="landing-preview-top"><span><Activity size={16} aria-hidden="true"/> MATCHDAY</span><span className="landing-preview-chip">SIMULATED</span></div>
    <div className="landing-preview-body">
      {state?.battingTeam?.name&&state?.bowlingTeam?.name?<>
        <div className="landing-preview-team"><span className="landing-preview-crest">{state.battingTeam.shortName}</span><div><strong>{state.battingTeam.name}</strong><small>Batting</small></div><div className="landing-preview-score"><strong>{state.runs}/{state.wickets}</strong><small>{state.overs} overs</small></div></div>
        <div className="landing-preview-team"><span className="landing-preview-crest alt">{state.bowlingTeam.shortName}</span><div><strong>{state.bowlingTeam.name}</strong><small>Bowling</small></div></div>
        <div className="landing-preview-metrics"><div><small>Current run rate</small><strong>{Number.isFinite(state.runRate)?state.runRate.toFixed(2):'—'}</strong></div><div><small>Legal deliveries</small><strong>{state.legalBalls}</strong></div></div>
      </>:<div className="landing-preview-empty"><Activity size={35} aria-hidden="true"/><strong>{loading?'Loading match preview…':'Your match awaits'}</strong><p>Explore scores, predictions and match analytics.</p></div>}
    </div>
    <button className="landing-preview-footer" onClick={onOpen}><span>{state?'Catalog snapshot · Open for live updates':'Open demo match'}</span><ArrowRight size={18} aria-hidden="true"/></button>
  </div>;
}

export function LandingPage({matches,loadingMatches,listError,onRetry,isSignedIn,userName,onExploreMatches,onGetStarted,onSignIn}:LandingPageProps) {
  const preview=matches.find(m=>m.id==='demo')??matches[0];
  return <div className="landing-shell">
    <header className="landing-nav-wrap"><div className="landing-container landing-nav">
      <LandingBrand onClick={()=>window.scrollTo({top:0,behavior:'auto'})}/>
      <nav className="landing-links" aria-label="Landing navigation"><a href="#live-matches" className="landing-link">Matches</a><a href="#features" className="landing-link">Features</a><a href="#about" className="landing-link">About</a></nav>
      <div className="landing-nav-actions">{!isSignedIn?<button type="button" className="landing-btn landing-btn-ghost" onClick={onSignIn}>Sign in</button>:<span className="landing-user-chip">{userName||'Fan'}</span>}<button type="button" className="landing-btn landing-btn-primary" onClick={isSignedIn?()=>onExploreMatches():onGetStarted}>{isSignedIn?'Match Centre':'Create account'}</button></div>
    </div></header>
    <main id="top" className="landing-main">
      <section className="landing-hero"><div className="landing-container landing-hero-grid">
        <div className="landing-hero-copy">
          <div className="landing-kicker"><span className="landing-live-dot" aria-hidden="true"/><span>SIMULATED T20 · LIVE MATCH CENTRE</span></div>
          <h1 className="landing-headline"><span className="landing-hero-line line-1">EVERY BALL.</span><span className="landing-hero-line line-2">EVERY MOMENT.</span><span className="landing-hero-line line-3 landing-headline-accent">EVERY RUN.</span></h1>
          <p className="landing-hero-desc">Follow every ball, predict the next over and chat with fans. Ask questions about the match and get answers from recorded scores.</p>
          <div className="landing-hero-ctas"><button type="button" className="landing-btn landing-btn-primary landing-btn-lg" onClick={()=>onExploreMatches()}><span>{isSignedIn?'Open Match Centre':'Watch live as guest'}</span><ArrowRight size={18} aria-hidden="true"/></button>{!isSignedIn&&<button type="button" className="landing-btn landing-btn-outline landing-btn-lg" onClick={onSignIn}>Sign In</button>}</div>
        </div>
        <div className="landing-hero-visual"><MatchPreview match={preview} loading={loadingMatches} onOpen={()=>onExploreMatches(preview?.id)}/></div>
      </div></section>
      <section id="live-matches" className="landing-section landing-container">
        <div className="landing-section-heading"><div><h2>Matches</h2><p>Choose a match to follow · scores shown at last refresh.</p></div><button className="landing-btn landing-btn-outline" onClick={onRetry}>{loadingMatches?'Refresh':'Refresh matches'}</button></div>
        {loadingMatches&&!matches.length?<p role="status" className="landing-empty">Loading matches…</p>:null}
        {listError&&<p role="alert" className="landing-empty">{listError} <button className="text-button" onClick={onRetry}>Retry</button></p>}
        {matches.length?<div className="landing-match-grid">{matches.map(m=><button className="landing-match" key={m.id} onClick={()=>onExploreMatches(m.id)}><div><small>SIMULATED T20 · {m.simulationActive===false?'PAUSED':'ACTIVE'}</small><strong>{m.state?.battingTeam?.name&&m.state?.bowlingTeam?.name?m.state.battingTeam.name+' vs '+m.state.bowlingTeam.name:m.id}</strong>{m.state&&<small>{m.state.battingTeam?.shortName} {m.state.runs}/{m.state.wickets} · {m.state.overs} overs</small>}</div><ArrowRight size={17} aria-hidden="true"/></button>)}</div>:!loadingMatches&&<button className="landing-match" onClick={()=>onExploreMatches('demo')}><div><strong>Demo T20</strong><small>Open the simulation</small></div><ArrowRight size={17} aria-hidden="true"/></button>}
      </section>
      <section id="features" className="landing-section landing-container"><div className="landing-section-heading"><h2>Beyond the score</h2></div><div className="landing-feature-grid">{features.map(({Icon,title,description})=><article key={title} className="landing-feature"><Icon size={22} aria-hidden="true"/><h3>{title}</h3><p>{description}</p></article>)}</div></section>
      <section id="about" className="landing-section landing-container landing-about"><div className="landing-section-heading"><h2>About Krikbuzz Live</h2></div><p>A cricket match centre built for fans. Matches are simulated, not real sporting events. Predictions use virtual points, never real-money wagers.</p></section>
    </main>
    <footer className="landing-container landing-footer"><strong>krikbuzz live</strong><span>Built for cricket fans · simulated match data</span></footer>
  </div>;
}
