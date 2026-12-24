import { describe, expect, it } from 'vitest';
import { compactBall } from '../server/src/compact';
import { advanceInnings, applyBall, initialState, type BallOutcome, type State } from '../server/src/scoring';
import { BallReplayBuffer, decodeBall, MAX_PENDING_DELIVERIES, patchBallCommentary } from '../web/src/liveProtocol';
import type { Ball } from '../web/src/types';

const dot:BallOutcome={runs:0,batRuns:0,extras:0,legal:true,wicket:false,extraType:null};
const four:BallOutcome={runs:4,batRuns:4,extras:0,legal:true,wicket:false,extraType:null};
const noBall:BallOutcome={runs:2,batRuns:1,extras:1,legal:false,wicket:false,extraType:'no-ball'};
const wide:BallOutcome={runs:1,batRuns:0,extras:1,legal:false,wicket:false,extraType:'wide'};
const out:BallOutcome={runs:0,batRuns:0,extras:0,legal:true,wicket:true,extraType:null};

function delivery(previous:State,seq:number,outcome:BallOutcome=dot) {
  const {state,batter,bowler,over,ballNumber}=applyBall(advanceInnings(previous),outcome);
  const ball={
    type:'ball' as const,matchId:'demo',seq,innings:state.innings,over,ballNumber,legal:outcome.legal,legalBalls:state.legalBalls,
    runs:outcome.runs,batRuns:outcome.batRuns,extras:outcome.extras,extraType:outcome.extraType,wicket:outcome.wicket,
    batter,bowler,score:{runs:state.runs,wickets:state.wickets,overs:state.overs,runRate:state.runRate,legalBalls:state.legalBalls},
    state,commentary:'Demo delivery',commentarySource:'fallback',createdAt:new Date(seq*2500).toISOString()
  };
  return ball;
}
const wire=(value:unknown)=>JSON.parse(JSON.stringify(value));
const legacy=(ball:ReturnType<typeof delivery>)=>wire(ball) as Ball;

describe('frontend compact live event protocol',()=>{
  it('reconstructs the server encoder across legal/illegal deliveries, wickets and innings transitions',()=>{
    let state=initialState();
    let previous:ReturnType<typeof delivery>|undefined;
    const replay=new BallReplayBuffer(0,'demo');
    let compactBytes=0,fullBytes=0,compactCount=0,fullCount=0;
    for(let seq=1;seq<=400;seq++){
      // Wickets and boundaries speed up innings transitions. A wicket cannot
      // follow a no-ball while the free hit remains active.
      const currentState=advanceInnings(state);
      const outcome=seq%11===0?noBall:seq%13===0?wide:seq%9===0&&!currentState.freeHit?out:seq%3===0?four:dot;
      const ball=delivery(state,seq,outcome);
      const compact=compactBall(previous,ball);
      const frame=wire(compact||ball);
      const received=replay.ingest([frame],seq);
      expect(received.invalid).toBe(false);
      expect(received.gap).toBe(false);
      expect(received.frames).toEqual([{ball:legacy(ball),receivedAt:seq}]);
      expect(replay.cursor).toBe(seq);
      if(compact){compactCount++;compactBytes+=JSON.stringify(frame).length;fullBytes+=JSON.stringify(ball).length;}
      else fullCount++;
      if(previous&&previous.state.innings!==ball.state.innings)expect(compact).toBeNull();
      state=ball.state;previous=ball;
    }
    expect(compactCount).toBeGreaterThan(350);
    expect(fullCount).toBeGreaterThan(2);
    expect(compactBytes/fullBytes).toBeLessThan(.3);
  });
  it('shares unchanged rows and never mutates previous snapshots',()=>{
    const first=delivery(initialState(),1,dot);
    const second=delivery(first.state,2,four);
    const before=legacy(first);
    const reconstructed=decodeBall(wire(compactBall(first,second)),before);
    expect(reconstructed).toEqual(legacy(second));
    expect(reconstructed?.state.teams).toBe(before.state.teams);
    expect(reconstructed?.state.batting[5]).toBe(before.state.batting[5]);
    expect(before).toEqual(legacy(first));
  });
  it('requires an exact base sequence and full first frame after a fresh snapshot',()=>{
    const one=delivery(initialState(),10);
    const two=delivery(one.state,11,four);
    const delta=wire(compactBall(one,two));
    expect(decodeBall(delta,null)).toBeNull();
    expect(decodeBall({...delta,baseSeq:7},legacy(one))).toBeNull();
    expect(decodeBall({...delta,seq:12},legacy(one))).toBeNull();
    expect(decodeBall({...delta,matchId:'other'},legacy(one))).toBeNull();
    const buffer=new BallReplayBuffer(9,'demo');
    expect(buffer.ingest([wire(one)]).frames).toHaveLength(1);
    expect(buffer.ingest([delta]).frames[0].ball).toEqual(legacy(two));
  });
  it('buffers out-of-order deltas until REST supplies the missing full delivery',()=>{
    const one=delivery(initialState(),1);
    const two=delivery(one.state,2,four);
    const three=delivery(two.state,3,wide);
    const buffer=new BallReplayBuffer(0,'demo');
    expect(buffer.ingest([wire(one)]).frames).toHaveLength(1);
    const gap=buffer.ingest([wire(compactBall(two,three))],50);
    expect(gap.gap).toBe(true);expect(gap.frames).toEqual([]);expect(buffer.cursor).toBe(1);
    buffer.addCommentary(3,{commentary:'Updated.',commentarySource:'groq'});
    const rest=buffer.ingest([wire(two),wire(three)]);
    expect(rest.invalid).toBe(false);expect(rest.gap).toBe(false);
    expect(rest.frames.map(f=>f.ball.seq)).toEqual([2,3]);
    expect(rest.frames[1].ball.commentary).toBe('Updated.');
    expect(rest.frames[1].receivedAt).toBe(50);
    expect(buffer.ingest([wire(two),wire(three)]).frames).toEqual([]);
    expect(buffer.cursor).toBe(3);
  });
  it('rejects malformed, invalid or unexpected patches without advancing the cursor and allows full fallback',()=>{
    const one=delivery(initialState(),1);
    const two=delivery(one.state,2,four);
    const delta=wire(compactBall(one,two));
    const invalid=[
      {...delta,statePatch:{set:{runs:'invalid'}}},
      {...delta,statePatch:{set:{},rows:{batting:[[50,{runs:9}]]}}},
      {...delta,statePatch:{set:{},rows:{batting:[[0,{player:'Different player'}]]}}},
      {...delta,statePatch: JSON.parse('{"set":{"__proto__":{"polluted":true}}}')},
      {...delta,statePatch:{set:{},rows:{unrecognized:[[0,{runs:5}]]}}}
    ];
    const buffer=new BallReplayBuffer(0,'demo');
    buffer.ingest([wire(one)]);
    for(const bad of invalid){
      expect(buffer.ingest([bad]).invalid).toBe(true);
      expect(buffer.cursor).toBe(1);
    }
    expect(buffer.ingest([wire(two)]).frames[0].ball).toEqual(legacy(two));
    expect(buffer.cursor).toBe(2);
    expect(({} as Record<string,unknown>).polluted).toBeUndefined();
  });
  it('bounds unresolved delivery backlog and ignores duplicate commentary updates',()=>{
    const one=delivery(initialState(),1);
    const buffer=new BallReplayBuffer(0,'demo');
    const backlog=Array.from({length:MAX_PENDING_DELIVERIES+1},(_,i)=>({...one,seq:i+2}));
    expect(buffer.ingest(backlog).overflow).toBe(true);
    expect(buffer.cursor).toBe(0);expect(buffer.hasGap).toBe(false);
    const balls=[legacy(one)];
    expect(patchBallCommentary(balls,10,{commentary:'Unknown.'})).toBe(balls);
    expect(patchBallCommentary(balls,1,{commentary:'Demo delivery',commentarySource:'fallback'})).toBe(balls);
    const patch=patchBallCommentary(balls,1,{commentary:'Updated.',commentarySource:'groq'});
    expect(patch[0].commentarySource).toBe('groq');
    expect(balls[0].commentarySource).toBe('fallback');
  });
});
