import {describe,it,expect} from 'vitest';
import {applyBall,initialState} from '../server/src/scoring';
import artifact from '../server/src/ml-model.json';
import {predictMatch,modelFeatures,linearInference,softmaxInference,mlModelInfo} from '../server/src/ml';

describe('Phase 3 T20 historical inference',()=>{
  it('matches standardized sklearn test vectors',()=>{
    expect(linearInference(artifact.verificationVectors.projection.input,artifact.models.projection)).toBeCloseTo(artifact.verificationVectors.projection.output,10);
    for(const name of ['win','bucket'] as const){
      const vector=artifact.verificationVectors[name];
      softmaxInference(vector.input,artifact.models[name]).forEach((p,i)=>expect(p).toBeCloseTo(vector.output[i],10));
    }
  });
  it('keeps feature parity with training formula',()=>{
    expect(modelFeatures(72,3,60,151)).toEqual([.5,.36,.3,80/66,.755,79/60,.395,.35,.15,40/66,79/60*.3,79/60*.5,.02,1,0,0]);
  });
  it('projects first innings only and forecasts pristine over buckets',()=>{
    const s=initialState(); const p=predictMatch(s);
    expect(p.source).toBe('trained-cricsheet');expect(p.estimateMethod).toBe('historical-model');expect(p.projectedScore).toBeGreaterThan(0);expect(p.winProbability).toBeNull();
    const buckets=p.nextOverBuckets!;expect(buckets).toHaveLength(3);expect(buckets.reduce((a,b)=>a+b.probability,0)).toBeCloseTo(1,10);
    const illegal=applyBall(s,{runs:1,batRuns:0,extras:1,extraType:'wide',legal:false,wicket:false}).state;
    expect(illegal.legalBalls).toBe(0);expect(predictMatch(illegal).nextOverBuckets).toBeNull();
    const legal=applyBall(s,{runs:1,batRuns:1,extras:0,extraType:null,legal:true,wicket:false}).state;
    expect(predictMatch(legal).nextOverBuckets).toBeNull();
  });
  it('chase estimates finite normalized probabilities including ties',()=>{
    const p=predictMatch({runs:71,wickets:3,legalBalls:54,target:151,inningsNumber:2,overDeliveries:0,currentOverRuns:0});
    expect(p.projectedScore).toBeNull();expect(p.winProbability).toBeGreaterThan(0);expect(p.tieProbability).toBeGreaterThan(0);expect(p.bowlingWinProbability).toBeGreaterThan(0);
    expect(p.winProbability!+p.tieProbability!+p.bowlingWinProbability!).toBeCloseTo(1,10);
  });
  it('terminal outcomes are exact, including tie; no forecast after finish',()=>{
    for(const [runs,win,tie,loss] of [[151,1,0,0],[150,0,1,0],[149,0,0,1]]){
      const p=predictMatch({runs,wickets:10,legalBalls:114,target:151,inningsNumber:2,inningsComplete:true,overDeliveries:0,currentOverRuns:0});
      expect([p.winProbability,p.tieProbability,p.bowlingWinProbability]).toEqual([win,tie,loss]);expect(p.estimateMethod).toBe('observed-result');expect(p.nextOverBuckets).toBeNull();
    }
    const projection=predictMatch({runs:179,wickets:8,legalBalls:120,target:null,inningsNumber:1});expect(projection.projectedScore).toBe(179);expect(projection.estimateMethod).toBe('observed-result');
  });
  it('rejects invalid state; records held-out real dataset provenance',()=>{
    expect(predictMatch({runs:-1,wickets:10,legalBalls:120,target:150,inningsNumber:2}).estimateMethod).toBe('unavailable');
    const info=mlModelInfo();expect(info.provenance.trainEnd<info.provenance.testStart).toBe(true);expect(info.provenance.trainMatches).toBeGreaterThan(0);expect(info.provenance.testMatches).toBeGreaterThan(0);expect(info.metrics.win.winECE10Bins).toBeGreaterThanOrEqual(0);
  });
});
