import { describe, expect, it } from 'vitest';
import { battingStatus, snapshotQuestion } from './matchPresentation';
import type { Batting, InningsState } from './types';

const batter=(player:string,overrides:Partial<Batting>={}):Batting=>({player,runs:0,balls:0,fours:0,sixes:0,dismissed:false,...overrides});
describe('match presentation',()=>{
  it('distinguishes active scoreless batters from unused players and dismissed batters',()=>{
    const context={wickets:0,striker:'A',nonStriker:'B'};
    expect(battingStatus(batter('A'),0,context)).toBe('Not out');
    expect(battingStatus(batter('B'),1,context)).toBe('Not out');
    expect(battingStatus(batter('C'),2,context)).toBe('Yet to bat');
    expect(battingStatus(batter('A',{dismissed:true}),0,context)).toBe('Out');
  });
  it('handles zero-ball replacement even when historical summary omits active pair',()=>{
    const context={wickets:1};
    expect(battingStatus(batter('C'),2,context)).toBe('Not out');
    expect(battingStatus(batter('D'),3,context)).toBe('Yet to bat');
    expect(battingStatus(batter('K'),10,{wickets:10})).toBe('Not out');
  });
  const snapshot={batting:[batter('A',{runs:15}),batter('B',{runs:15}),batter('C')],bowling:[{player:'X',wickets:2},{player:'Y',wickets:2}],runRate:7.41} as InningsState;
  it('answers from known snapshot, retaining ties and avoiding made-up numbers',()=>{
    expect(snapshotQuestion('Who is the top scorer?',snapshot)).toBe('A, B · 15 runs in the current innings.');
    expect(snapshotQuestion('What is the current run rate?',snapshot)).toBe('Current innings run rate: 7.41 runs per over.');
    expect(snapshotQuestion('Who has the most wickets?',snapshot)).toBe('X, Y · 2 wickets in the current innings.');
    expect(snapshotQuestion('Who will win?',snapshot)).toBeNull();
    expect(snapshotQuestion('Who is the top scorer?',null)).toContain('not available');
  });
});
