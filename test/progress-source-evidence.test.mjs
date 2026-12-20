import test from 'node:test';
import assert from 'node:assert/strict';
import {createProgressLedger} from '../src/core/progress-ledger.mjs';
test('same source evidence is not progress after changing arguments or resuming',()=>{
 const receipt={kind:'tool',name:'github_inspect_source',status:'ok',input:{repository:'owner/repo',path:'a.js',ref:'main'},output:{commitSha:'abc',startLine:1,endLine:1,content:'export const a=1;'}};
 const ledger=createProgressLedger();
 assert.equal(ledger.observeStep([receipt]).progressed,true);
 const resumed=createProgressLedger(ledger.snapshot());
 assert.equal(resumed.observeStep([{...receipt,input:{...receipt.input,ref:'abc'}}]).progressed,false);
 assert.equal(resumed.observeStep([{...receipt,output:{...receipt.output,commitSha:'def'}}]).progressed,true);
});

test('distinct mutations with source-shaped results are not deduplicated',()=>{
 const ledger=createProgressLedger();
 const receipt={kind:'tool',name:'workspace_edit',status:'ok',input:{path:'a.js',operation:'first'},output:{repository:'owner/repo',path:'a.js',commitSha:'abc',content:'same'}};
 assert.equal(ledger.observeStep([receipt]).progressed,true);
 assert.equal(ledger.observeStep([{...receipt,input:{...receipt.input,operation:'second'}}]).progressed,true);
});

test('workspace reads compare observed version and range, retaining exact action identity for dispatch', async () => {
  const {createDurableObjectProjectWorkspaceStore} = await import('../src/core/durable-object-project-workspace-store.mjs');
  const {RunJournal} = await import('../src/core/journal.mjs');
  const rows = new Map();
  const storage = {
    transactionSync: callback => callback(),
    kv: {get: key => rows.get(key), put: (key, value) => rows.set(key, value), list: ({prefix}) => [...rows].filter(([key]) => key.startsWith(prefix))}
  };
  const workspace = createDurableObjectProjectWorkspaceStore({storage});
  const journal = new RunJournal({runId:'source-observations'});
  const path = 'src/main.js';
  const inspect = async input => journal.append({kind:'tool', name:'workspace_read_file', status:'ok', input, output:await workspace.readFile(input)});
  const first = await workspace.writeFile({path, mode:'create', content:'export const answer = 42;'});
  const ledger = createProgressLedger();
  const [original] = ledger.observeStep([await inspect({path})]).transitions;
  const resumed = createProgressLedger(JSON.parse(JSON.stringify(ledger.snapshot())));
  const again = resumed.observeStep([await inspect({path, offset:0, maxChars:12000})]);
  assert.equal(again.progressed, false);
  assert.notEqual(again.transitions[0].actionFingerprint, original.actionFingerprint);
  assert.equal(again.transitions[0].outcomeFingerprint, original.outcomeFingerprint);
  assert.deepEqual(resumed.snapshot().outcomes, ledger.snapshot().outcomes);
  await workspace.appendFile({path, expectedSha256:first.sha256, content:'\nanswer;'});
  assert.equal(resumed.observeStep([await inspect({path})]).progressed, true);
  assert.equal(resumed.observeStep([await inspect({path, offset:1})]).progressed, true);
  assert.equal(resumed.observeStep([await inspect({path:'src/missing.js'})]).progressed, false);
  assert.equal(await journal.verify(), true);
});

test('oscillating failures and repeated recoveries cannot manufacture information gain across a resume', () => {
  let ledger = createProgressLedger();
  const run = exitCode => ledger.observeStep([{kind:'tool', name:'check', input:{}, output:{exitCode}, status:'ok'}]);
  assert.equal(run(1).progressed, false);
  assert.equal(run(2).progressed, true);
  assert.equal(run(0).progressed, true);
  ledger = createProgressLedger(ledger.snapshot());
  assert.equal(run(1).progressed, false);
  assert.equal(run(2).progressed, false);
  const retry = run(0);
  assert.equal(retry.transitions[0].transition, 'RESOLVED');
  assert.equal(retry.transitions[0].newEvidence, false);
  assert.equal(retry.progressed, false);
});

test('manifest and search limits only advance the ledger if observations change', async () => {
  const {searchProjectWorkspace} = await import('../src/core/project-workspace-search.mjs');
  const ledger = createProgressLedger();
  const inspect = (name, input, output) => ledger.observeStep([{kind:'tool', status:'ok', name, input, output}]);
  const manifest = {repository:'owner/repo', commitSha:'abc', files:[{path:'src/main.js', sha:'def'}], complete:true};
  assert.equal(inspect('github_inspect_source', {ref:'main'}, manifest).progressed, true);
  assert.equal(inspect('github_inspect_source', {ref:'abc'}, {...manifest, manifestSha256:'changed'}).progressed, false);
  assert.equal(inspect('github_inspect_source', {prefix:'src/'}, manifest).progressed, true);
  const search = async maxResults => {
    const input = {query:'answer', maxResults};
    const output = await searchProjectWorkspace({...input, files:[{path:'src/main.js'}],
      readFile:async () => ({content:'export const answer = 42;\nanswer;', version:1})});
    return inspect('workspace_search', input, output);
  };
  assert.equal((await search(1)).progressed, true);
  assert.equal((await search(2)).progressed, true);
  assert.equal((await search(3)).progressed, false);
  for (const status of ['unavailable','invalid']) {
    assert.equal(inspect('tool_'+status, {}, {status}).progressed, false);
  }
});
