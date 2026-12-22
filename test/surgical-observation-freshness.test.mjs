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
