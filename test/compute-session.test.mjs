import test from 'node:test';
import assert from 'node:assert/strict';
import { createComputeSession, transitionComputeSession as step } from '../src/core/compute-session.mjs';
const hash = 'a'.repeat(64);
const start = () => createComputeSession({sessionId:'session-1',projectId:'game-1',artifactSha256:hash,mode:'game',now:0,maxDurationMs:100});
const ready = () => step(start(),{type:'ready',artifactSha256:hash},1);
test('artifact mismatch cannot activate session',()=>assert.throws(()=>step(start(),{type:'ready',artifactSha256:'b'.repeat(64)},1),/COMPUTE_READY_INVALID/));
test('exclusive control handover rejects stale and duplicate input',()=>{
 let s=step(ready(),{type:'handover',controller:'agent'},2);
 const input={type:'input',controller:'agent',epoch:s.epoch,sequence:1};
 s=step(s,input,3);
 assert.throws(()=>step(s,input,4),/COMPUTE_INPUT_SEQUENCE/);
 s=step(s,{type:'handover',controller:'owner'},4);
 assert.throws(()=>step(s,input,5),/COMPUTE_STALE_LEASE/);
 assert.equal(step(s,{type:'input',controller:'owner',epoch:s.epoch,sequence:1},5).sequence,1);
});
test('hard expiration revokes control and cannot restart',()=>{
 const s=step(ready(),{type:'handover',controller:'owner'},2);
 const stopped=step(s,{type:'input',controller:'owner',epoch:s.epoch,sequence:1},100);
 assert.equal(stopped.status,'stopped');
 assert.equal(stopped.controller,null);
 assert.deepEqual(step(stopped,{type:'handover',controller:'agent'},101),stopped);
});
test('invalid duration and backwards clock fail closed',()=>{
 assert.throws(()=>createComputeSession({sessionId:'s',projectId:'p',artifactSha256:hash,mode:'game',now:0,maxDurationMs:Infinity}),/COMPUTE_BUDGET_INVALID/);
 assert.throws(()=>step(ready(),{type:'stop'},0),/COMPUTE_CLOCK_INVALID/);
});
