import { describe,it,expect } from 'vitest';
import {initialState,applyBall,advanceInnings,oversDisplay,rate,randomOutcome} from '../server/src/scoring.js';
import { hashPassword,verifyPassword,issueToken,verifyToken } from '../server/src/auth.js';

const legal=(runs=0,wicket=false)=>({runs,batRuns:runs,extras:0,extraType:null,legal:true,wicket});
const wide={runs:1,batRuns:0,extras:1,extraType:'wide' as const,legal:false,wicket:false};
const noBall={runs:3,batRuns:2,extras:1,extraType:'no-ball' as const,legal:false,wicket:false};
describe('cricket scoring',()=>{
 it('tracks wides and no-balls without counting them as legal deliveries',()=>{
   let state=initialState(), last:any;
   for(const delivery of [legal(1),legal(4),wide,legal(),legal(6),legal(0,true),noBall,legal(1)]){
      last=applyBall(state,delivery);state=last.state;
   }
   expect(state.runs).toBe(16);expect(state.wickets).toBe(1);expect(state.legalBalls).toBe(6);
   expect(state.overs).toBe('1.0');expect(state.extras).toBe(2);expect(state.runRate).toBe(16);
   expect(last.overComplete).toBe(true);expect(last.overRuns).toBe(16);expect(state.currentOver).toBe(2);
   expect(state.batting.reduce((n,p)=>n+p.runs,0)).toBe(14);
   expect(state.bowling.reduce((n,p)=>n+p.runs,0)).toBe(16);
 });
 it('rotates strike for odd runs and after overs',()=>{
   let state=initialState();
   const first=state.striker,second=state.nonStriker;
   state=applyBall(state,legal(1)).state;
   expect(state.striker).toBe(second);
   for(let i=0;i<5;i++)state=applyBall(state,legal()).state;
   expect(state.striker).toBe(first);expect(state.bowler).toBe(state.bowling[1].player);
 });
 it('prevents bowled wicket from free hit until next legal ball',()=>{
   const state=applyBall(initialState(),noBall).state;
   expect(state.freeHit).toBe(true);
   expect(()=>applyBall(state,legal(0,true))).toThrow();
   expect(randomOutcome(state,()=>.08).wicket).toBe(false);
   expect(applyBall(state,legal()).state.freeHit).toBe(false);
 });
 it('voids incomplete over when innings ends all out and advances monotonic innings',()=>{
   let state=initialState(),last:any;
   for(let i=0;i<10;i++){last=applyBall(state,legal(0,true));state=last.state;}
   expect(last.voidOver).toBe(true);expect(state.inningsComplete).toBe(true);expect(state.wickets).toBe(10);
   const second=advanceInnings(state);expect(second.innings).toBe(2);expect(second.target).toBe(1);
   const chase=applyBall(second,legal(1)).state;expect(chase.inningsComplete).toBe(true);expect(chase.matchResult).toMatch(/won by 10 wickets/);
   expect(advanceInnings(chase).innings).toBe(3);expect(advanceInnings(chase).cycle).toBe(2);
 });
 it('ends an innings after exactly 120 legal deliveries',()=>{
   let state=initialState();for(let i=0;i<120;i++)state=applyBall(state,legal(1)).state;
   expect(state.inningsComplete).toBe(true);expect(state.overs).toBe('20.0');expect(state.runs).toBe(120);
 });
 it('uses six-ball display and avoids division by zero',()=>{
   expect(oversDisplay(11)).toBe('1.5');expect(oversDisplay(12)).toBe('2.0');expect(rate(5,0)).toBe(0);expect(rate(10,3)).toBe(20);
 });
});
describe('authentication',()=>{
 it('uses randomized password hashes and verifies credentials',async()=>{
   const a=await hashPassword('test-password');const b=await hashPassword('test-password');
   expect(a).not.toBe(b);expect(await verifyPassword('test-password',a)).toBe(true);expect(await verifyPassword('bad-password',a)).toBe(false);
 },10000);
 it('issues and verifies signed JWTs and rejects signature tampering',()=>{
   const token=issueToken({id:'id',email:'a@example.com',name:'A',role:'fan'});expect(verifyToken(token)).toBe('id');
   const [head,body,sig]=token.split('.');expect(verifyToken([head,body,(sig.startsWith('A')?'B':'A')+sig.slice(1)].join('.'))).toBe(null);
 });
});
