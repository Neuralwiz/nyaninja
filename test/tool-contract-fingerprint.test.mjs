import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ToolRegistry, toolContractDigest } from '../src/core/tool-registry.mjs';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';
import { runAgent, memoryIdempotencyStore, runPolicy } from '../src/core/agent-loop.mjs';

const answerPolicy = { validate: async () => ({ ok: true }), strip: async value => value };
const authorizeTool = async () => ({ allowed: true });

test('tool contract digest is stable, semantic and independent of runtime availability', () => {
  const base = {
    name: 'contract_reader', version: '1.0.0', description: 'Read project state',
    risk: 'read', capabilities: ['project.read'], effects: [],
    inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
    execute: async () => ({ ok: true })
  };
  const registry = new ToolRegistry().register(base);
  const first = registry.get('contract_reader').contractDigest;
  assert.match(first, /^[a-f0-9]{64}$/);
  registry.setAvailability('contract_reader', false, 'SOURCE_ADAPTER_NOT_CONFIGURED');
  assert.equal(registry.get('contract_reader').availability, false);
  assert.equal(registry.get('contract_reader').availabilityReason, 'SOURCE_ADAPTER_NOT_CONFIGURED');
  assert.equal(registry.get('contract_reader').contractDigest, first, 'runtime readiness does not mutate the stable tool contract');
  registry.setAvailability('contract_reader', true);
  assert.equal(registry.get('contract_reader').availabilityReason, null, 're-enabling clears a stale blocker');
  assert.equal(registry.listForModel({ includeUnavailable: true })[0].contractDigest, first);
  assert.notEqual(toolContractDigest({ ...base, description: 'Read a different project state' }), first);
  assert.notEqual(toolContractDigest({ ...base, risk: 'write' }), first);
});

test('RunJournal persists and validates tool contract digests', async () => {
  const store = memoryJournalStore();
  const journal = new RunJournal({ runId: 'contract-journal', store });
  await journal.append({ kind: 'tool', name: 'contract_reader', status: 'ok', contractDigest: 'a'.repeat(64), input: {}, output: { ok: true } });
  assert.equal(journal.entries[0].contractDigest, 'a'.repeat(64));
  assert.equal(await journal.verify(), true);
  await assert.rejects(() => journal.append({ kind: 'tool', name: 'bad_digest', contractDigest: 'not-a-digest' }), /JOURNAL_TOOL_CONTRACT_DIGEST_INVALID/);
  const hydrated = new RunJournal({ runId: 'contract-journal', store });
  await hydrated.hydrate();
  assert.equal(await hydrated.verify(), true);
});

test('legacy completed idempotency output without a contract identity is quarantined, never replayed', async () => {
  const runId = 'legacy-contract-recovery';
  const toolName = 'external_write';
  const args = { record: 'legacy-1' };
  const serializedArguments = JSON.stringify(args);
  const key = 'act_' + createHash('sha256').update(runId + ':' + toolName + ':' + serializedArguments).digest('hex').slice(0, 32);
  const idempotency = memoryIdempotencyStore();
  await idempotency.create(key, {
    runId, status: 'completed', executionId: 'old-execution', operationId: key,
    tool: toolName, arguments: args, output: { committed: true, oldRemoteId: 'must-not-replay' }
  });
  let executions = 0;
  let modelCalls = 0;
  const registry = new ToolRegistry().register({
    name: toolName, description: 'Perform an external write', risk: 'write',
    execute: async () => { executions++; return { committed: true }; }
  });
  const model = {
    complete: async () => {
      modelCalls++;
      if (modelCalls === 1) return { kind: 'tool_calls', calls: [{ id: 'legacy-call', name: toolName, arguments: args }] };
      return { kind: 'final', text: 'The old result is not trusted.' };
    }
  };
  const result = await runAgent({
    runId, goal: 'Recover a prior write safely', model, registry, authorizeTool,
    answerPolicy, idempotency, policy: runPolicy({ maxSteps: 2 })
  });
  assert.equal(result.status, 'completed');
  assert.equal(executions, 0, 'a changed or unidentified operation is never replayed or re-executed');
  assert.ok(result.receipts.some(receipt => receipt.status === 'unknown' && receipt.output?.reason === 'LEGACY_RECEIPT_WITHOUT_CONTRACT_IDENTITY'));
  assert.equal((await idempotency.get(key)).status, 'completed', 'the original immutable terminal record is not rewritten');
});
