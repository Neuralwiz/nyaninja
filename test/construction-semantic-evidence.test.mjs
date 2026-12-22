import test from 'node:test';
import assert from 'node:assert/strict';
import {constructionState,constructionFinishGuard} from '../src/core/construction-finish-guard.mjs';
test('failed inspection cannot satisfy model delivery guard',()=>{
 const assetId='candidate-test',sha256='a'.repeat(64);
 const rows=[{kind:'tool',status:'ok',name:'chat_asset_compile_graph',output:{status:'candidate_stored',chatAsset:{assetId,sha256}}},{kind:'tool',status:'ok',name:'chat_asset_inspect',output:{status:'failed',assetId,sha256}}];
 assert.equal(constructionState(rows).inspection,null);
 assert.equal(constructionFinishGuard(rows,{goal:'skapa och inspektera en 3d-modell',available:true}).reason,'MODEL_INSPECTION_INCOMPLETE');
});
