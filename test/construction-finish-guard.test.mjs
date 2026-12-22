import test from 'node:test';
import assert from 'node:assert/strict';
import { constructionFinishGuard, constructionState, constructionFeedback } from '../src/core/construction-finish-guard.mjs';
const options = {goal:'Skapa en interaktiv 3D-modell med gånganimation',available:true};
test('model delivery requires a stored candidate, not a promise or failed tool',()=>{
  assert.equal(constructionFinishGuard([],options).reason,'MODEL_DELIVERY_INCOMPLETE');
  const row = {kind:'tool',name:'chat_asset_compile_graph',status:'ok',output:{status:'not_run',continueMission:true}};
  assert.ok(constructionFinishGuard([row],options));
  assert.ok(constructionFinishGuard([{...row,output:{status:'candidate_stored'}}],options));
  assert.equal(constructionFinishGuard([{...row,output:{status:'candidate_stored',chatAsset:{assetId:'candidate-1',sha256:'a'.repeat(64)}}}],options),null);
  assert.equal(constructionFinishGuard([],{goal:'Simulera ett fysikexperiment',available:true}),null);
  assert.equal(constructionFinishGuard([],{goal:'Hur skapar man en modell?',available:true}),null);
});

test('inspection evidence is revision-bound and cannot prove visual or physical quality',()=>{
  const opts={...options,goal:options.goal+' och inspektera resultatet'};
  const candidate=(id,hash)=>({kind:'tool',name:'chat_asset_compile_graph',status:'ok',output:{status:'candidate_stored',chatAsset:{assetId:id,sha256:hash}}});
  const a=candidate('a','a'.repeat(64)), b=candidate('b','b'.repeat(64));
  const inspection={kind:'tool',name:'chat_asset_inspect',status:'ok',output:{assetId:'a',sha256:'a'.repeat(64)}};
  assert.equal(constructionFinishGuard([a],opts).reason,'MODEL_INSPECTION_INCOMPLETE');
  assert.equal(constructionFinishGuard([a,inspection],opts),null);
  assert.equal(constructionFinishGuard([a,inspection,b],opts).reason,'MODEL_INSPECTION_INCOMPLETE');
  assert.equal(constructionState([a,inspection,b]).inspection,null);
  assert.equal(constructionState([a,inspection]).physicalValidity,'not_verified');
});

test('construction feedback distinguishes failed transport from stored revision and preserves uncertainty',()=>{
  const failed={kind:'tool',name:'chat_asset_compile_graph',status:'ok',output:{status:'not_run',reason:'ASSET_GRAPH_INVALID',diagnostic:'joint hierarchy'}};
  const feedback=constructionFeedback([failed],options.goal);
  assert.equal(feedback.next,'resolve_diagnostic_or_change_method');
  assert.equal(feedback.lastFailure.diagnostic,'joint hierarchy');
  assert.equal(feedback.candidate,null);
  const stored={kind:'tool',name:'chat_asset_compile_graph',status:'ok',output:{status:'candidate_stored',chatAsset:{assetId:'a',sha256:'a'.repeat(64)}}};
  const next=constructionFeedback([failed,stored],options.goal);
  assert.equal(next.next,'inspect_current_revision');
  assert.equal(next.lastFailure,null);
  assert.equal(next.visualQuality,'not_verified');
  assert.equal(constructionFeedback([], 'Simulera ett fysikexperiment'),null);
});

test('tool hints respect registered capabilities and repeated failures',()=>{
  const failed={kind:'tool',name:'chat_asset_compile_graph',status:'ok',output:{status:'not_run',reason:'ASSET_GRAPH_INVALID'}};
  const available=['chat_asset_compile_graph','engine_runtime_probe'];
  const first=constructionFeedback([failed],options.goal,available);
  assert.deepEqual(first.toolHints,['chat_asset_compile_graph']);
  const repeated=constructionFeedback([failed,failed],options.goal,available);
  assert.equal(repeated.repeatedFailure,true);
  assert.equal(repeated.next,'change_method_or_resolve_missing_prerequisite');
  assert.deepEqual(repeated.toolHints,['engine_runtime_probe']);
  assert.deepEqual(constructionFeedback([failed,failed],options.goal,[]).toolHints,[]);
});
