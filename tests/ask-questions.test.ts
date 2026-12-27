import {afterEach,describe,expect,it,vi} from 'vitest';
import {ASK_QUESTIONS,availableQuestions} from '../shared/ask-questions.js';
import {answerFromFacts,unknownAnswer} from '../shared/ask-facts.js';
import {classifyQuestion} from '../server/src/ai.js';
import {initialState,applyBall} from '../server/src/scoring.js';
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals()});
describe('shared Ask question catalogue',()=>{
  it('answers each displayed prompt even if Groq would return the wrong intent',async()=>{
    vi.stubEnv('GROQ_API_KEY','fixture');
    const fetch=vi.fn().mockResolvedValue(new Response(JSON.stringify({choices:[{message:{content:'{"intent":"unsupported"}'}}]})));
    vi.stubGlobal('fetch',fetch);
    const budget:any={reserve:vi.fn()};
    for(const q of ASK_QUESTIONS)expect(await classifyQuestion(q.question,budget)).toEqual({intent:q.intent,source:'deterministic'});
    expect(fetch).not.toHaveBeenCalled();expect(budget.reserve).not.toHaveBeenCalled();
  });
  it('calculates facts from legal deliveries and batting records, not invented numbers',()=>{
    let s=initialState();
    s=applyBall(s,{runs:1,batRuns:0,extras:1,extraType:'wide',legal:false,wicket:false}).state;
    s=applyBall(s,{runs:6,batRuns:6,extras:0,extraType:null,legal:true,wicket:false}).state;
    expect(answerFromFacts('balls_remaining',s,null)).toContain('119 legal deliveries');
    expect(answerFromFacts('sixes',s,null)).toContain('1 six');
    expect(answerFromFacts('run_rate',s,null)).toContain('42.00');
    expect(answerFromFacts('current_over',s,null)).toContain('7 runs');
    expect(answerFromFacts('unsupported',s,null)).toBe(unknownAnswer);
    expect(availableQuestions(s,true).some(x=>x.intent==='previous_over')).toBe(false);
    expect(availableQuestions(s,true).some(x=>x.group==='Chase')).toBe(false);
  });
});
