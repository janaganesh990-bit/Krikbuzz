import { describe,expect,it } from 'vitest';
import {answerEvidence} from '../server/src/evidence.js';
import {initialState,applyBall} from '../server/src/scoring.js';
describe('grounded answer evidence',()=>{
  it('does not invent evidence for unsupported questions',()=>{expect(answerEvidence('unsupported',initialState(),0,null)).toBeNull()});
  it('shows exact recorded facts and sequence',()=>{
    const s=applyBall(initialState(),{runs:4,batRuns:4,extras:0,extraType:null,legal:true,wicket:false}).state;
    const e=answerEvidence('top_scorer',s,1,null);
    expect(e).toMatchObject({cycle:1,inningsNumber:1,asOfSeq:1,facts:[{label:'Arjun Raman',value:'4 runs · 1 balls'}]});
  });
  it('includes the previous over range, not current over guesses',()=>{
    const e=answerEvidence('previous_over',initialState(),12,{over:1,runs:7,deliveries:7,wickets:1,firstSeq:1,lastSeq:7});
    expect(e?.range).toEqual({firstSeq:1,lastSeq:7});expect(e?.facts.find(f=>f.label==='Runs')?.value).toBe('7');
  });
  it('keeps empty innings evidence empty',()=>{expect(answerEvidence('top_scorer',initialState(),0,null)?.facts).toEqual([])});
});
