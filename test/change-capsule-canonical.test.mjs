import test from 'node:test';
import assert from 'node:assert/strict';
import {CHANGE_CAPSULE_SCHEMA,CHANGE_CAPSULE_SCHEMA_V1,canonicalJson,createChangeCapsule,sha256,verifyChangeCapsule} from '../src/repair/change-capsule.mjs';
const base=()=>({runId:'capsule-canonical-test',baseline:{sourceSha256:sha256('baseline'),files:[]},evaluator:{id:'frozen-evaluator',sha256:sha256('evaluator')}});
test('v2 verification rejects malformed failure evidence even when its digest is recomputed',()=>{
 const capsule=createChangeCapsule({...base(),failureEvidence:{source:'gameplay',artifactDigest:sha256('failed-build'),mechanics:[{mechanic:'combat',status:'failed'}]}});
 const forgedBody={...capsule,failureEvidence:{source:'gameplay',artifactDigest:'not-a-sha256',mechanics:[{mechanic:'combat',status:'failed'}]}};
 delete forgedBody.capsuleSha256;
 const forged={...forgedBody,capsuleSha256:sha256(canonicalJson(forgedBody))};
 assert.equal(verifyChangeCapsule(forged),false,'a valid digest cannot make malformed evidence structurally valid');
 const invalidMechanic={...capsule,failureEvidence:{...capsule.failureEvidence,mechanics:[{mechanic:'filesystem_write',status:'failed'}]}};
 delete invalidMechanic.capsuleSha256;
 invalidMechanic.capsuleSha256=sha256(canonicalJson(invalidMechanic));
 assert.equal(verifyChangeCapsule(invalidMechanic),false);
});
test('canonical JSON is deterministic, sorted and normalizes negative zero',()=>{
 assert.equal(canonicalJson({z:1,a:{y:2,x:3},negativeZero:-0}), '{"a":{"x":3,"y":2},"negativeZero":0,"z":1}');
 assert.equal(canonicalJson([true,null,'text',1]),'[true,null,"text",1]');
});
test('canonical JSON rejects values JSON serialization would silently omit or distort',()=>{
 const cycle={};cycle.self=cycle;
 const accessor={};Object.defineProperty(accessor,'secret',{enumerable:true,get(){throw new Error('must not execute');}});
 const sparse=[];sparse.length=1;
 for(const value of [undefined,()=>{},Symbol('x'),1n,NaN,Infinity,new Date(),new Map(),cycle,accessor,sparse]){
  assert.throws(()=>canonicalJson(value),/CHANGE_CAPSULE_CANONICAL_/);
 }
 assert.throws(()=>canonicalJson({value:undefined}),/CHANGE_CAPSULE_CANONICAL_VALUE_INVALID/);
 assert.throws(()=>canonicalJson({[Symbol('hidden')]:true}),/CHANGE_CAPSULE_CANONICAL_SYMBOL_KEY/);
 const hidden={};Object.defineProperty(hidden,'secret',{value:'not-digested',enumerable:false});
 assert.throws(()=>canonicalJson(hidden),/CHANGE_CAPSULE_CANONICAL_ACCESSOR/);
});
test('capsule digest verifies canonical body and fails closed on tampering or malformed values',()=>{
 const capsule=createChangeCapsule({...base(),failureEvidence:{source:'gameplay',artifactDigest:sha256('failed-build'),mechanics:[{mechanic:'combat',status:'failed'}]}});
 assert.equal(capsule.failureEvidence.artifactDigest,sha256('failed-build'));
 assert.equal(verifyChangeCapsule(capsule),true);
 assert.throws(()=>createChangeCapsule({...base(),failureEvidence:{source:'gameplay',artifactDigest:'bad',mechanics:[]}}),/CHANGE_CAPSULE_FAILURE_EVIDENCE_INVALID/);
 assert.equal(verifyChangeCapsule(capsule),true);
 assert.equal(capsule.schema,CHANGE_CAPSULE_SCHEMA);
 assert.equal(capsule.integrity.algorithm,'sha256');
 assert.equal(capsule.verification.independent,false);
 assert.equal(capsule.verification.status,'not_run');
 assert.equal(capsule.lineage.attemptCount,0);
 assert.equal(verifyChangeCapsule({...capsule,runId:'tampered'}),false);
 assert.equal(verifyChangeCapsule({...capsule,failureEvidence:{...capsule.failureEvidence,artifactDigest:sha256('other-build')}}),false);
 assert.equal(verifyChangeCapsule({...capsule,schema:'nyaninja/change-capsule/v999'}),false);
 assert.equal(verifyChangeCapsule({...capsule,extra:undefined}),false);
 assert.equal(verifyChangeCapsule(null),false);
 let getterCalled=false;
 const payload={};Object.defineProperty(payload,'runId',{enumerable:true,get(){getterCalled=true;return 'getter-run';}});
 assert.throws(()=>createChangeCapsule(payload),/CHANGE_CAPSULE_CANONICAL_ACCESSOR/);
 assert.equal(getterCalled,false);
 const accessorCapsule={...capsule};
 Object.defineProperty(accessorCapsule,'schema',{enumerable:true,get(){getterCalled=true;return CHANGE_CAPSULE_SCHEMA;}});
 assert.equal(verifyChangeCapsule(accessorCapsule),false);
 assert.equal(getterCalled,false);
 const legacyBody={
  schema:CHANGE_CAPSULE_SCHEMA_V1,createdAt:'2026-12-04T00:00:00.000Z',runId:'legacy-v1',
  repository:null,baseline:{sourceSha256:sha256('baseline'),files:[]},hypotheses:[],candidates:[],
  evaluator:{id:'legacy',sha256:sha256('evaluator')},environment:{},decision:{status:'not_run'},
  promotion:{status:'not_run'},rollback:{status:'not_run'},verificationLearning:{status:'not_run'}
 };
 const legacy={...legacyBody,capsuleSha256:sha256(canonicalJson(legacyBody))};
 assert.equal(verifyChangeCapsule(legacy),true,'v1 capsules remain verifiable during migration');
 assert.throws(()=>createChangeCapsule({...base(),environment:{unsupported:undefined}}),/CHANGE_CAPSULE_CANONICAL_VALUE_INVALID/);
});
