import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { createDurableObjectProjectWorkspaceStore } from '../src/core/durable-object-project-workspace-store.mjs';
import { ToolRegistry, validateToolArguments } from '../src/core/tool-registry.mjs';
import { runAgent } from '../src/core/agent-loop.mjs';
import { toolCallSubject } from '../src/core/tool-subject.mjs';
import { latestBuildLedger } from '../src/runner/game-proof-integration.mjs';
import {
  createWorkspaceApplyEditsTool, applyWorkspaceEdits, applyUnifiedDiff, workspaceEditsChangedPaths,
  WORKSPACE_APPLY_EDITS_INPUT_SCHEMA, WORKSPACE_APPLY_EDITS_LIMITS
} from '../src/tools/workspace-apply-edits.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');

/** In-memory DO storage whose transactionSync rolls back on throw; can fail the Nth put. */
function fakeStorage() {
  let rows = new Map();
  const control = { failOnPut: null, puts: 0 };
  const kv = {
    get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
    put(key, value) {
      control.puts++;
      if (control.failOnPut !== null && control.puts === control.failOnPut) throw new Error('SIMULATED_STORAGE_FAILURE');
      rows.set(key, structuredClone(value));
    },
    list({ prefix = '' } = {}) {
      return [...rows.entries()].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
    }
  };
  return {
    control, kv,
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    }
  };
}

/** The same surface the RepairCoordinator Durable Object exposes to the chat tools. */
async function workspace(files = {}) {
  const storage = fakeStorage();
  const store = createDurableObjectProjectWorkspaceStore({ storage });
  for (const [path, content] of Object.entries(files)) await store.writeFile({ path, content, mode: 'create', expectedSha256: null });
  const calls = [];
  const coordinator = {
    readWorkspaceFile: input => store.readFile(input),
    applyWorkspaceEdits: input => { calls.push(input); return store.applyEdits(input); },
    getWorkspaceSnapshot: () => store.getSnapshot()
  };
  const read = async path => (await store.readFile({ path, maxChars: 24000 }))?.content ?? null;
  return { storage, store, coordinator, calls, read };
}

const GAME = 'const speed = 1;\nfunction tick() {\n  move(speed);\n}\n';
const STYLE = 'body { color: black; }\n';

test('happy path: one atomic batch edits, creates and deletes several files with hash receipts', async () => {
  const ws = await workspace({ 'src/game.js': GAME, 'styles.css': STYLE, 'old.txt': 'remove me\n' });
  const before = await ws.store.getSnapshot();
  const out = await applyWorkspaceEdits({ coordinator: ws.coordinator, edits: [
    { path: 'src/game.js', expected_sha256: sha(GAME), unified_diff: '--- a/src/game.js\n+++ b/src/game.js\n@@ -1,2 +1,2 @@\n-const speed = 1;\n+const speed = 3;\n function tick() {\n' },
    { path: 'styles.css', expected_sha256: sha(STYLE), new_content: 'body { color: white; }\n' },
    { path: 'src/hud.js', expected_sha256: null, new_content: 'export const hud = 1;\n' },
    { path: 'old.txt', expected_sha256: sha('remove me\n'), delete: true }
  ] });
  assert.equal(out.status, 'applied');
  assert.match(out.batch_id, /^[a-f0-9]{32}$/);
  assert.equal(out.previous_revision, before.revision);
  assert.equal(out.revision, before.revision + 4);
  assert.equal(await ws.read('src/game.js'), 'const speed = 3;\nfunction tick() {\n  move(speed);\n}\n');
  assert.equal(await ws.read('styles.css'), 'body { color: white; }\n');
  assert.equal(await ws.read('src/hud.js'), 'export const hud = 1;\n');
  assert.equal(await ws.read('old.txt'), null);
  const byPath = Object.fromEntries(out.files.map(f => [f.path, f]));
  assert.deepEqual(byPath['src/game.js'], { path: 'src/game.js', op: 'replace', old_sha256: sha(GAME), new_sha256: sha(await ws.read('src/game.js')),
    bytes: Buffer.byteLength(await ws.read('src/game.js')), lines_added: 1, lines_removed: 1, version: 2, revision: byPath['src/game.js'].revision });
  assert.equal(byPath['src/hud.js'].op, 'create');
  assert.equal(byPath['src/hud.js'].old_sha256, null);
  assert.equal(byPath['old.txt'].op, 'delete');
  assert.equal(byPath['old.txt'].new_sha256, null);
  assert.equal(JSON.stringify(out).includes('move(speed)'), false, 'receipts carry hashes, never file content');
  const revisions = await ws.store.listRevisions();
  assert.deepEqual(revisions.slice(-4).map(r => r.batchId), Array(4).fill(out.batch_id));
  assert.equal((await ws.store.getSnapshot()).fileCount, 3);
});

test('one stale expected hash rejects the whole batch and writes nothing', async () => {
  const ws = await workspace({ 'a.js': 'a\n', 'b.js': 'b\n' });
  const revision = (await ws.store.getSnapshot()).revision;
  const out = await applyWorkspaceEdits({ coordinator: ws.coordinator, edits: [
    { path: 'a.js', expected_sha256: sha('a\n'), new_content: 'A\n' },
    { path: 'b.js', expected_sha256: '0'.repeat(64), new_content: 'B\n' }
  ] });
  assert.equal(out.status, 'rejected');
  assert.equal(out.applied, false);
  assert.deepEqual(out.errors.map(e => [e.index, e.path, e.code]), [[1, 'b.js', 'HASH_MISMATCH']]);
  assert.match(out.errors[0].detail, new RegExp(sha('b\n')), 'the model learns the current hash to re-read');
  assert.equal(ws.calls.length, 0, 'the store is never asked to write');
  assert.equal(await ws.read('a.js'), 'a\n');
  assert.equal((await ws.store.getSnapshot()).revision, revision);
});

test('a diff whose context does not match rejects every edit in the batch', async () => {
  const ws = await workspace({ 'src/game.js': GAME, 'styles.css': STYLE });
  const out = await applyWorkspaceEdits({ coordinator: ws.coordinator, edits: [
    { path: 'styles.css', expected_sha256: sha(STYLE), new_content: 'body{}\n' },
    { path: 'src/game.js', expected_sha256: sha(GAME), unified_diff: '@@ -1,2 +1,2 @@\n-const speed = 2;\n+const speed = 3;\n function tick() {\n' },
    { path: 'src/game.js', expected_sha256: sha(GAME), unified_diff: '@@ -9 +9 @@\n-x\n+y\n' }
  ] });
  assert.equal(out.status, 'rejected');
  assert.deepEqual(out.errors.map(e => e.code), ['DIFF_CONTEXT_MISMATCH', 'PATH_DUPLICATE']);
  assert.equal(await ws.read('styles.css'), STYLE);
  assert.equal(await ws.read('src/game.js'), GAME);
});

test('unified diffs are strict: wrong counts and ambiguous relocated context reject, unique relocation applies', () => {
  assert.throws(() => applyUnifiedDiff('a\nb\n', '@@ -1,3 +1,3 @@\n-a\n+A\n b\n'), /DIFF_HUNK_COUNT_MISMATCH/);
  assert.throws(() => applyUnifiedDiff('x\ny\nx\ny\n', '@@ -7,1 +7,1 @@\n-x\n+z\n'), /DIFF_CONTEXT_AMBIGUOUS/);
  assert.throws(() => applyUnifiedDiff('a\n', 'hello\n@@ -1 +1 @@\n-a\n+b\n'), /DIFF_TEXT_OUTSIDE_HUNK/);
  assert.deepEqual(applyUnifiedDiff('one\ntwo\nthree\n', '@@ -5,2 +5,2 @@\n two\n-three\n+THREE\n'), { content: 'one\ntwo\nTHREE\n', added: 1, removed: 1 });
  assert.equal(applyUnifiedDiff('a\nb', '@@ -2 +2 @@\n-b\n\\ No newline at end of file\n+c\n').content, 'a\nc\n');
  assert.equal(applyUnifiedDiff('a\nb', '@@ -1 +1 @@\n-a\n+A\n').content, 'A\nb', 'end of file without newline is preserved');
  assert.equal(applyUnifiedDiff('', '@@ -0,0 +1,2 @@\n+x\n+y\n').content, 'x\ny\n');
  assert.equal(applyUnifiedDiff('a\nc\n', '@@ -1,0 +2 @@\n+b\n').content, 'a\nb\nc\n');
});

test('create needs an absent file and delete needs the exact hash', async () => {
  const ws = await workspace({ 'keep.js': 'k\n' });
  let out = await applyWorkspaceEdits({ coordinator: ws.coordinator, edits: [{ path: 'keep.js', expected_sha256: 'absent', new_content: 'x' }] });
  assert.deepEqual(out.errors.map(e => e.code), ['FILE_ALREADY_EXISTS']);
  out = await applyWorkspaceEdits({ coordinator: ws.coordinator, edits: [{ path: 'missing.js', expected_sha256: sha('m'), new_content: 'x' }] });
  assert.deepEqual(out.errors.map(e => e.code), ['FILE_NOT_FOUND']);
  out = await applyWorkspaceEdits({ coordinator: ws.coordinator, edits: [{ path: 'keep.js', expected_sha256: null, delete: true }] });
  assert.deepEqual(out.errors.map(e => e.code), ['EXPECTED_HASH_REQUIRED']);
  out = await applyWorkspaceEdits({ coordinator: ws.coordinator, edits: [{ path: 'keep.js', expected_sha256: sha('k\n'), new_content: 'k\n' }] });
  assert.deepEqual(out.errors.map(e => e.code), ['EDIT_NOOP']);
  out = await applyWorkspaceEdits({ coordinator: ws.coordinator, edits: [{ path: 'keep.js', expected_sha256: sha('k\n'), delete: true, new_content: 'x' }] });
  assert.deepEqual(out.errors.map(e => e.code), ['EDIT_MODE_INVALID']);
  out = await applyWorkspaceEdits({ coordinator: ws.coordinator, edits: [
    { path: 'new.js', expected_sha256: 'absent', new_content: 'n\n' },
    { path: 'keep.js', expected_sha256: sha('k\n'), delete: true }
  ] });
  assert.equal(out.status, 'applied');
  assert.equal(await ws.read('new.js'), 'n\n');
  assert.equal(await ws.read('keep.js'), null);
});

test('traversal, secret, hidden and protected paths are rejected by the shared write policy', async () => {
  const ws = await workspace({ 'ok.js': 'ok\n' });
  const out = await applyWorkspaceEdits({ coordinator: ws.coordinator, edits: [
    { path: 'ok.js', expected_sha256: sha('ok\n'), new_content: 'changed\n' },
    { path: '../escape.js', expected_sha256: null, new_content: 'x' },
    { path: '/etc/passwd', expected_sha256: null, new_content: 'x' },
    { path: '.env', expected_sha256: null, new_content: 'XAI_API_KEY=x' },
    { path: 'config/credentials.json', expected_sha256: null, new_content: '{}' },
    { path: 'node_modules/evil/index.js', expected_sha256: null, new_content: 'x' },
    { path: '.github/workflows/ci.yml', expected_sha256: null, new_content: 'x' },
    { path: 'a/.git/config', expected_sha256: null, new_content: 'x' }
  ] });
  assert.equal(out.status, 'rejected');
  assert.deepEqual(out.errors.map(e => e.code), ['PATH_TRAVERSAL', 'PATH_ABSOLUTE', 'PATH_SENSITIVE_DENIED', 'PATH_SENSITIVE_DENIED', 'PATH_WRITE_DENIED', 'PATH_WRITE_DENIED', 'PATH_GIT_METADATA']);
  assert.equal(await ws.read('ok.js'), 'ok\n');
  // Defence in depth: the store refuses the same paths even if the planner were bypassed.
  await assert.rejects(() => ws.store.applyEdits({ batchId: 'f'.repeat(32), edits: [{ path: '.env', op: 'create', expectedSha256: null, content: 'x' }] }), /SENSITIVE_PATH_DENIED/);
});

test('limits: too many edits, oversized files and the store file-count cap reject without writing', async () => {
  const ws = await workspace({ 'a.js': 'a\n' });
  const many = Array.from({ length: WORKSPACE_APPLY_EDITS_LIMITS.maxEdits + 1 }, (_, i) => ({ path: 'f' + i + '.js', expected_sha256: null, new_content: 'x' }));
  assert.deepEqual((await applyWorkspaceEdits({ coordinator: ws.coordinator, edits: many })).errors.map(e => e.code), ['EDITS_TOO_MANY']);
  assert.equal(validateToolArguments(WORKSPACE_APPLY_EDITS_INPUT_SCHEMA, { edits: many }).code, 'ARRAY_TOO_LONG');
  const big = 'x'.repeat(WORKSPACE_APPLY_EDITS_LIMITS.maxFileBytes + 1);
  assert.deepEqual((await applyWorkspaceEdits({ coordinator: ws.coordinator, edits: [{ path: 'big.js', expected_sha256: null, new_content: big }] })).errors.map(e => e.code), ['FILE_TOO_LARGE']);
  const full = await workspace(Object.fromEntries(Array.from({ length: 299 }, (_, i) => ['f' + i + '.txt', String(i)])));
  const out = await applyWorkspaceEdits({ coordinator: full.coordinator, edits: [
    { path: 'n1.txt', expected_sha256: null, new_content: '1' }, { path: 'n2.txt', expected_sha256: null, new_content: '2' }
  ] });
  assert.equal(out.status, 'rejected');
  assert.equal(out.errors[0].detail, 'PROJECT_WORKSPACE_FILE_COUNT_LIMIT');
  assert.equal(await full.read('n1.txt'), null, 'the first create is rolled back with the second');
  assert.equal((await full.store.getSnapshot()).fileCount, 299);
});

test('dry_run validates and returns the would-be hashes without writing', async () => {
  const ws = await workspace({ 'src/game.js': GAME });
  const events = [];
  const out = await applyWorkspaceEdits({ coordinator: ws.coordinator, dryRun: true, emit: event => events.push(event), edits: [
    { path: 'src/game.js', expected_sha256: sha(GAME), unified_diff: '@@ -3 +3,2 @@\n-  move(speed);\n+  move(speed);\n+  draw();\n' }
  ] });
  assert.equal(out.status, 'validated');
  assert.equal(out.applied, false);
  assert.equal(out.files[0].new_sha256, sha('const speed = 1;\nfunction tick() {\n  move(speed);\n  draw();\n}\n'));
  assert.deepEqual([out.files[0].lines_added, out.files[0].lines_removed], [2, 1]);
  assert.equal(out.base_revision, 1);
  assert.equal(out.review_capsule.schema, 'nyaninja/workspace-review-capsule/v1');
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'workspace.review_ready');
  assert.equal(events[0].reviewCapsule.digest, out.review_capsule.digest);
  assert.match(out.review_capsule.digest, /^[a-f0-9]{64}$/);
  assert.equal(out.review_capsule.files[0].old_sha256, sha(GAME));
  assert.equal(out.review_capsule.files[0].new_sha256, out.files[0].new_sha256);
  assert.match(out.review_capsule.files[0].preview.before, /move\(speed\)/);
  assert.match(out.review_capsule.files[0].preview.after, /draw\(\)/);
  assert.equal(JSON.stringify(out.review_capsule).includes('secret'), false);
  assert.equal(ws.calls.length, 0);
  assert.equal(await ws.read('src/game.js'), GAME);
});

test('a storage failure in the middle of the commit rolls the whole batch back', async () => {
  const ws = await workspace({ 'a.js': 'a\n', 'b.js': 'b\n' });
  const snapshot = await ws.store.getSnapshot();
  ws.storage.control.puts = 0;
  ws.storage.control.failOnPut = 5; // after blobs and the first file row, history and revision are written
  const out = await applyWorkspaceEdits({ coordinator: ws.coordinator, edits: [
    { path: 'a.js', expected_sha256: sha('a\n'), new_content: 'A\n' },
    { path: 'b.js', expected_sha256: sha('b\n'), new_content: 'B\n' }
  ] });
  ws.storage.control.failOnPut = null;
  assert.equal(out.status, 'rejected');
  assert.equal(out.errors[0].detail, 'SIMULATED_STORAGE_FAILURE');
  assert.equal(await ws.read('a.js'), 'a\n');
  assert.equal(await ws.read('b.js'), 'b\n');
  assert.deepEqual(await ws.store.getSnapshot(), snapshot);
  assert.equal((await ws.store.listRevisions()).length, snapshot.revision);
});

test('the store re-checks hashes inside its transaction, so a concurrent write between plan and commit rejects all', async () => {
  const ws = await workspace({ 'a.js': 'a\n', 'b.js': 'b\n' });
  const racing = { ...ws.coordinator, applyWorkspaceEdits: async input => {
    await ws.store.writeFile({ path: 'b.js', content: 'other\n', mode: 'replace', expectedSha256: sha('b\n') });
    return ws.store.applyEdits(input);
  } };
  const out = await applyWorkspaceEdits({ coordinator: racing, edits: [
    { path: 'a.js', expected_sha256: sha('a\n'), new_content: 'A\n' },
    { path: 'b.js', expected_sha256: sha('b\n'), new_content: 'B\n' }
  ] });
  assert.equal(out.status, 'rejected');
  assert.equal(out.errors[0].detail, 'PROJECT_WORKSPACE_CONCURRENT_MODIFICATION');
  assert.equal(await ws.read('a.js'), 'a\n');
  assert.equal(await ws.read('b.js'), 'other\n');
});

test('a replayed batch id returns the original receipt; a different batch under the same id conflicts', async () => {
  const ws = await workspace({ 'a.js': 'a\n' });
  const edits = [{ path: 'a.js', op: 'replace', expectedSha256: sha('a\n'), content: 'A\n' }];
  const first = await ws.store.applyEdits({ batchId: '1'.repeat(32), edits });
  const again = await ws.store.applyEdits({ batchId: '1'.repeat(32), edits });
  assert.equal(again.replayed, true);
  assert.equal(again.revision, first.revision);
  await assert.rejects(() => ws.store.applyEdits({ batchId: '1'.repeat(32), edits: [{ ...edits[0], content: 'Z\n' }] }), /EDIT_BATCH_ID_CONFLICT/);
});

test('large files are read completely through the bounded read API before a diff applies', async () => {
  const body = Array.from({ length: 4000 }, (_, i) => 'line ' + i).join('\n') + '\n';
  const ws = await workspace({ 'big.js': body });
  const out = await applyWorkspaceEdits({ coordinator: ws.coordinator, edits: [
    { path: 'big.js', expected_sha256: sha(body), unified_diff: '@@ -3999,2 +3999,2 @@\n line 3998\n-line 3999\n+LAST\n' }
  ] });
  assert.equal(out.status, 'applied');
  const stored = await ws.store.readFile({ path: 'big.js', offset: body.length - 30, maxChars: 100 });
  assert.match(stored.content, /line 3998\nLAST\n$/);
});

test('the registry exposes workspace_apply_edits with its schema under the workspace capabilities', async () => {
  const ws = await workspace();
  const registry = new ToolRegistry().register(createWorkspaceApplyEditsTool({ coordinator: ws.coordinator }));
  const listed = registry.listForModel({ capabilities: ['workspace.read', 'workspace.write', 'workspace.history.read', 'workspace.delete'] });
  const tool = listed.find(t => t.name === 'workspace_apply_edits');
  assert.ok(tool);
  assert.deepEqual(tool.inputSchema.required, ['edits']);
  assert.match(tool.description, /unified_diff/);
  assert.equal(registry.listForModel({ capabilities: ['workspace.read'] }).some(t => t.name === 'workspace_apply_edits'), false, 'read-only runs never see it');
  assert.equal(validateToolArguments(tool.inputSchema, { edits: [{ path: 'a.js', expected_sha256: null, new_content: 'x', extra: 1 }] }).code, 'ADDITIONAL_PROPERTY_NOT_ALLOWED');
  assert.equal(toolCallSubject('workspace_apply_edits', { edits: [{ path: 'src/game.js' }, { path: 'b.js' }] }), 'src/game.js +1');
});

test('the agent loop dispatches workspace_apply_edits from a mocked model and journals the receipt', async () => {
  const ws = await workspace({ 'src/game.js': GAME });
  const registry = new ToolRegistry().register(createWorkspaceApplyEditsTool({ coordinator: ws.coordinator }));
  const seen = [];
  let turn = 0;
  const model = { complete: async ({ messages, tools }) => {
    seen.push({ tools: (tools ?? []).map(t => t.name), last: messages[messages.length - 1] });
    return ++turn === 1
      ? { kind: 'tool_calls', calls: [{ id: 'edit-1', name: 'workspace_apply_edits', arguments: { edits: [
        { path: 'src/game.js', expected_sha256: sha(GAME), unified_diff: '@@ -1 +1 @@\n-const speed = 1;\n+const speed = 2;\n' },
        { path: 'src/new.js', expected_sha256: null, new_content: 'export {};\n' }
      ] } }] }
      : { kind: 'final', text: 'Speed doubled.' };
  } };
  const result = await runAgent({ runId: 'apply-edits-loop', goal: 'Make the game faster', model, registry,
    authorizeTool: async () => ({ allowed: true }), answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text } });
  assert.equal(result.status, 'completed');
  assert.ok(seen[0].tools.includes('workspace_apply_edits'));
  const receipt = result.receipts.find(r => r.kind === 'tool' && r.name === 'workspace_apply_edits');
  assert.equal(receipt.status, 'ok');
  assert.equal(receipt.output.status, 'applied');
  assert.deepEqual(workspaceEditsChangedPaths(receipt), [{ path: 'src/game.js', operation: 'write' }, { path: 'src/new.js', operation: 'write' }]);
  assert.equal(await result.journal.verify(), true);
  assert.match(JSON.stringify(seen[1].last.content), /"status":"applied"/);
  assert.equal(await ws.read('src/game.js'), GAME.replace('speed = 1', 'speed = 2'));
  // A successful batch after a build makes that build stale; a rejected or dry run does not.
  const build = { kind: 'tool', status: 'ok', name: 'project_build', output: { schema: 'nyaninja/project-build-result/v1', mode: 'build' } };
  assert.equal(latestBuildLedger([build, receipt]).changedAfter, true);
  assert.equal(latestBuildLedger([build, { ...receipt, output: { status: 'rejected', files: [] } }]).changedAfter, false);
});


test('dry_run fails closed when the coordinator cannot pin a workspace revision', async () => {
  const ws = await workspace({ 'src/game.js': GAME });
  const coordinator = { ...ws.coordinator };
  delete coordinator.getWorkspaceSnapshot;
  const out = await applyWorkspaceEdits({ coordinator, dryRun: true, edits: [
    { path: 'src/game.js', expected_sha256: sha(GAME), new_content: GAME + 'draw();\n' }
  ] });
  assert.equal(out.status, 'rejected');
  assert.equal(out.errors[0].code, 'WORKSPACE_REVISION_UNAVAILABLE');
  assert.equal(ws.calls.length, 0);
  assert.equal(await ws.read('src/game.js'), GAME);
});

test('dry_run rejects a workspace revision change while the review is being prepared', async () => {
  const ws = await workspace({ 'src/game.js': GAME });
  let reads = 0;
  ws.coordinator.getWorkspaceSnapshot = async () => {
    reads++;
    const snapshot = await ws.store.getSnapshot();
    return { ...snapshot, revision: reads === 1 ? snapshot.revision : snapshot.revision + 1 };
  };
  const out = await applyWorkspaceEdits({ coordinator: ws.coordinator, dryRun: true, edits: [
    { path: 'src/game.js', expected_sha256: sha(GAME), new_content: GAME + 'draw();\n' }
  ] });
  assert.equal(out.status, 'rejected');
  assert.equal(out.applied, false);
  assert.equal(out.errors[0].code, 'WORKSPACE_REVISION_CHANGED_DURING_REVIEW');
  assert.equal(ws.calls.length, 0);
  assert.equal(await ws.read('src/game.js'), GAME);
});

test('tool model output carries the review capsule and explicit approval boundary', async () => {
  const ws = await workspace({ 'src/game.js': GAME });
  const tool = createWorkspaceApplyEditsTool({ coordinator: ws.coordinator });
  const output = await tool.execute({ dry_run: true, edits: [
    { path: 'src/game.js', expected_sha256: sha(GAME), new_content: GAME + 'draw();\n' }
  ] });
  const modelOutput = tool.toModelOutput({ output, receipt: { id: 'r1' } });
  assert.equal(modelOutput.status, 'validated');
  assert.equal(modelOutput.applied, false);
  assert.equal(modelOutput.base_revision, 1);
  assert.equal(modelOutput.review_capsule.digest, output.review_capsule.digest);
  assert.match(modelOutput.next, /explicit approval/i);
  assert.equal(ws.calls.length, 0);
});

test('exact replacement mode edits a large file through the same bounded-read and atomic CAS path', async () => {
  const body = 'prefix\n' + 'x'.repeat(200_000) + '\nneedle\nsuffix';
  const ws = await workspace({ 'large.js': body });
  const out = await applyWorkspaceEdits({ coordinator: ws.coordinator, edits: [
    { path: 'large.js', expected_sha256: sha(body), replace: { old_string: 'needle', new_string: 'changed' } }
  ] });
  assert.equal(out.status, 'applied');
  assert.equal(out.files[0].matches, 1);
  assert.equal(out.files[0].old_sha256, sha(body));
  assert.equal(out.files[0].new_sha256, sha(body.replace('needle', 'changed')));
  const stored = await ws.store.readFile({ path: 'large.js', offset: 199_990, maxChars: 100 });
  assert.match(stored.content, /changed\nsuffix$/);
});

test('missing or ambiguous exact replacements reject the whole batch without writing', async () => {
  const ws = await workspace({ 'a.js': 'same same\n', 'b.js': 'before\n' });
  const out = await applyWorkspaceEdits({ coordinator: ws.coordinator, edits: [
    { path: 'a.js', expected_sha256: sha('same same\n'), replace: { old_string: 'same', new_string: 'new' } },
    { path: 'b.js', expected_sha256: sha('before\n'), replace: { old_string: 'missing', new_string: 'x' } }
  ] });
  assert.equal(out.status, 'rejected');
  assert.equal(out.applied, false);
  assert.equal(await ws.read('a.js'), 'same same\n');
  assert.equal(await ws.read('b.js'), 'before\n');
  assert.ok(out.errors.some(error => error.code === 'REPLACE_MATCH_NOT_UNIQUE'));
  assert.ok(out.errors.some(error => error.code === 'REPLACE_MATCH_NOT_FOUND'));
});


test('workspace_edit_file uses the atomic store and makes a prior build stale', async () => {
  const ws = await workspace({ 'src/game.js': GAME });
  const { createWorkspaceEditTools } = await import('../src/tools/workspace-edit.mjs');
  const [tool] = createWorkspaceEditTools({ projectCoordinator: ws.coordinator });
  const output = await tool.execute({
    path: 'src/game.js', expectedSha256: sha(GAME),
    oldString: 'const speed = 1', newString: 'const speed = 2'
  });
  assert.equal(output.status, 'applied');
  assert.equal(await ws.read('src/game.js'), GAME.replace('speed = 1', 'speed = 2'));
  const receipt = { kind: 'tool', status: 'ok', name: 'workspace_edit_file', output };
  assert.deepEqual(workspaceEditsChangedPaths(receipt), [{ path: 'src/game.js', operation: 'write' }]);
  assert.equal(latestBuildLedger([
    { kind: 'tool', status: 'ok', name: 'project_build', output: { schema: 'nyaninja/project-build-result/v1', mode: 'build' } },
    receipt
  ]).changedAfter, true);
});
