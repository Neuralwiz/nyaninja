import test from 'node:test';
import assert from 'node:assert/strict';
import {canonicalJson,createChangeCapsule,sha256,verifyChangeCapsule} from '../src/repair/change-capsule.mjs';
const base=()=>({runId:'capsule-canonical-test',baseline:{sourceSha256:sha256('baseline'),files:[]},evaluator:{id:'frozen-evaluator',sha256:sha256('evaluator')}});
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
 const capsule=createChangeCapsule(base());
 assert.equal(verifyChangeCapsule(capsule),true);
 assert.equal(verifyChangeCapsule({...capsule,runId:'tampered'}),false);
 assert.equal(verifyChangeCapsule({...capsule,schema:'nyaninja/change-capsule/v999'}),false);
 assert.equal(verifyChangeCapsule({...capsule,extra:undefined}),false);
 assert.equal(verifyChangeCapsule(null),false);
 assert.throws(()=>createChangeCapsule({...base(),environment:{unsupported:undefined}}),/CHANGE_CAPSULE_CANONICAL_VALUE_INVALID/);
});
