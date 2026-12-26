import {describe,expect,it} from 'vitest';
import {simulationMatchIds} from '../server/src/core.js';
describe('simulation match configuration',()=>{
  it('keeps demo enabled by default and deduplicates configured ids',()=>{
    expect(simulationMatchIds('')).toEqual(['demo']);
    expect(simulationMatchIds(' match-b, demo,match-a,match-b ')).toEqual(['demo','match-b','match-a']);
  });
  it('rejects invalid or excessive matches before seeding',()=>{
    expect(()=>simulationMatchIds('A')).toThrow();
    expect(()=>simulationMatchIds('bad/id')).toThrow();
    expect(()=>simulationMatchIds('a,b,c')).toThrow();
  });
});
