import test from 'node:test';
import assert from 'node:assert/strict';
import { constructionFinishGuard } from '../src/core/construction-finish-guard.mjs';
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
