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
  assert.ok(result.receipts.some(receipt => receipt.name === 'named_file_inspection' && receipt.output?.sourceRead === true));
});
