import test from 'node:test';
import assert from 'node:assert/strict';
import {sealAgentCheckpoint,verifyAgentCheckpoint,AGENT_CHECKPOINT_ENVELOPE_SCHEMA} from '../src/core/checkpoint-integrity.mjs';

const checkpoint=(overrides={})=>({
 schema:'nyaninja/agent-checkpoint/v1',
 runId:'run-1',
 goalDigest:'a'.repeat(64),
 sequence:3,
 nextStep:4,
 messages:[{role:'assistant',content:'continue'}],
 progress:{schema:'nyaninja/progress-ledger/v1',actions:[],outcomes:[]},
 ...overrides
});

test('checkpoint envelope verifies and is independent of object key insertion order',()=>{
 const first=sealAgentCheckpoint(checkpoint());
 const second=sealAgentCheckpoint({sequence:3,goalDigest:'a'.repeat(64),runId:'run-1',schema:'nyaninja/agent-checkpoint/v1',nextStep:4,messages:[{content:'continue',role:'assistant'}],progress:{outcomes:[],actions:[],schema:'nyaninja/progress-ledger/v1'}});
 assert.equal(first.schema,AGENT_CHECKPOINT_ENVELOPE_SCHEMA);
 assert.equal(first.digest,second.digest);
 assert.equal(verifyAgentCheckpoint(first,{runId:'run-1',goalDigest:'a'.repeat(64)}).ok,true);
});

test('checkpoint mutation after sealing is detected before restoration',()=>{
 const envelope=sealAgentCheckpoint(checkpoint());
 envelope.checkpoint.messages[0].content='tampered';
 assert.deepEqual(verifyAgentCheckpoint(envelope,{runId:'run-1'}),{ok:false,reason:'DIGEST_MISMATCH'});
});

test('checkpoint identity is bound to the requested run and goal',()=>{
 const envelope=sealAgentCheckpoint(checkpoint());
 assert.equal(verifyAgentCheckpoint(envelope,{runId:'other'}).reason,'RUN_ID_MISMATCH');
 assert.equal(verifyAgentCheckpoint(envelope,{goalDigest:'b'.repeat(64)}).reason,'GOAL_DIGEST_MISMATCH');
});

test('checkpoint sequence cannot roll back behind a persisted sequence floor',()=>{
 const envelope=sealAgentCheckpoint(checkpoint({sequence:8}));
 assert.equal(verifyAgentCheckpoint(envelope,{minimumSequenceExclusive:8}).reason,'SEQUENCE_ROLLBACK');
 assert.equal(verifyAgentCheckpoint(envelope,{minimumSequenceExclusive:7}).ok,true);
});

test('invalid envelopes and non-JSON-safe checkpoint values fail closed',()=>{
 assert.equal(verifyAgentCheckpoint(null).reason,'ENVELOPE_INVALID');
 assert.equal(verifyAgentCheckpoint({schema:'old',digest:'a'.repeat(64),checkpoint:{}}).reason,'ENVELOPE_SCHEMA_INVALID');
 assert.throws(()=>sealAgentCheckpoint(checkpoint({extra:undefined})),/UNDEFINED_VALUE/);
 const circular=checkpoint();circular.self=circular;
 assert.throws(()=>sealAgentCheckpoint(circular),/CIRCULAR_VALUE/);
});
