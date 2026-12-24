import test from 'node:test';
import assert from 'node:assert/strict';
import {createProgressLedger,describeNoProgress} from '../src/core/progress-ledger.mjs';

const tool = (name, input, output, status = 'ok', extra = {}) => ({kind: 'tool', name, status, input, output, id: 'r' + Math.random(), startedAt: new Date().toISOString(), ...extra});

test('the same successful result twice is activity, not progress', () => {
 const ledger = createProgressLedger();
 assert.equal(ledger.observeStep([tool('read_page', {url: 'a'}, {text: 'Everest 8849 m', fetchedAt: 1})]).progressed, true);
 const again = ledger.observeStep([tool('read_page', {url: 'a'}, {text: 'Everest 8849 m', fetchedAt: 2})]);
 assert.equal(again.progressed, false, 'volatile fields do not make an old result new');
 assert.equal(again.transitions[0].transition, 'STAGNATED');
});

test('a test command that keeps failing the same way is stagnation even though the tool call is ok', () => {
 const ledger = createProgressLedger();
 const run = out => ledger.observeStep([tool('terminal', {cmd: 'npm test'}, out)]);
 assert.equal(run({exitCode: 1, stdout: 'expected 2 got 3'}).transitions[0].transition, 'STAGNATED', 'a first failure is not progress');
 assert.equal(run({exitCode: 1, stdout: 'expected 2 got 3', durationMs: 9}).transitions[0].transition, 'STAGNATED');
 const shifted = run({exitCode: 1, stdout: 'TypeError at line 40'});
 assert.equal(shifted.transitions[0].transition, 'SHIFTED');
 assert.equal(shifted.progressed, true, 'a failure that changed character moved the diagnosis');
 assert.equal(run({exitCode: 0, stdout: 'ok'}).transitions[0].transition, 'RESOLVED');
 assert.equal(run({exitCode: 2, stdout: 'boom'}).transitions[0].transition, 'REGRESSED');
});

test('blocked and failed receipts are classified by their failure code, duplicates are ignored', () => {
 const ledger = createProgressLedger();
 ledger.observeStep([tool('fetch', {u: 1}, {error: 'HTTP_404'}, 'failed')]);
 const same = ledger.observeStep([tool('fetch', {u: 1}, {error: 'HTTP_404'}, 'failed'), tool('fetch', {u: 1}, null, 'duplicate'), {kind: 'model', name: 'complete', status: 'ok'}]);
 assert.equal(same.progressed, false);
 assert.deepEqual(same.counts, {STAGNATED: 1});
 assert.match(describeNoProgress(same.transitions), /fetch failed the same way again \(HTTP_404\)/);
});

test('arguments are part of the action: reading another source is a new observation', () => {
 const ledger = createProgressLedger();
 assert.equal(ledger.observeStep([tool('read_source', {id: 1}, {id: 1, text: 'x'})]).progressed, true);
 assert.equal(ledger.observeStep([tool('read_source', {id: 2}, {id: 2, text: 'x'})]).progressed, true);
});

test('the ledger survives a checkpoint round trip', () => {
 const first = createProgressLedger();
 first.observeStep([tool('search', {q: 'x'}, {hits: [1]})]);
 const resumed = createProgressLedger(JSON.parse(JSON.stringify(first.snapshot())));
 assert.equal(resumed.observeStep([tool('search', {q: 'x'}, {hits: [1]})]).progressed, false);
 assert.equal(resumed.observeStep([tool('search', {q: 'y'}, {hits: [2]})]).progressed, true);
});


test('long results with the same prefix and length remain distinct evidence', () => {
 const ledger = createProgressLedger();
 const prefix = 'x'.repeat(4000);
 assert.equal(ledger.observeStep([tool('read', {}, {text: prefix + 'a'})]).progressed, true);
 assert.equal(ledger.observeStep([tool('read', {}, {text: prefix + 'b'})]).progressed, true);
 assert.equal(ledger.snapshot().outcomes[0].length, 64, 'evidence digests use the full SHA-256 output');
});

test('prototype-named JSON keys remain part of the evidence fingerprint', () => {
 const ledger = createProgressLedger();
 const first = JSON.parse('{"__proto__":"alpha"}');
 const second = JSON.parse('{"__proto__":"bravo"}');
 assert.equal(ledger.observeStep([tool('inspect', {}, first)]).progressed, true);
 assert.equal(ledger.observeStep([tool('inspect', {}, second)]).progressed, true);
});

test('array entries after the former 200-item cutoff remain part of evidence', () => {
 const ledger = createProgressLedger();
 const first = Array.from({length: 250}, (_, index) => index);
 const second = [...first];
 second[249] = 'changed-tail';
 assert.equal(ledger.observeStep([tool('inspect_list', {}, {items: first})]).progressed, true);
 assert.equal(ledger.observeStep([tool('inspect_list', {}, {items: second})]).progressed, true);
});

test('nested values deeper than six levels remain distinct evidence', () => {
 const ledger = createProgressLedger();
 const nested = value => ({a: {b: {c: {d: {e: {f: {g: {h: value}}}}}}}});
 assert.equal(ledger.observeStep([tool('inspect_tree', {}, nested('first'))]).progressed, true);
 assert.equal(ledger.observeStep([tool('inspect_tree', {}, nested('second'))]).progressed, true);
});

test('very deep receipt structures are fingerprinted without recursive stack limits', () => {
 const ledger = createProgressLedger();
 const nested = leaf => {
  let value = leaf;
  for (let index = 0; index < 3000; index++) value = {child: value};
  return value;
 };
 assert.equal(ledger.observeStep([tool('inspect_deep_tree', {}, nested('first'))]).progressed, true);
 assert.equal(ledger.observeStep([tool('inspect_deep_tree', {}, nested('second'))]).progressed, true);
});

test('unversioned or unknown checkpoint state cannot suppress progress', () => {
 const receipt = tool('inspect', {target: 'fresh'}, {value: 'observed'});
 for (const state of [
  {actions: [['inspect:forged', {outcome: 'a'.repeat(64), failure: null}]], outcomes: ['b'.repeat(64)]},
  {schema: 'nyaninja/progress-ledger/v0', actions: [['inspect:forged', {outcome: 'a'.repeat(64), failure: null}]], outcomes: ['b'.repeat(64)]}
 ]) {
  const ledger = createProgressLedger(state);
  const result = ledger.observeStep([receipt]);
  assert.equal(result.progressed, true);
  assert.equal(result.transitions[0].transition, 'PROGRESSED');
 }
});

test('malformed checkpoint entries and digests are discarded safely', () => {
 const ledger = createProgressLedger({
  schema: 'nyaninja/progress-ledger/v1',
  actions: [
   ['inspect:valid-shape-but-bad-digest', {outcome: 'not-a-digest', failure: null}],
   ['inspect:bad-failure', {outcome: 'a'.repeat(64), failure: {forged: true}}],
   ['inspect:valid', {outcome: 'b'.repeat(64), failure: null}],
   ['x'.repeat(9000), {outcome: 'c'.repeat(64), failure: null}],
   null
  ],
  outcomes: ['not-a-digest', 'd'.repeat(64), 42, null]
 });
 const result = ledger.observeStep([tool('inspect', {target: 'new'}, {value: 'new evidence'})]);
 assert.equal(result.progressed, true);
 assert.equal(result.transitions[0].transition, 'PROGRESSED');
 assert.equal(ledger.snapshot().actions.length, 2);
 const savedOutcomes = ledger.snapshot().outcomes;
 assert.equal(savedOutcomes.length, 2);
 assert.ok(savedOutcomes.every(value => /^[a-f0-9]{64}$/.test(value)));
});

test('snapshot data is detached from the live ledger and later snapshots', () => {
 const ledger = createProgressLedger();
 ledger.observeStep([tool('inspect', {target: 'stable'}, {value: 'original'})]);
 const first = ledger.snapshot();
 first.actions[0][1].outcome = 'f'.repeat(64);
 first.actions[0][1].failure = 'FORGED';
 first.outcomes[0] = 'e'.repeat(64);
 first.actions.push(['forged', {outcome: 'd'.repeat(64), failure: null}]);
 const next = ledger.snapshot();
 assert.notEqual(next.actions[0][1].outcome, 'f'.repeat(64));
 assert.equal(next.actions[0][1].failure, null);
 assert.notEqual(next.outcomes[0], 'e'.repeat(64));
 assert.equal(next.actions.length, 1);
 assert.equal(ledger.observeStep([tool('inspect', {target: 'stable'}, {value: 'original'})]).progressed, false);
});

 test('plan evidence signature survives repeated receipts and checkpoint restoration', () => {
 const ledger = createProgressLedger();
 const observe = (target, text, id) => target.observeStep([tool('read_page', {url:'a'}, {text}, 'ok', {id})]);
 observe(ledger, 'original', 'receipt-1');
 const before = ledger.snapshot();
 const resumed = createProgressLedger(before);
 assert.equal(observe(resumed, 'original', 'receipt-2').progressed, false);
 assert.deepEqual(resumed.snapshot().outcomes, before.outcomes);
 assert.equal(observe(resumed, 'changed', 'receipt-3').progressed, true);
 assert.notDeepEqual(resumed.snapshot().outcomes, before.outcomes);
});

test('repeated identical browser snapshots are stagnation even when timestamps and sequence change', () => {
 const ledger = createProgressLedger();
 const snap = (observedAt, seq) => tool('browser_snapshot', { marks: false }, {
  status: 'ok',
  snapshot: { url: 'https://example.com/', title: 'Example', nodeCount: 1, totalNodes: 1 },
  observation: { digest: 'a'.repeat(64), url: 'https://example.com/', observedAt },
  worldState: { seq, digest: 'b'.repeat(64) }
 });
 assert.equal(ledger.observeStep([snap(1, 1)]).progressed, true);
 const again = ledger.observeStep([snap(2, 2)]);
 assert.equal(again.progressed, false);
 assert.equal(again.transitions[0].transition, 'STAGNATED');
});

 test('browser unsuccessful outcomes never count as initial progress or repeated progress', () => {
 for (const status of ['no_effect','stale_ref','unexpected','incomplete','needs_approval']) {
  const ledger = createProgressLedger();
  const receipt = tool('browser_act', {type:'click',ref:'e1'}, {status,reason:'same',screenshot:{bytes:100}});
  assert.equal(ledger.observeStep([receipt]).progressed,false,status);
  assert.equal(ledger.observeStep([{...receipt,id:'second',output:{...receipt.output,screenshot:{bytes:200}}}]).transitions[0].transition,'STAGNATED',status);
  assert.equal(ledger.observeStep([{...receipt,id:'third',output:{status:'ok'}}]).transitions[0].transition,'RESOLVED',status);
 }
});

test('revision churn and TAP durations cannot disguise a repeated failure or missing gameplay', () => {
 const ledger=createProgressLedger();
 const check=(revision,message)=>tool('terminal_exec',{command:'node --test'},{
   workspaceRevision:revision,checkInputsDigest:'b'.repeat(64),exitCode:1,
   stdout:message+'\n# duration_ms '+revision+'.73',workspaceSync:{revision,complete:true}
 });
 ledger.observeStep([check(1,'wrong answer')]);
 assert.equal(ledger.observeStep([check(2,'wrong answer')]).transitions[0].transition,'STAGNATED');
 assert.equal(ledger.observeStep([check(3,'missing file')]).transitions[0].transition,'SHIFTED');
 const build=verdict=>tool('project_build',{}, {status:'commands_passed',claimLedger:{verdict,claims:[]}});
 ledger.observeStep([build('proven')]);
 assert.equal(ledger.observeStep([build('partial')]).transitions[0].transition,'REGRESSED');
});

test('incomplete source evidence cannot count as progress and recovery survives resume', () => {
 for (const name of ['github_inspect_source','github_inspect_public_source']) {
  const ledger = createProgressLedger();
  const input = {repository:'owner/repo',path:'src/main.js'};
  const read = (target, output) => target.observeStep([tool(name,input,output)]);
  assert.equal(read(ledger,{sourceRead:false}).progressed,false);
  const resumed = createProgressLedger(ledger.snapshot());
  assert.equal(read(resumed,{status:'incomplete',durationMs:20}).transitions[0].transition,'STAGNATED');
  assert.equal(read(resumed,{sourceRead:true,content:'export const x = 1;'}).transitions[0].transition,'RESOLVED');
  assert.equal(read(resumed,{sourceRead:false}).transitions[0].transition,'REGRESSED');
 }
});

import {classifyToolOutcome} from '../src/core/tool-outcome-classification.mjs';
test('semantic outcome agrees with progress ledger on incomplete source reads', () => {
 for (const name of ['github_inspect_source','github_inspect_public_source']) {
  for (const output of [{sourceRead:false},{status:'incomplete'}]) {
   const receipt=tool(name,{},output);
   assert.equal(classifyToolOutcome(receipt),'unknown');
   assert.equal(createProgressLedger().observeStep([receipt]).progressed,false);
  }
  assert.equal(classifyToolOutcome(tool(name,{}, {sourceRead:true,content:'code'})),'success');
 }
});
