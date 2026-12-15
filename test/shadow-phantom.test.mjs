import test from 'node:test';
import assert from 'node:assert/strict';
import { observePhantom, formatPhantomObservation } from '../src/core/phantom-observer.mjs';
import { transitionReflexBackoff } from '../src/core/reflex-backoff.mjs';
import { buildShadowThread } from '../src/core/shadow-thread.mjs';

const receipt=(status,seq,kind='tool')=>({kind,status,name:'inspect',seq,output:{reason:status==='failed'?'SAME_ERROR':null}});
test('phantom is deterministic, bounded and forecasts without claiming certainty',()=>{
 const input={receipts:Array.from({length:100},(_,i)=>receipt(i%3===0?'failed':'unknown',i)),noProgressStreak:4,elapsedMs:10000,remainingMs:1000,maxRunMs:12000,now:10000};
 const a=observePhantom(input),b=observePhantom(input);
 assert.deepEqual(a,b); assert.equal(a.observed.recentReceipts,12);
 assert.equal(a.forecast.certainty,'forecast_not_observation'); assert.equal(a.actionTaken,false);
 assert.match(formatPhantomObservation(a),/shadow only/i);
});
test('healthy work does not trigger throttle or cooldown',()=>{
 const state=observePhantom({receipts:[receipt('ok',1),receipt('ok',2)],progress:true,now:2000});
 assert.equal(state.pressure,0); assert.equal(state.reflex.mode,'normal');
});
test('unknown and not_run remain uncertainty, never success',()=>{
 const state=observePhantom({receipts:[receipt('unknown',1),receipt('not_run',2)],now:2000});
 assert.equal(state.observed.uncertain,2); assert.equal(state.hotpoints[0].id,'uncertain_outcomes');
});
test('reflex backoff uses cooldown then a single explicit probe outcome',()=>{
 let state=transitionReflexBackoff(null,{now:0,pressure:0.9});
 assert.equal(state.mode,'cooldown');
 state=transitionReflexBackoff(state,{now:state.cooldownMs+1,pressure:0.1});
 assert.equal(state.mode,'probe');
 state=transitionReflexBackoff(state,{now:state.enteredAt+1,pressure:0.1,probeOutcome:'healthy'});
 assert.equal(state.mode,'recovery');
});
test('shadow thread proposes bounded hypotheses but never grants authority',()=>{
 const phantom=observePhantom({receipts:[receipt('failed',1),receipt('unknown',2)],noProgressStreak:3,now:100});
 const thread=buildShadowThread({phantom,progressTransitions:[{transition:'STAGNATED'}]});
 assert.ok(thread.hypotheses.length<=3); assert.equal(thread.actionTaken,false);
 assert.equal(thread.executionAuthority,'none');
});
test('malformed phantom state is rejected by shadow thread',()=>{
 assert.throws(()=>buildShadowThread({phantom:{}}),/PHANTOM_REQUIRED/);
});

test('a newly observed healthy result lets the shadow probe recover without a synthetic probe call',()=>{
 let state=transitionReflexBackoff(null,{now:0,pressure:0.9});
 state=transitionReflexBackoff(state,{now:state.cooldownMs+1,pressure:0.1});
 assert.equal(state.mode,'probe');
 state=transitionReflexBackoff(state,{now:state.enteredAt+1,pressure:0.1,progress:true});
 assert.equal(state.mode,'recovery');
});
