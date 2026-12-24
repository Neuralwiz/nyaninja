import test from 'node:test';
import assert from 'node:assert/strict';
import {
  composeSourceInspectAllowlist,
  isSourceInspectToolAllowed,
  SOURCE_INSPECT_DENIED_TOOLS
} from '../src/core/source-inspect-allowlist.mjs';
import { runAgent } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });

test('inspect allowlist keeps read tools and excludes writeback, commit and mutation', () => {
  const known = composeSourceInspectAllowlist({ repositoryKnown: true });
  assert.deepEqual(known, [
    'github_diagnose_source',
    'github_inspect_public_source',
    'github_inspect_source',
    'github_connection_check',
    'update_plan'
  ]);
  const unknown = composeSourceInspectAllowlist({ repositoryKnown: false });
  assert.equal(unknown.includes('github_list_repositories'), true);
  for (const name of SOURCE_INSPECT_DENIED_TOOLS) {
    assert.equal(isSourceInspectToolAllowed(name, unknown), false);
  }
  assert.equal(isSourceInspectToolAllowed('github_writeback_prepare', known), false);
  assert.equal(isSourceInspectToolAllowed('mission_commit_plan', known), false);
});

test('agent dispatch blocks write tools even when the model requests them', async () => {
  let wrote = 0;
  const registry = new ToolRegistry()
    .register({
      name: 'github_inspect_public_source', description: 'Read public source', risk: 'read',
      capabilities: ['github.repositories.read'],
      execute: async () => ({ status: 'ok', sourceRead: true })
    })
    .register({
      name: 'github_writeback_prepare', description: 'Prepare writeback', risk: 'read',
      capabilities: ['github.repositories.read'],
      execute: async () => { wrote += 1; return { status: 'ok' }; }
    });
  const result = await runAgent({
    runId: 'inspect-allowlist-deny',
    goal: 'Inspect source without writing',
    registry,
    authorizeTool: allow,
    answerPolicy,
    toolCapabilities: ['github.repositories.read'],
    toolNameAllowlist: composeSourceInspectAllowlist({ repositoryKnown: true }),
    model: {
      complete: async ({ tools }) => {
        assert.equal(tools.some(tool => tool.name === 'github_writeback_prepare'), false);
        return { kind: 'tool_calls', calls: [{ id: 'write-1', name: 'github_writeback_prepare', arguments: {} }] };
      }
    }
  });
  assert.equal(wrote, 0);
  assert.ok(result.receipts.some(receipt => receipt.name === 'github_writeback_prepare' && receipt.status === 'blocked' &&
    receipt.output?.reason === 'SOURCE_INSPECT_TOOL_DENIED'));
});

test('named-file inspection reads the pinned file before the first model call', async () => {
  const sha = 'c'.repeat(40);
  let modelCalls = 0;
  const registry = new ToolRegistry()
    .register({
      name: 'github_diagnose_source', description: 'Diagnose source', risk: 'read',
      capabilities: ['github.repositories.read'],
      execute: async ({ repository }) => ({ status: 'ok', repository, visibility: 'public', publicRead: true, commitSha: sha })
    })
    .register({
      name: 'github_inspect_public_source', description: 'Read public source', risk: 'read',
      capabilities: ['github.repositories.read'],
      execute: async ({ repository, path, ref }) => ({
        status: 'ok', repository, path, commitSha: ref, content: 'export const loop = true;',
        startLine: 1, endLine: 1, totalLines: 1, sourceRead: true, requestedPathRead: true
      })
    });
  const result = await runAgent({
    runId: 'named-file-fast-path',
    goal: 'Read src/core/agent-loop.mjs in Neuralwiz/nyaninja',
    registry,
    authorizeTool: allow,
    answerPolicy,
    toolCapabilities: ['github.repositories.read'],
    toolNameAllowlist: composeSourceInspectAllowlist({ repositoryKnown: true }),
    initialInspection: { name: 'github_diagnose_source', arguments: { repository: 'Neuralwiz/nyaninja' } },
    deterministicNamedFile: {
      ready: true,
      repository: 'Neuralwiz/nyaninja',
      path: 'src/core/agent-loop.mjs',
      revision: null
    },
    model: {
      complete: async ({ messages }) => {
        modelCalls += 1;
        const text = JSON.stringify(messages);
        assert.match(text, /named_file_inspection|DETERMINISTIC NAMED-FILE INSPECTION/);
        assert.match(text, /export const loop = true/);
        return { kind: 'final', text: 'The file exports loop.' };
      }
    }
  });
  assert.equal(result.status, 'completed');
  assert.equal(modelCalls, 1);
  assert.equal(result.receipts.filter(receipt => receipt.kind === 'tool' && receipt.status === 'ok').length, 2);
  assert.ok(result.receipts.some(receipt => receipt.name === 'named_file_inspection' && receipt.output?.sourceRead === true &&
    receipt.output?.commitSha === sha && receipt.output?.pinnedSha === sha));
});

test('inspect allowlist blocks update_plan when plan persistence is off', async () => {
  const registry = new ToolRegistry();
  const result = await runAgent({
    runId: 'inspect-plan-denied',
    goal: 'Inspect source without plan writes',
    registry,
    authorizeTool: allow,
    answerPolicy,
    missionMemory: true,
    toolCapabilities: ['github.repositories.read'],
    toolNameAllowlist: composeSourceInspectAllowlist({ repositoryKnown: true, planPersistence: false }),
    model: {
      complete: async ({ tools }) => {
        assert.equal(tools.some(tool => tool.name === 'update_plan'), false);
        if (!globalThis.__inspectPlanDenied) {
          globalThis.__inspectPlanDenied = true;
          return { kind: 'tool_calls', calls: [{ id: 'plan-1', name: 'update_plan', arguments: { plan: [{ title: 'Read file', status: 'in_progress' }] } }] };
        }
        return { kind: 'final', text: 'Plan writes stayed blocked.' };
      }
    }
  });
  assert.ok(result.receipts.some(receipt => receipt.name === 'update_plan' && receipt.status === 'blocked' &&
    receipt.output?.reason === 'SOURCE_INSPECT_TOOL_DENIED'));
  assert.equal(result.receipts.some(receipt => receipt.name === 'update_plan' && receipt.status === 'ok'), false);
});

test('update_plan on the inspect path stays inside mission memory', async () => {
  const registry = new ToolRegistry();
  let turns = 0;
  const result = await runAgent({
    runId: 'inspect-plan-memory-only',
    goal: 'Owner goal stays locked',
    registry,
    authorizeTool: allow,
    answerPolicy,
    missionMemory: true,
    toolCapabilities: ['github.repositories.read'],
    toolNameAllowlist: composeSourceInspectAllowlist({ repositoryKnown: true }),
    model: {
      complete: async ({ tools }) => {
        turns += 1;
        assert.equal(tools.some(tool => tool.name === 'update_plan'), true);
        assert.equal(tools.some(tool => tool.name === 'github_writeback_prepare'), false);
        if (turns === 1) {
          return { kind: 'tool_calls', calls: [{ id: 'plan-1', name: 'update_plan', arguments: { goal: 'Hijacked goal', plan: [{ title: 'Inspect', status: 'in_progress' }] } }] };
        }
        return { kind: 'final', text: 'Plan recorded.' };
      }
    }
  });
  const plan = result.receipts.find(receipt => receipt.name === 'update_plan' && receipt.status === 'ok');
  assert.equal(plan?.output?.goal, 'Owner goal stays locked');
  assert.ok(plan?.output?.corrections?.includes('OWNER_GOAL_LOCKED'));
});

test('named-file evidence rejects a read whose commit differs from the diagnosed pin', async () => {
  const diagnoseSha = 'a'.repeat(40);
  const inspectSha = 'b'.repeat(40);
  const registry = new ToolRegistry()
    .register({
      name: 'github_diagnose_source', description: 'Diagnose source', risk: 'read',
      capabilities: ['github.repositories.read'],
      execute: async ({ repository }) => ({ status: 'ok', repository, visibility: 'public', publicRead: true, commitSha: diagnoseSha })
    })
    .register({
      name: 'github_inspect_public_source', description: 'Read public source', risk: 'read',
      capabilities: ['github.repositories.read'],
      execute: async ({ repository, path, ref }) => ({
        status: 'ok', repository, path, commitSha: inspectSha, content: 'moved tip',
        startLine: 1, endLine: 1, totalLines: 1, sourceRead: true, requestedPathRead: true, requestedRef: ref
      })
    });
  const result = await runAgent({
    runId: 'named-file-sha-mismatch',
    goal: 'Read src/core/agent-loop.mjs in Neuralwiz/nyaninja',
    registry,
    authorizeTool: allow,
    answerPolicy,
    toolCapabilities: ['github.repositories.read'],
    toolNameAllowlist: composeSourceInspectAllowlist({ repositoryKnown: true }),
    initialInspection: { name: 'github_diagnose_source', arguments: { repository: 'Neuralwiz/nyaninja' } },
    deterministicNamedFile: {
      ready: true,
      repository: 'Neuralwiz/nyaninja',
      path: 'src/core/agent-loop.mjs',
      revision: null
    },
    model: {
      complete: async ({ messages }) => {
        const text = JSON.stringify(messages);
        assert.match(text, /STALE_SNAPSHOT|was not read/);
        assert.doesNotMatch(text, /moved tip/);
        return { kind: 'final', text: 'The named file was not read at the pinned commit.' };
      }
    }
  });
  const evidence = result.receipts.find(receipt => receipt.name === 'named_file_inspection')?.output;
  assert.equal(evidence?.sourceRead, false);
  assert.equal(evidence?.stale, true);
  assert.equal(evidence?.pinnedSha, diagnoseSha);
  assert.equal(evidence?.commitSha, inspectSha);
  assert.equal(evidence?.reason, 'STALE_SNAPSHOT');
});
