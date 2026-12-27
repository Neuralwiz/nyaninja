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
  assert.equal(workspaceCheck({command:'node --test',cwd:'/opt/nyaninja-source'}), 'node --test');
  assert.equal(workspaceCheck({command:'node --test test/engineering-feedback.test.mjs',cwd:'/opt/nyaninja-source'}),
    'node --test test/engineering-feedback.test.mjs');
  assert.equal(workspaceCheck({command:'node --test ../secret.test.mjs'}), null);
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

test('a saved product-source patch is a mutation and cannot complete without independent verification', async () => {
  const patch = { kind:'tool', name:'product_source_save_patch', status:'ok',
    output:{ status:'saved', sha256:'d'.repeat(64), commitSha:'e'.repeat(40), path:'self-repair/source.patch' } };
  const sourceCheck = (exitCode) => ({
    kind:'tool', name:'terminal_exec', status:'ok',
    input:{ command:'node --test test/engineering-feedback.test.mjs', cwd:'/opt/nyaninja-source' },
    output:{
      workspaceRevision:2, exitCode, success:exitCode===0, session:{ cwd:'/opt/nyaninja-source' },
      workspaceSync:{ revision:2, complete:true, exportComplete:true, rejected:[], saved:[], deleted:[] },
      checkInputsDigest:'a'.repeat(64), patchSha256:'d'.repeat(64), commitSha:'e'.repeat(40)
    }
  });
  assert.equal(engineeringFeedback([patch], 2).next, 'verify');
  assert.equal(engineeringFeedback([patch, sourceCheck(1)], 2).next, 'diagnose');
  assert.equal(engineeringFeedback([patch, sourceCheck(0)], 2).next, 'independent_verify');
  const verified = engineeringFeedback([patch, sourceCheck(0), {
    kind:'tool', name:'laboratory_verify', status:'ok',
    output:{ verification:{ status:'accepted', independent:true, patchSha256:'d'.repeat(64) } }
  }], 2);
  assert.equal(verified.next, 'review_diff');
  assert.equal(verified.independentVerification, 'passed');
  const unbound = engineeringFeedback([patch, sourceCheck(0), {
    kind:'mission', name:'mission.task_completed', status:'ok',
    output:{ verification:'passed', resultDigest:'f'.repeat(64) }
  }], 2);
  assert.equal(unbound.next, 'independent_verify');
  assert.equal(unbound.independentVerification, 'not_run');
});

test('a narrower checkout check cannot clear a failed root check', () => {
  const failed = {
    kind:'tool', name:'terminal_exec', status:'ok',
    input:{ command:'node --test', cwd:'/opt/nyaninja-source' },
    output:{
      workspaceRevision:2, exitCode:1, success:false, session:{ cwd:'/opt/nyaninja-source' },
      workspaceSync:{ revision:2, complete:true, exportComplete:true, rejected:[], saved:[], deleted:[] },
      checkInputsDigest:'a'.repeat(64), patchSha256:'d'.repeat(64)
    }
  };
  const nestedPass = {
    ...failed, input:{ command:'node --test', cwd:'/opt/nyaninja-source/test' },
    output:{ ...failed.output, exitCode:0, success:true, session:{ cwd:'/opt/nyaninja-source/test' } }
  };
  assert.equal(engineeringFeedback([failed, nestedPass], 2).next, 'diagnose');
});

test('a TAP failure with exit 0 is a failed product-source check', () => {
  const patch = { kind:'tool', name:'product_source_save_patch', status:'ok',
    output:{ status:'saved', sha256:'d'.repeat(64), commitSha:'e'.repeat(40), path:'self-repair/source.patch' } };
  const tapFail = {
    kind:'tool', name:'terminal_exec', status:'ok',
    input:{ command:'node --test test/engineering-feedback.test.mjs', cwd:'/opt/nyaninja-source' },
    output:{
      workspaceRevision:2, exitCode:0, success:true, session:{ cwd:'/opt/nyaninja-source' },
      stdout:'not ok 1 - expiry includes the boundary\n# fail 1\n',
      workspaceSync:{ revision:2, complete:true, exportComplete:true, rejected:[], saved:[], deleted:[] },
      checkInputsDigest:'a'.repeat(64), patchSha256:'d'.repeat(64), commitSha:'e'.repeat(40)
    }
  };
  assert.equal(engineeringFeedback([patch, tapFail], 2).next, 'diagnose');
});

test('a failed product-source check is retested on the checkout after a saved patch', async () => {
  const files=[{path:'self-repair/source.patch',sha256:'d'.repeat(64)}];
  const failed={
    kind:'tool', name:'terminal_exec', status:'ok',
    input:{ command:'node --test', cwd:'/opt/nyaninja-source' },
    output:{
      workspaceRevision:1, exitCode:1, success:false, session:{ cwd:'/opt/nyaninja-source' },
      workspaceSync:{ revision:1, complete:true, exportComplete:true, rejected:[], saved:[], deleted:[] },
      checkInputsDigest:'a'.repeat(64), patchSha256:'c'.repeat(64)
    }
  };
  const patch={ kind:'tool', name:'product_source_save_patch', status:'ok',
    output:{ status:'saved', sha256:'d'.repeat(64), path:'self-repair/source.patch' } };
  const retest=await finishEngineeringStep([failed, patch], 2, async()=>({revision:2, files}));
  assert.deepEqual(retest.retest, { name:'terminal_exec', arguments:{ command:'node --test', cwd:'/opt/nyaninja-source' } });
});
