import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { runPolicy, memoryIdempotencyStore } from '../src/core/agent-loop.mjs';

const calls = (...names) => ({ kind: 'tool_calls', calls: names.map(name => ({ name, arguments: {} })) });
const base = {
  goal: 'Repair the package entry point and verify it',
  authorizeTool: async () => ({ allowed: true }),
  answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text }
};

test('a failed package check defers a stale write, informs replanning and clears after a real recheck', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'operator-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'package.json');
  await writeFile(file, '{"main":"missing.js"}');
  await writeFile(join(dir, 'index.js'), 'export default 1;');
  const read = async () => JSON.parse(await readFile(file, 'utf8'));
  let revision = 0;
  const registry = new ToolRegistry();
  for (const [name, execute] of Object.entries({
    check_package: async () => ({ exitCode: (await read()).main === 'index.js' && (await readFile(join(dir,'index.js'),'utf8')).length ? 0 : 1 }),
    inspect_package: read,
    repair_package: async () => {
      await writeFile(file, '{"main":"index.js"}');
      return { revision: ++revision };
    }
  })) registry.register({ name, description: name, execute, risk: name === 'repair_package' ? 'write' : 'read',
    capabilities: ['project.files'], idempotency: 'per_call' });
  const runtime = createNyaNinjaRuntime({ runId: 'package-feedback' });
  const events = [];
  const result = await runtime.runAgent({
    ...base, registry, getWorkspaceRevision: async () => revision, onEvent: e => events.push(e),
    model: { complete: async ({ messages }) => {
      const last = messages.filter(m => m.role === 'tool').at(-1);
      if (!last) return calls('check_package', 'repair_package');
      const { output, reason } = JSON.parse(last.content);
      if (reason === 'REPLAN_AFTER_FAILED_CHECK' && messages.some(m => m.role === 'system' && m.content.includes('EXECUTION RECOVERY ENVELOPE') && m.content.includes('inspect_package') && m.content.includes('strategyReceiptId'))) return calls('inspect_package');
      if (output?.main === 'missing.js') return calls('repair_package');
      if (output?.revision) return calls('check_package');
      if (output?.exitCode === 0) return { kind: 'final', text: 'Entry point verified.' };
      throw new Error('UNEXPECTED_FEEDBACK');
    } }
  });
  assert.equal(result.status, 'completed', result.reason);
  assert.equal(revision, 1);
  assert.deepEqual(result.receipts.filter(r => r.kind === 'tool').map(r => r.name),
    ['check_package','inspect_package','repair_package','check_package']);
  const views = result.receipts.filter(r => r.kind === 'model').map(r => r.input.readiness);
  assert.equal(views[1].level, 'cautious');
  assert.equal(views[1].journalStatus, 'divergence_detected');
  assert.ok(views[1].probe.includes('inspect_latest_failure_receipt'));
  assert.equal(views.at(-1).level, 'normal');
  assert.equal(views.at(-1).unresolved, 0);
  assert.ok(events.some(e => e.counts?.RESOLVED === 1));
  assert.equal(await runtime.journal.verify(), true);
});

test('protective sensor between planning and dispatch preserves budget and resumes without replay', async () => {
  let stored = null, risk = false, writes = 0;
  const store = {
    get: async () => stored,
    save: async ({ checkpoint }) => (stored = { saved: true, version: (stored?.version ?? 0)+1, checkpoint }),
    clear: async () => { stored = null; return { cleared: true }; }
  };
  const runtime = createNyaNinjaRuntime({ runId: 'hold', agentCheckpointStore: store,
    getMissionPostureSignals: async () => [{ id: 'resource', score: risk ? 98 : 0 }] });
  const registry = new ToolRegistry().register({ name: 'repair', description: 'repair', risk: 'write',
    execute: async () => ({ writes: ++writes }) });
  const input = { ...base, registry, policy: runPolicy({ maxSteps: 3, maxToolCalls: 2 }),
    model: { complete: async ({ step }) => {
      risk = step === 1;
      return step === 3 ? { kind: 'final', text: 'Done' } : calls('repair');
    } } };
  const paused = await runtime.runAgent(input);
  assert.equal(paused.reason, 'MISSION_PROTECTIVE_HOLD');
  assert.equal(writes, 0);
  assert.equal(stored.checkpoint.nextStep, 2);
  assert.equal(stored.checkpoint.toolCalls, 1);
  assert.ok(stored.checkpoint.remainingActiveMs <= input.policy.maxRunMs);
  risk = false;
  assert.equal((await runtime.runAgent(input)).status, 'completed');
  assert.equal(writes, 1);
  assert.equal(stored, null);
});

test('corrupt journal blocks before spending a model call', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'broken' });
  const receipt = await runtime.journal.append({ kind: 'tool', name: 'check', status: 'failed', output: { exitCode: 1 } });
  receipt.output.exitCode = 0;
  let requests = 0;
  const result = await runtime.runAgent({ ...base, registry: new ToolRegistry(), model: { complete: async () => requests++ } });
  assert.equal(result.reason, 'JOURNAL_INTEGRITY_INVALID');
  assert.equal(requests, 0);
});

test('ambiguous writes fence alternatives through restart until the exact operation is reconciled', async () => {
  const { memoryIdempotencyStore } = await import('../src/core/agent-loop.mjs');
  const idempotency = memoryIdempotencyStore();
  let writes = 0, inspections = 0, correct = false;
  const registry = new ToolRegistry()
    .register({ name: 'write_file', description: 'Write a file', risk: 'write',
      execute: async () => { writes++; throw new Error('TOOL_TIMEOUT_UNKNOWN'); },
      reconcile: async (_, { operationId }) => ({
        status: 'completed', output: { saved: true }, evidence: { operationId: correct ? operationId : 'other' }
      }) })
    .register({ name: 'replace_file', description: 'Overwrite a file', risk: 'write',
      execute: async () => ({ writes: ++writes }) })
    .register({ name: 'inspect_file', description: 'Inspect a file', risk: 'read',
      execute: async () => ({ inspections: ++inspections }) });
  const runtime = createNyaNinjaRuntime({ runId: 'ambiguous', idempotency });
  const attempt = (target, ...names) => target.runAgent({ ...base, registry, policy: runPolicy({ maxSteps: 1 }),
    model: { complete: async () => calls(...names) } });
  assert.equal((await attempt(runtime, 'write_file')).dispatchPaused, true);
  const resumed = createNyaNinjaRuntime({ runId: 'ambiguous', idempotency, journal: runtime.journal });
  const held = await attempt(resumed, 'inspect_file', 'write_file', 'replace_file');
  assert.equal(held.receipts.find(r => r.name === 'dispatch_deferred').output.reason, 'EFFECT_RECONCILIATION_REQUIRED');
  assert.equal(inspections, 1);
  assert.equal(writes, 1);
  correct = true;
  const resolved = await attempt(resumed, 'write_file');
  assert.ok(resolved.receipts.some(r => r.status === 'duplicate' && r.output.reconciled));
  assert.equal(resolved.dispatchPaused, undefined);
  assert.equal(writes, 1);
  await attempt(resumed, 'replace_file');
  assert.equal(writes, 2);
  assert.equal(await resumed.journal.verify(), true);
});

test('evidence that an unknown write never landed unblocks a later explicit retry without replaying the original call', async () => {
  const idempotency = memoryIdempotencyStore();
  let writes = 0, applied = false;
  const registry = new ToolRegistry()
    .register({
      name: 'write_file', description: 'Write a file', risk: 'write',
      execute: async () => { writes++; if (!applied) throw new Error('TOOL_TIMEOUT_UNKNOWN'); return { saved: true }; },
      reconcile: async (_, { operationId }) => applied
        ? { status: 'completed', output: { saved: true }, evidence: { operationId, state: 'committed' } }
        : { status: 'not_applied', evidence: { operationId, state: 'not_applied' } }
    });
  const runtime = createNyaNinjaRuntime({ runId: 'unknown-not-applied', idempotency });
  const attempt = (...names) => runtime.runAgent({
    ...base, registry, policy: runPolicy({ maxSteps: 1 }),
    model: { complete: async () => calls(...names) }
  });
  const first = await attempt('write_file');
  assert.equal(writes, 1);
  assert.equal(first.dispatchPaused, undefined, 'not_applied evidence closes the pending write fence');
  assert.ok(first.receipts.some(receipt => receipt.output?.effectState === 'not_applied' && receipt.output?.reconciled === true));
  applied = true;
  const retry = await attempt('write_file');
  assert.equal(writes, 2, 'an explicit retry is allowed only after not_applied reconciliation');
  assert.equal(retry.receipts.find(receipt => receipt.name === 'write_file' && receipt.status === 'ok')?.status, 'ok');
});

test('explicit unknown output cannot be converted into a successful write by switching call keys', async () => {
  let writes = 0;
  const registry = new ToolRegistry().register({ name: 'write_file', description: 'Store a file',
    risk: 'write', idempotency: 'per_call', execute: async () => { writes++; return { status: 'unknown' }; } });
  const result = await createNyaNinjaRuntime({ runId: 'unknown-output' }).runAgent({
    ...base, registry, policy: runPolicy({ maxSteps: 2 }), model: { complete: async () => calls('write_file') }
  });
  assert.equal(writes, 1);
  assert.equal(result.dispatchPaused, true);
  assert.equal(result.receipts.find(r => r.kind === 'tool').status, 'unknown');
  assert.equal(result.receipts.find(r => r.name === 'dispatch_deferred').output.reason, 'EFFECT_RECONCILIATION_REQUIRED');
});
