import React from 'react';
import {describe,expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {AnalyticsView,chartCeiling,InsightsView,isAnalyticsResponse,isInsightsResponse,needsSnapshotRefresh,wormCoordinates,type AnalyticsResponse,type InsightsResponse} from './AnalyticsPanel';

const data:AnalyticsResponse={
  matchId:'demo',currentCycle:3,cycle:2,asOfSeq:499,matchResult:null,
  innings:[{
    innings:3,inningsNumber:1,teamId:'a',teamName:'Falcons',runs:12,wickets:1,overs:'1.2',legalBalls:8,runRate:9,extras:2,complete:false,target:null,
    oversData:[
      {over:1,runs:8,cumulativeRuns:8,legalBalls:6,cumulativeLegalBalls:6,wickets:0,cumulativeWickets:0,complete:true,seq:41},
      {over:2,runs:4,cumulativeRuns:12,legalBalls:2,cumulativeLegalBalls:8,wickets:1,cumulativeWickets:1,complete:false,seq:43}
    ],
    wicketsTimeline:[{seq:43,over:2,ballNumber:2,legalBalls:8,runs:12,wickets:1,batter:'Arjun',bowler:'Vihaan'}]
  }]
};
const insight:InsightsResponse={matchId:'demo',asOfSeq:499,inningsNumber:2,source:'trained-cricsheet',battingTeam:'Falcons',modelVersion:'v1',winProbability:0.7,tieProbability:0.02,bowlingWinProbability:0.28,projectedScore:null,nextOverBuckets:[{bucket:'11+',probability:.3},{bucket:'0-5',probability:.2},{bucket:'6-10',probability:.5}]};
describe('match analytics display',()=>{
  it('accepts API snapshots, rejects malformed and cross-match data',()=>{
    expect(isAnalyticsResponse(data,'demo')).toBe(true);
    expect(isAnalyticsResponse(data,'another')).toBe(false);
    expect(isAnalyticsResponse({...data,innings:[{...data.innings[0],oversData:[{...data.innings[0].oversData[0],over:21}]}]},'demo')).toBe(false);
    expect(isAnalyticsResponse({...data,asOfSeq:-1},'demo')).toBe(false);
  });
  it('does not trigger polling while paused or already up to date',()=>{
    expect(needsSnapshotRefresh(7,8,true)).toBe(true);
    expect(needsSnapshotRefresh(8,8,true)).toBe(false);
    expect(needsSnapshotRefresh(7,8,false)).toBe(false);
    expect(needsSnapshotRefresh(null,0,true)).toBe(true);
    expect(needsSnapshotRefresh(null,0,false)).toBe(false);
  });
  it('uses cumulative legal balls, not completed-over count on an incomplete over',()=>{
    expect(wormCoordinates(data.innings[0].oversData)).toEqual([{x:0,y:0},{x:1,y:8},{x:8/6,y:12}]);
    expect(chartCeiling([8,4],5)).toBe(10);
    expect(chartCeiling([],5)).toBe(5);
  });
  it('renders current figures and accessible chart table, partial over and wicket evidence',()=>{
    const html=renderToStaticMarkup(<AnalyticsView data={data}/>);
    expect(html).toContain('12/1');
    expect(html).toContain('Scoring progression');
    expect(html).toContain('View chart data as a table');
    expect(html).toContain('2*');
    expect(html).toContain('Arjun');
    expect(html).toContain('Event #43');
    expect(html).toContain('Falcons');
  });
  it('does not show fake chart values on empty innings',()=>{
    const empty={...data,innings:[{...data.innings[0],runs:0,wickets:0,overs:'0.0',legalBalls:0,runRate:0,extras:0,oversData:[],wicketsTimeline:[]}]};
    const html=renderToStaticMarkup(<AnalyticsView data={empty}/>);
    expect(html).toContain('Charts will appear after the first delivery');
    expect(html).not.toContain('View chart data as a table');
  });
  it('rejects unsupported model provenance and invalid probabilities',()=>{
    expect(isInsightsResponse(insight,'demo')).toBe(true);
    expect(isInsightsResponse({...insight,source:'unknown'},'demo')).toBe(false);
    expect(isInsightsResponse({...insight,winProbability:1.1},'demo')).toBe(false);
    expect(isInsightsResponse({...insight,nextOverBuckets:[...insight.nextOverBuckets!.slice(0,2),{bucket:'6-10',probability:.1}]},'demo')).toBe(false);
  });
  it('renders trained model attribution, explicit tie probability and caveat',()=>{
    const html=renderToStaticMarkup(<InsightsView data={insight}/>);
    expect(html).toContain('70%');
    expect(html).toContain('28%');
    expect(html).toContain('Tie');
    expect(html).toContain('2%');
    expect(html).toContain('Cricsheet');
    expect(html).toContain('/api/models/cricket');
    expect(html).toContain('Accuracy on this simulated match has not been established.');
  });
  it('labels completed first innings totals as observed rather than forecasts',()=>{
    const observed:InsightsResponse={...insight,estimateMethod:'observed-result',inningsNumber:1,projectedScore:155,winProbability:null};
    const html=renderToStaticMarkup(<InsightsView data={observed}/>);
    expect(html).toContain('recorded innings total');
    expect(html).toContain('Completed innings score, not a forecast.');
    expect(html).not.toContain('projected innings score');
  });
  it('handles unavailable first-innings/chase forecasts without pretending 0% or trained source',()=>{
    const noData:InsightsResponse={...insight,source:'simulation-baseline',winProbability:null,tieProbability:null,bowlingWinProbability:null,projectedScore:null,nextOverBuckets:null};
    const html=renderToStaticMarkup(<InsightsView data={noData}/>);
    expect(html).toContain('not historically trained');
    expect(html).toContain('not yet available');
    expect(html).not.toContain('0%');
    expect(html).not.toContain('Cricsheet');
  });
});
