/** CPU-only historical T20I inference. No paid API or Python at runtime. */
import artifact from './ml-model.json';
import type { State } from './scoring';

export type PredictionState = Pick<State,'runs'|'wickets'|'legalBalls'|'target'|'inningsNumber'> & Partial<Pick<State,'inningsComplete'|'overDeliveries'|'currentOverRuns'>>;
export type BucketProbability = {bucket:'0-5'|'6-10'|'11+',probability:number};
export type MatchPrediction = {
  source:'trained-cricsheet'|'simulation-baseline'; modelVersion:string; estimateMethod:'historical-model'|'observed-result'|'unavailable';
  winProbability:number|null; bowlingWinProbability:number|null; tieProbability:number|null;
  projectedScore:number|null; nextOverBuckets:BucketProbability[]|null;
};

type LinearModel={mean:number[];scale:number[];coef:number[];intercept:number};
type SoftmaxModel={mean:number[];scale:number[];coef:number[][];intercept:number[];labels:string[]};

/** Must match ml/train.py exactly; stable order recorded in the artifact. */
export function modelFeatures(runs:number,wickets:number,balls:number,target:number|null):number[]{
  const p=balls/120,w=wickets/10,smoothed=(runs+8)/(balls+6),left=Math.max(0,120-balls),rem=left/120;
  const needed=target===null?0:Math.max(0,target-runs),required=Math.min(8,needed/Math.max(1,left));
  return [p,runs/200,w,smoothed,(target??0)/200,required,needed/200,
    rem*(1-w),p*w,smoothed*rem,required*w,required*p,
    target===null?0:(needed-1.25*left)/200,Number(target!==null),Number(balls<36),Number(balls>=90)];
}
function standardize(x:number[],model:Pick<LinearModel,'mean'|'scale'>){
  return x.map((v,i)=>(v-model.mean[i])/model.scale[i]);
}
function dot(a:number[],b:number[]){return a.reduce((sum,v,i)=>sum+v*b[i],0)}
export function linearInference(x:number[],model:LinearModel){return Math.max(0,model.intercept+dot(standardize(x,model),model.coef))}
export function softmaxInference(x:number[],model:SoftmaxModel){
  const scaled=standardize(x,model),logits=model.coef.map((c,i)=>dot(scaled,c)+model.intercept[i]);
  const max=Math.max(...logits),exps=logits.map(v=>Math.exp(v-max)),total=exps.reduce((a,b)=>a+b,0);
  return exps.map(v=>v/total);
}
function probabilities(x:number[],model:SoftmaxModel){return Object.fromEntries(softmaxInference(x,model).map((v,i)=>[model.labels[i],v]))}

/** Estimate all outputs from a single authoritative state. No DB/WS work.
 * Win is chasing-side probability; ties explicit, only in second innings.
 * Bucket forecasts only at a pristine over boundary and conditional on completion.
 */
export function predictMatch(state:PredictionState):MatchPrediction{
  const result:MatchPrediction={source:'trained-cricsheet',modelVersion:artifact.modelVersion,estimateMethod:'unavailable',winProbability:null,bowlingWinProbability:null,tieProbability:null,projectedScore:null,nextOverBuckets:null};
  const {runs,wickets,legalBalls,target,inningsNumber}=state;
  const valid=Number.isSafeInteger(runs)&&runs>=0&&Number.isInteger(wickets)&&wickets>=0&&wickets<=10&&Number.isInteger(legalBalls)&&legalBalls>=0&&legalBalls<=120&&
    ((inningsNumber===1&&target===null)||(inningsNumber===2&&Number.isSafeInteger(target)&&target!>0));
  if(!valid)return result;
  const finished=Boolean(state.inningsComplete)||wickets===10||legalBalls===120||(target!==null&&runs>=target);
  if(finished){
    result.estimateMethod='observed-result';
    if(inningsNumber===1)result.projectedScore=runs;
    else if(target!==null){
      // No false winner in an exact regulation tie; terminal outcomes from scoring only.
      result.winProbability=Number(runs>=target);
      result.tieProbability=Number(runs===target-1);
      result.bowlingWinProbability=Number(runs<target-1);
    }
    return result;
  }
  result.estimateMethod='historical-model';
  const x=modelFeatures(runs,wickets,legalBalls,target);
  if(inningsNumber===1)result.projectedScore=runs+Math.round(linearInference(x,artifact.models.projection));
  else{
    const probs=probabilities(x,artifact.models.win);
    result.winProbability=probs.win;result.bowlingWinProbability=probs.loss;result.tieProbability=probs.tie;
  }
  // Need positive evidence no legal or illegal delivery in the over yet, not merely x.0 overs.
  if(legalBalls%6===0&&120-legalBalls>=6&&state.overDeliveries===0&&state.currentOverRuns===0){
    const probs=probabilities(x,artifact.models.bucket);
    result.nextOverBuckets=(['0-5','6-10','11+'] as const).map(bucket=>({bucket,probability:probs[bucket]}));
  }
  return result;
}
export function mlModelInfo(){
  return {modelVersion:artifact.modelVersion,source:artifact.source,provenance:artifact.provenance,metrics:artifact.metrics,
    limitations:['Historical T20 international matches; not calibrated on fictional simulation or live feeds.','Statistical estimate, not guaranteed outcomes or betting advice.','Next-over probabilities condition on a complete six-legal-ball over; unavailable if the over has started.','Final scores and regulation outcomes are exact only after innings completion.']};
}
