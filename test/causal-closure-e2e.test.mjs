import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { composeMissionIntelligence, formatMissionIntelligence } from '../src/core/closed-loop-decision.mjs';
import { focusMissionTools } from '../src/core/mission-tool-focus.mjs';
import { classifyEngineeringCheck } from '../src/core/investigation-target.mjs';
import { constructionFinishGuard, constructionState } from '../src/core/construction-finish-guard.mjs';
import { composeObservationWorkingSet } from '../src/core/investigation-target.mjs';
import { projectPriorMissionReceipts } from '../src/core/mission-run-continuity.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const allow = async () => ({ allowed: true });
const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const digestA = 'a'.repeat(64);
const digestB = 'b'.repeat(64);

function intelligenceText(messages) {
  return messages.filter(message => message.role === 'system' && typeof message.content === 'string')
    .map(message => message.content).join('\n');
}

test('A: a misleading filename and failing check change the next probe', async () => {
  const files = {
    'src/decoy.mjs': 'export const route = "looks-relevant";\n',
    'src/cause.mjs': 'export function normalize(value) { return value; }\n'
  };
  let revision = 1;
  const registry = new ToolRegistry();
  registry.register({
    name: 'workspace_read_file', risk: 'read', capabilities: ['workspace.read'], effects: ['workspace.read'],
    description: 'Read a project file.',
    execute: async ({ path }) => {
      if (!(path in files)) throw new Error('PATH_NOT_IN_WORKSPACE');
      return { path, content: files[path], sha256: sha(files[path]), workspaceRevision: revision };
    }
  });
  registry.register({
    name: 'workspace_search', risk: 'read', capabilities: ['workspace.read'], effects: ['workspace.read'],
    description: 'Search the project.',
    execute: async ({ query }) => ({
      query, hits: Object.entries(files).filter(([, content]) => content.includes(query)).map(([path]) => ({ path })),
      workspaceRevision: revision
    })
  });
  registry.register({
    name: 'workspace_write_file', risk: 'write', capabilities: ['workspace.write'], effects: ['workspace.write'],
    description: 'Write a project file.',
    execute: async ({ path, content }) => {
      files[path] = content;
      revision += 1;
      return { path, sha256: sha(content), workspaceRevision: revision };
    }
  });
  registry.register({
    name: 'run_tests', risk: 'read', capabilities: ['workspace.read'], effects: ['workspace.read'],
    description: 'Run the frozen tests.',
    execute: async () => files['src/cause.mjs'].includes('trim')
      ? { exitCode: 0, status: 'passed' }
      : { exitCode: 1, status: 'failed', stderr: 'src/cause.mjs:1 expected trim' }
  });

  const probes = [];
  let sawFailedCheck = false;
  const result = await runAgent({
    runId: 'e2e-misleading-cause',
    goal: 'Repair the route normalizer in src/decoy.mjs',
    registry,
    toolCapabilities: ['workspace.read', 'workspace.write'],
    authorizeTool: allow,
    answerPolicy,
    missionMemory: true,
    workspaceRevision: 1,
    getWorkspaceRevision: async () => revision,
    model: {
      complete: async ({ messages, tools }) => {
        const intel = intelligenceText(messages);
        const names = tools.map(tool => tool.name);
        if (!probes.includes('decoy')) {
          probes.push('decoy');
          return { kind: 'tool_calls', calls: [{ name: 'workspace_read_file', arguments: { path: 'src/decoy.mjs' } }] };
        }
        if (!probes.includes('first-check')) {
          probes.push('first-check');
          return { kind: 'tool_calls', calls: [{ name: 'run_tests', arguments: {} }] };
        }
        if (!sawFailedCheck) {
          sawFailedCheck = /check_failed|diagnose|workspace_search/.test(intel);
          assert.equal(sawFailedCheck, true, 'a failing check must change the next decision context');
          assert.equal(names[0] === 'workspace_write_file', false);
          probes.push('search');
          return { kind: 'tool_calls', calls: [{ name: 'workspace_search', arguments: { query: 'normalize' } }] };
        }
        if (!probes.includes('cause')) {
          probes.push('cause');
          return { kind: 'tool_calls', calls: [{ name: 'workspace_read_file', arguments: { path: 'src/cause.mjs' } }] };
        }
        if (!probes.includes('patch')) {
          probes.push('patch');
          return { kind: 'tool_calls', calls: [{ name: 'workspace_write_file', arguments: { path: 'src/cause.mjs', content: 'export function normalize(value) { return String(value).trim(); }\n' } }] };
        }
        if (!probes.includes('retest')) {
          probes.push('retest');
          return { kind: 'tool_calls', calls: [{ name: 'run_tests', arguments: {} }] };
        }
        return { kind: 'final', text: 'The check now passes on src/cause.mjs. Independent verification is still not_run.' };
      }
    },
    policy: runPolicy({ maxSteps: 10, maxToolCalls: 10, maxModelRetries: 0 })
  });

  assert.deepEqual(probes, ['decoy', 'first-check', 'search', 'cause', 'patch', 'retest']);
  assert.equal(result.receipts.some(row => row.name === 'run_tests' && row.output?.exitCode === 0), true);
  const snapshot = composeMissionIntelligence({ receipts: result.receipts, workspaceRevision: revision });
  assert.equal(snapshot.verify.status, 'not_run');
  assert.equal(snapshot.authority.claimsSuccess, false);
});

test('B: a failed first tool yields a different registered alternative', async () => {
  const registry = new ToolRegistry();
  registry.register({
    name: 'workspace_read_file', risk: 'read', capabilities: ['workspace.read'], effects: ['workspace.read'],
    description: 'Read a project file.',
    execute: async () => { throw new Error('PATH_NOT_IN_WORKSPACE'); }
  });
  registry.register({
    name: 'workspace_search', risk: 'read', capabilities: ['workspace.read'], effects: ['workspace.read'],
    description: 'Search the project.',
    execute: async () => ({ hits: [{ path: 'src/cause.mjs' }] })
  });
  const order = [];
  const result = await runAgent({
    runId: 'e2e-alternative-tool',
    goal: 'Find the unseen defect',
    registry,
    toolCapabilities: ['workspace.read'],
    authorizeTool: allow,
    answerPolicy,
    missionMemory: true,
    workspaceRevision: 1,
    model: {
      complete: async ({ messages, tools }) => {
        const intel = intelligenceText(messages);
        if (!order.length) {
          order.push(tools[0].name);
          return { kind: 'tool_calls', calls: [{ name: 'workspace_read_file', arguments: { path: 'src/decoy.mjs' } }] };
        }
        order.push(tools.map(tool => tool.name).join(','));
        assert.match(intel, /refuted|diagnose|cause_at:src\/decoy.mjs|Next action/);
        assert.match(intel, /workspace_search|change_strategy|diagnose/);
        return { kind: 'tool_calls', calls: [{ name: 'workspace_search', arguments: { query: 'cause' } }] };
      }
    },
    policy: runPolicy({ maxSteps: 3, maxToolCalls: 3, maxModelRetries: 0 })
  });
  assert.equal(result.receipts.some(row => row.name === 'workspace_read_file' && row.status !== 'ok'), true);
  assert.equal(result.receipts.some(row => row.name === 'workspace_search' && row.status === 'ok'), true);
});

test('C: a new run keeps prior evidence and refuses to repeat an unknown mutation', async () => {
  const priorReceipts = projectPriorMissionReceipts([{
    runId: 'oldrun',
    receipts: [
      {
        id: 'r1', seq: 1, kind: 'tool', name: 'workspace_read_file', status: 'ok', hash: digestA,
        input: { path: 'src/cause.mjs' },
        output: { path: 'src/cause.mjs', sha256: digestB, content: 'broken', workspaceRevision: 2 }
      },
      {
        id: 'r2', seq: 2, kind: 'tool', name: 'workspace_write_file', status: 'unknown', hash: 'c'.repeat(64),
        contractDigest: 'd'.repeat(64),
        input: { path: 'src/cause.mjs' },
        output: { effectRisk: 'write', idempotencyKey: 'op-9', effectState: 'reconciliation_required' }
      }
    ]
  }]);
  let wrote = false;
  const registry = new ToolRegistry();
  registry.register({
    name: 'workspace_write_file', risk: 'write', capabilities: ['workspace.write'], effects: ['workspace.write'],
    description: 'Write a project file.',
    execute: async () => { wrote = true; return { path: 'src/cause.mjs' }; }
  });
  registry.register({
    name: 'workspace_read_file', risk: 'read', capabilities: ['workspace.read'], effects: ['workspace.read'],
    description: 'Read a project file.',
    execute: async () => ({ path: 'src/cause.mjs', sha256: digestB, content: 'broken', workspaceRevision: 2 })
  });
  let presented = [];
  const result = await runAgent({
    runId: 'e2e-unknown-continue',
    goal: 'Continue the interrupted repair',
    registry,
    toolCapabilities: ['workspace.read', 'workspace.write'],
    authorizeTool: allow,
    answerPolicy,
    missionMemory: true,
    workspaceRevision: 2,
    priorMissionReceipts: priorReceipts,
    model: {
      complete: async ({ messages, tools }) => {
        presented = tools.map(tool => tool.name);
        const intel = intelligenceText(messages);
        assert.match(intel, /unknown write is still open|Next action: reconcile/);
        assert.ok(presented.includes('workspace_read_file'));
        if (messages.some(message => message.role === 'tool')) {
          return { kind: 'final', text: 'The prior write is still unknown. I re-read the file and will not mutate again until reconciliation.' };
        }
        return { kind: 'tool_calls', calls: [{ name: 'workspace_read_file', arguments: { path: 'src/cause.mjs' } }] };
      }
    },
    policy: runPolicy({ maxSteps: 3, maxToolCalls: 2, maxModelRetries: 0 })
  });
  assert.equal(wrote, false);
  assert.equal(result.receipts.some(row => row.name === 'workspace_read_file' && row.status === 'ok'), true);
  const snapshot = composeMissionIntelligence({
    receipts: result.receipts, priorReceipts, workspaceRevision: 2
  });
  assert.equal(snapshot.execute.nextAction, 'reconcile');
  assert.equal(snapshot.execute.retryAllowed, false);
  assert.ok(snapshot.observations.retained.some(item => item.path === 'src/cause.mjs'));
  assert.ok(snapshot.observations.invalidated.some(item => item.receiptId === 'oldrun:r1' && item.staleReason === 'file_mutated'));
});

test('D: a stored or exported model is not visually or physically verified, and a new revision drops prior inspection', () => {
  const goal = 'Create an original animated model of a robot and inspect the visual result';
  const stored = {
    kind: 'tool', name: 'chat_asset_compile_graph', status: 'ok',
    output: { status: 'candidate_stored', chatAsset: { assetId: 'robot-1', sha256: digestA } }
  };
  const inspection = {
    kind: 'tool', name: 'chat_asset_inspect', status: 'ok',
    output: { assetId: 'robot-1', sha256: digestA }
  };
  const revised = {
    kind: 'tool', name: 'chat_asset_compile_graph', status: 'ok',
    output: { status: 'candidate_stored', chatAsset: { assetId: 'robot-1', sha256: digestB } }
  };
  assert.equal(constructionFinishGuard([stored], { goal, available: true }).reason, 'MODEL_INSPECTION_INCOMPLETE');
  assert.equal(constructionState([stored, inspection]).visualQuality, 'not_verified');
  assert.equal(constructionState([stored, inspection]).physicalValidity, 'not_verified');
  assert.equal(constructionFinishGuard([stored, inspection, revised], { goal: goal + ' inspect', available: true }).reason, 'MODEL_INSPECTION_INCOMPLETE');
  assert.equal(constructionState([stored, inspection, revised]).inspection, null);
});

test('E: a browser interaction that changes the page invalidates the previous observation', () => {
  const snapshot = {
    id: 'r1', seq: 1, kind: 'tool', name: 'browser_snapshot', status: 'ok',
    output: { url: 'https://example.test/app', observation: { digest: digestA }, authState: { state: 'signed_in', url: 'https://example.test/app' } }
  };
  const act = {
    id: 'r2', seq: 2, kind: 'tool', name: 'browser_act', status: 'ok',
    output: { status: 'ok', url: 'https://example.test/next', changes: { url: true }, observation: { digest: digestB } }
  };
  const working = composeObservationWorkingSet({ receipts: [snapshot, act] });
  assert.ok(working.knowledgeGaps.includes('browser_observation_stale_after_act') || working.knowledgeGaps.includes('browser_page_changed'));
  const intelligence = composeMissionIntelligence({ receipts: [snapshot, act] });
  assert.equal(intelligence.execute.nextAction, 'observe');
  const ranked = focusMissionTools([
    { name: 'browser_act', capabilities: ['browser.interact'], effects: ['browser.interact'], description: 'Act on the page.' },
    { name: 'browser_snapshot', capabilities: ['browser.inspect'], effects: ['browser.inspect'], description: 'Observe the page.' }
  ], { goal: 'Continue the browser task', mission: { plan: [] }, receipts: [snapshot, act] });
  assert.equal(ranked[0].name, 'browser_snapshot');
});

test('F: a tight budget still reports remaining work and never invents verification', async () => {
  const registry = new ToolRegistry();
  registry.register({
    name: 'workspace_read_file', risk: 'read', capabilities: ['workspace.read'], effects: ['workspace.read'],
    description: 'Read a project file.',
    execute: async () => ({ path: 'src/cause.mjs', sha256: digestA, content: 'broken', workspaceRevision: 1 })
  });
  let sawBudget = false;
  const result = await runAgent({
    runId: 'e2e-budget',
    goal: 'Repair the defect without wasting calls',
    registry,
    toolCapabilities: ['workspace.read'],
    authorizeTool: allow,
    answerPolicy,
    missionMemory: true,
    workspaceRevision: 1,
    model: {
      complete: async ({ messages }) => {
        const intel = intelligenceText(messages);
        sawBudget = /Remaining model budget: \$0\.0500/.test(intel);
        assert.match(intel, /Verification: not_run/);
        return { kind: 'tool_calls', calls: [{ name: 'workspace_read_file', arguments: { path: 'src/cause.mjs' } }] };
      }
    },
    policy: runPolicy({ maxSteps: 2, maxToolCalls: 1, remainingUsd: 0.05, maxModelRetries: 0 })
  });
  assert.equal(sawBudget, true);
  const snapshot = composeMissionIntelligence({ receipts: result.receipts, remainingUsd: 0.05, workspaceRevision: 1 });
  assert.equal(snapshot.verify.status, 'not_run');
  assert.equal(snapshot.authority.claimsSuccess, false);
  assert.match(formatMissionIntelligence(snapshot), /Missing verification stays not_run/);
});

test('negative control: a successful non-check terminal command is not a passed test', () => {
  const receipt = {
    id: 'r1', kind: 'tool', name: 'terminal_exec', status: 'ok',
    input: { command: 'ls -la' }, output: { exitCode: 0, stdout: 'ok' }
  };
  assert.equal(classifyEngineeringCheck(receipt), null);
  const snapshot = composeMissionIntelligence({ receipts: [receipt] });
  assert.equal(snapshot.verify.status, 'not_run');
});
