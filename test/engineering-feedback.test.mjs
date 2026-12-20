import test from 'node:test';
import assert from 'node:assert/strict';
import { workspaceCheck, checkInputsDigest, engineeringFeedback, engineeringGuard, finishEngineeringStep } from '../src/runner/engineering-proof-integration.mjs';

const edit = {kind:'tool',name:'workspace_write_file',status:'ok'};
const check = (revision, exitCode, extra = {}) => ({
  kind:'tool', name:'terminal_exec', status:'ok', input:{command:'node --test'},
  output:{workspaceRevision:revision, exitCode, success:exitCode===0, session:{cwd:'/workspace'},
    workspaceSync:{revision, complete:true, exportComplete:true, rejected:[], saved:[], deleted:[]},
    checkInputsDigest:'a'.repeat(64), ...extra}
});

test('shell text is not a trusted test classifier', () => {
  for (const command of ['echo npm test', 'npm test || true', 'node --test\nexit 0', 'node --test; commit', 'deploy']) {
    assert.equal(workspaceCheck({command}), null);
  }
  assert.equal(workspaceCheck({command:'npm test',cwd:'/other'}), null);
  assert.notEqual(checkInputsDigest([{path:'test/regression.mjs',sha256:'a'}]), checkInputsDigest([{path:'test/regression.mjs',sha256:'b'}]));
});

test('same check must be observed after mutation with stable evaluator and complete sync', () => {
  const before = [check(1,1),edit];
  assert.equal(engineeringFeedback(before,2).next,'verify');
  assert.equal(engineeringFeedback([...before,check(2,0)],2).next,'review_diff');
  assert.equal(engineeringFeedback([...before,check(2,0)],3).next,'verify');
  assert.equal(engineeringFeedback([...before,check(2,0,{checkInputsDigest:'b'.repeat(64)})],2).next,'review_check_inputs');
  for(const extra of [{workspaceSync:{complete:false}}, {session:{cwd:'/tmp'}}, {timedOut:true}, {success:false}]) {
    assert.equal(engineeringFeedback([...before,check(2,0,extra)],2).next,'verify');
  }
  assert.equal(engineeringFeedback([...before,{...edit,status:'unknown'},check(2,0)],2).next,'reconcile');
});

test('failed check survives unrelated successes and only nudges once per observation',()=>{
  const rows=[check(1,0),edit,check(2,1),{...check(2,0),input:{command:'npm run lint'}}];
  const feedback=engineeringFeedback(rows,2);
  assert.equal(feedback.next,'diagnose');
  assert.equal(feedback.checks[0].baseline,'passed');
  const nudge=engineeringGuard(feedback,rows);
  assert.equal(nudge.reason,'ENGINEERING_DIAGNOSE');
  assert.equal(engineeringGuard(feedback,[...rows,{kind:'mission',name:'finish_guard',output:nudge}]),null);
});

test('automatic retests require a failed, synced check, changed source and unchanged test inputs',async()=>{
  const files=[{path:'sum.test.mjs',sha256:'c'.repeat(64)}];
  const snapshot=async()=>({revision:2,files});
  const failed=check(1,1,{checkInputsDigest:checkInputsDigest(files)});
  failed.input.cwd='/workspace';
  const retest=await finishEngineeringStep([failed,edit],2,snapshot);
  assert.deepEqual(retest.retest,{name:'terminal_exec',arguments:failed.input});
  const changed=await finishEngineeringStep([failed,edit],2,async()=>({revision:2,files:[]}));
  assert.equal(changed.reason,'ENGINEERING_REVIEW_CHECK_INPUTS');
  assert.equal(changed.retest,undefined);
  for (const rows of [[failed],[failed,{...edit,status:'unknown'}],
    [{...failed,input:{command:'echo test'}},edit],
    [{...failed,output:{...failed.output,workspaceSync:{complete:false}}},edit]]) {
    assert.equal((await finishEngineeringStep(rows,2,snapshot))?.retest,undefined);
  }
});
