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

test('historical and cross-repository receipts cannot override pinned source identity', () => {
 const repository = 'Neuralwiz/nyaninja';
 const sourceCommitSha = 'a'.repeat(40);
 const receipt = (id, repo, commitSha) => ({id,kind:'tool',status:'ok',name:'github_inspect_public_source',output:{repository:repo,commitSha,path,content:'source',sourceRead:true}});
 const state = composeObservationWorkingSet({repository,sourceCommitSha,receipts:[
   receipt('current',repository,sourceCommitSha),
   receipt('old',repository,'b'.repeat(40)),
   receipt('external','Neuralwiz/Ninja','c'.repeat(40))
 ]});
 assert.equal(state.identity.repository,repository);
 assert.equal(state.identity.commitSha,sourceCommitSha);
 assert.ok(state.retained.some(x=>x.receiptId==='current'));
 assert.ok(state.invalidated.some(x=>x.receiptId==='old'));
 assert.ok(state.invalidated.some(x=>x.receiptId==='external'));
});

import { composeCausalHypothesisSet } from '../src/core/causal-hypothesis.mjs';

test('independent verification before a write cannot confirm its repair', () => {
 const state = composeCausalHypothesisSet({receipts:[
   {kind:'verification',status:'passed'}, write,
   {kind:'tool',name:'run_tests',status:'ok',output:{exitCode:0}}
 ]});
 assert.equal(state.hypotheses.find(x=>x.id==='last_change_fixes_failure')?.status,'supported');
});

test('successful tool transport without a test outcome is not a passed check', () => {
 const state = composeCausalHypothesisSet({receipts:[
   write,{kind:'tool',name:'run_tests',status:'ok',output:{status:'not_run'}}
 ]});
 assert.ok(!state.hypotheses.some(x=>x.id==='last_change_fixes_failure' && ['supported','confirmed'].includes(x.status)));
});

import { composeMissionIntelligence } from '../src/core/closed-loop-decision.mjs';

test('open plan cannot hide missing post-write verification', () => {
 const state = composeMissionIntelligence({receipts:[write],openPlanSteps:[{id:'next',title:'Continue',status:'pending'}]});
 assert.equal(state.execute.nextAction,'verify');
});

test('open plan cannot hide a failed check', () => {
 const state = composeMissionIntelligence({receipts:[write,{kind:'tool',name:'run_tests',status:'ok',output:{exitCode:1}}],openPlanSteps:[{id:'next',title:'Continue',status:'pending'}]});
 assert.equal(state.execute.nextAction,'diagnose');
});

test('mission intelligence retains unknown effects across unrelated successful reads', () => {
 const unknown = {id:'unknown',hash:'a'.repeat(64),kind:'tool',name:'workspace_write_file',status:'unknown',contractDigest:'contract',output:{idempotencyKey:'op1',effectRisk:'write'}};
 const laterRead = {...read('later','b'),hash:'b'.repeat(64)};
 const state = composeMissionIntelligence({receipts:[unknown,laterRead]});
 assert.equal(state.execute.nextAction,'reconcile');
 assert.equal(state.understand.unknownReceiptId,'unknown');
 const recovered = {...unknown,id:'recovered',hash:'c'.repeat(64),status:'duplicate',output:{idempotencyKey:'op1',priorStatus:'completed',reconciled:true}};
 assert.equal(composeMissionIntelligence({receipts:[unknown,laterRead,recovered]}).understand.unknownWrite,false);
});

test('verified absence clears only the matching unresolved operation', () => {
 const unknown = {id:'unknown',hash:'a'.repeat(64),kind:'tool',name:'workspace_write_file',status:'unknown',contractDigest:'contract',output:{idempotencyKey:'op1',effectRisk:'write'}};
 const absent = {...unknown,id:'absent',hash:'b'.repeat(64),status:'failed',output:{idempotencyKey:'op1',effectRisk:'write',reconciled:true,effectState:'not_applied'}};
 const unrelated = {...absent,output:{...absent.output,idempotencyKey:'op2'}};
 assert.equal(composeMissionIntelligence({receipts:[unknown,unrelated]}).understand.unknownWrite,true);
 assert.equal(composeMissionIntelligence({receipts:[unknown,absent]}).understand.unknownWrite,false);
});

test('unexecuted checks preserve the post-write evidence gap in both projections', () => {
 for (const status of ['not_run','unknown','queued','blocked','running']) {
  const receipts = [write,{kind:'tool',name:'run_tests',status:'ok',output:{status}}];
  assert.ok(composeObservationWorkingSet({receipts}).knowledgeGaps.includes('check_missing_after_write'));
  assert.ok(!composeCausalHypothesisSet({receipts}).hypotheses.some(x=>x.id==='last_change_fixes_failure' && ['supported','confirmed'].includes(x.status)));
 }
});
