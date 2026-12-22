import test from 'node:test';
import assert from 'node:assert/strict';
import { composeObservationWorkingSet } from '../src/core/investigation-target.mjs';

const path = 'src/cause.mjs';
const read = (id, hash) => ({id,kind:'tool',status:'ok',name:'workspace_read_file',output:{path,content:'source',sha256:hash.repeat(64)}});
const write = {id:'write',kind:'tool',status:'ok',name:'workspace_write_file',input:{path}};
test('a fresh post-patch read replaces stale evidence',()=>{
 const state=composeObservationWorkingSet({receipts:[read('before','a'),write,read('after','b')]});
 assert.equal(state.retained.find(x=>x.path===path)?.receiptId,'after');
 assert.ok(state.invalidated.some(x=>x.receiptId==='before'));
 assert.ok(!state.knowledgeGaps.includes('stale_observations_need_reread'));
});
test('unrelated later receipt cannot satisfy post-write verification',()=>{
 const state=composeObservationWorkingSet({receipts:[write,{kind:'tool',name:'workspace_search',status:'ok',output:{matches:[]}}]});
 assert.ok(state.knowledgeGaps.includes('check_missing_after_write'));
});
test('actual later check is recognized without sequence numbers',()=>{
 const state=composeObservationWorkingSet({receipts:[write,{kind:'tool',name:'run_tests',status:'ok',output:{exitCode:0}}]});
 assert.ok(!state.knowledgeGaps.includes('check_missing_after_write'));
});

test('a mutation without a replacement read still requires observation',()=>{
 const state=composeObservationWorkingSet({receipts:[read('before','a'),write]});
 assert.ok(state.knowledgeGaps.includes('stale_observations_need_reread'));
});

test('failed check exposes bounded source locations, not proof',()=>{
 const failure={kind:'tool',name:'run_tests',status:'ok',output:{exitCode:1,stderr:'Error: broken\n at normalize (src/cause.mjs:42:7)\n at dep (node_modules/pkg/index.js:2:1)'}};
 const state=composeObservationWorkingSet({receipts:[failure]});
 assert.deepEqual(state.failureFrames,[{path:'src/cause.mjs',line:42,column:7}]);
 assert.equal(state.authority.claimsSuccess,false);
 const passed={kind:'tool',name:'run_tests',status:'ok',output:{exitCode:0}};
 assert.deepEqual(composeObservationWorkingSet({receipts:[failure,passed]}).failureFrames,[]);
});
