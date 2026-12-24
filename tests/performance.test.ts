import {describe,it,expect} from 'vitest';
import {recordCount,recordTiming,perfSnapshot} from '../server/src/performance';
describe('bounded realtime instrumentation',()=>{
 it('records timing percentiles and retains only the bounded window',()=>{
   for(let i=1;i<=600;i++)recordTiming('test_timing',i);
   const s=perfSnapshot().timings.test_timing;
   expect(s.count).toBe(600);expect(s.window).toBe(512);expect(s.max).toBe(600);expect(s.p95).toBe(575);
 });
 it('rejects invalid values and increments counters',()=>{
   recordTiming('invalid_timing',-1);recordCount('test_count',2);recordCount('test_count');
   expect(perfSnapshot().timings.invalid_timing).toBeUndefined();expect(perfSnapshot().counters.test_count).toBe(3);
 });
});
