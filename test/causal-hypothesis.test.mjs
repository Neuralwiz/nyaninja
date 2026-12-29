import test from 'node:test';
import assert from 'node:assert/strict';
import { composeCausalHypothesisSet, formatCausalHypothesisSet } from '../src/core/causal-hypothesis.mjs';
import { composeMissionIntelligence, formatMissionIntelligence } from '../src/core/closed-loop-decision.mjs';
import { focusMissionTools } from '../src/core/mission-tool-focus.mjs';
import { createMissionMemory, missionBrief } from '../src/core/mission-memory.mjs';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { memoryJournalStore, RunJournal } from '../src/core/journal.mjs';

test('a successful decoy read plus a failing check opens a search probe', () => {
  const set = composeCausalHypothesisSet({
    receipts: [
      { id: 'r0', seq: 1, kind: 'tool', name: 'workspace_read_file', status: 'ok',
        input: { path: 'src/decoy.mjs' }, output: { path: 'src/decoy.mjs', content: 'decoy', sha256: 'a'.repeat(64), workspaceRevision: 1 } },
      { id: 't0', seq: 2, kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 1, status: 'failed' } }
    ],
    workspaceRevision: 1
  });
  assert.equal(set.nextProbe, 'workspace_search');
  assert.equal(set.hypotheses.some(item => item.id === 'cause_at:src/decoy.mjs' && item.status === 'investigating'), true);
});

test('a failed guessed path stays untested and opens a search probe', () => {
  const set = composeCausalHypothesisSet({
    receipts: [{
      id: 'r1', seq: 1, kind: 'tool', name: 'workspace_read_file', status: 'failed',
      input: { path: 'src/decoy.mjs' }, output: { error: 'PATH_NOT_IN_WORKSPACE' }
    }],
    workspaceRevision: 1
  });
  assert.equal(set.schema, 'nyaninja/causal-hypothesis-set/v1');
  assert.equal(set.refutedIds.includes('cause_at:src/decoy.mjs'), false);
  assert.equal(set.hypotheses.find(item => item.id === 'cause_at:src/decoy.mjs')?.status, 'open');
  assert.equal(set.nextProbe, 'workspace_search');
  assert.equal(set.authority.claimsSuccess, false);
  assert.match(formatCausalHypothesisSet(set), /cause_at:src\/decoy.mjs/);
});

test('a failed check after a patch refutes the repair hypothesis', () => {
  const set = composeCausalHypothesisSet({
    receipts: [
      { id: 't1', seq: 1, kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 1, status: 'failed' } },
      { id: 'w1', seq: 2, kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'src/decoy.mjs' }, output: { path: 'src/decoy.mjs' } },
      { id: 't2', seq: 3, kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 1, status: 'failed' } }
    ],
    workspaceRevision: 2
  });
  assert.ok(set.refutedIds.includes('last_change_fixes_failure'));
  assert.equal(set.hypotheses.some(item => item.id === 'cause_not_fixed_by_last_change' && item.status === 'open'), true);
  const snapshot = composeMissionIntelligence({
    receipts: [
      { id: 't1', seq: 1, kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 1, status: 'failed' } },
      { id: 'w1', seq: 2, kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'src/decoy.mjs' }, output: { path: 'src/decoy.mjs' } },
      { id: 't2', seq: 3, kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 1, status: 'failed' } }
    ]
  });
  assert.equal(snapshot.execute.nextAction, 'diagnose');
  assert.match(formatMissionIntelligence(snapshot), /CAUSAL HYPOTHESES/);
});

test('a later revision invalidates a previously supported cause', () => {
  const receipts = [{
    id: 's1', seq: 1, kind: 'tool', name: 'workspace_search', status: 'ok',
    input: { query: 'normalizeCause' },
    output: { matches: [{ path: 'src/cause.mjs', line: 1, text: 'export function normalizeCause' }], workspaceRevision: 1 }
  }];
  const supported = composeCausalHypothesisSet({ receipts, workspaceRevision: 1 });
  assert.equal(supported.hypotheses.find(item => item.id === 'implementation_at:src/cause.mjs')?.status, 'supported');
  const invalidated = composeCausalHypothesisSet({ receipts, workspaceRevision: 2 });
  assert.equal(invalidated.hypotheses.find(item => item.id === 'implementation_at:src/cause.mjs')?.status, 'invalidated');
});

test('refuted hypotheses survive a compacted brief and steer tool order', () => {
  const receipts = [{
    id: 'r2', seq: 2, kind: 'tool', name: 'workspace_read_file', status: 'failed',
    input: { path: 'src/decoy.mjs' }, output: { error: 'missing' }
  }];
  const brief = missionBrief(createMissionMemory({ goal: 'Repair the unseen defect' }), receipts, {
    step: 3, maxSteps: 12, toolCalls: 2, maxToolCalls: 20, elapsedMs: 800
  });
  assert.match(brief, /CAUSAL HYPOTHESES/);
  assert.match(brief, /cause_at:src\/decoy.mjs/);

  const tools = [
    { name: 'workspace_read_file', capabilities: ['workspace.read'], description: 'Read a project file.' },
    { name: 'workspace_search', capabilities: ['workspace.read'], description: 'Search the project.' },
    { name: 'game_asset_generate', capabilities: ['asset.generate'], description: 'Generate an image.' }
  ];
  assert.equal(focusMissionTools(tools, {
    goal: 'Repair the unseen defect',
    mission: { plan: [] },
    receipts,
    workspaceRevision: 1
  })[0].name, 'workspace_search');
});

test('independent verification is required before a repair hypothesis is confirmed', () => {
  const receipts = [
    { id: 't1', seq: 1, kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 1, status: 'failed' } },
    { id: 'w1', seq: 2, kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'src/cause.mjs' }, output: { path: 'src/cause.mjs' } },
    { id: 't2', seq: 3, kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 0, status: 'passed' } }
  ];
  const supported = composeCausalHypothesisSet({ receipts, workspaceRevision: 2 });
  assert.equal(supported.hypotheses.find(item => item.id === 'last_change_fixes_failure')?.status, 'supported');
  const confirmed = composeCausalHypothesisSet({
    receipts: [...receipts, {
      id: 'v1', seq: 4, kind: 'verification', name: 'independent.sample', status: 'passed',
      output: { status: 'passed', resultDigest: 'a'.repeat(64) }
    }],
    workspaceRevision: 2
  });
  assert.equal(confirmed.hypotheses.find(item => item.id === 'last_change_fixes_failure')?.status, 'confirmed');
});

test('ordinary Operator loop journals hypotheses and hides writeback without that capability', async () => {
  const registry = new ToolRegistry();
  registry.register({
    name: 'workspace_read_file', risk: 'read', description: 'Read a file',
    capabilities: ['workspace.read'],
    execute: async () => { throw new Error('PATH_NOT_IN_WORKSPACE'); }
  });
  registry.register({
    name: 'github_writeback_publish', risk: 'write', description: 'Publish a patch',
    capabilities: ['github.writeback'],
    execute: async () => ({ status: 'published' })
  });
  let presented = [];
  let calls = 0;
  const result = await runAgent({
    runId: 'hypothesis-operator',
    goal: 'Repair the unseen defect',
    registry,
    toolCapabilities: ['workspace.read'],
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    missionMemory: true,
    workspaceRevision: 1,
    model: {
      complete: async ({ tools }) => {
        presented = tools.map(tool => tool.name);
        calls += 1;
        if (calls === 1) {
          return { kind: 'tool_calls', calls: [{ name: 'workspace_read_file', arguments: { path: 'src/decoy.mjs' } }] };
        }
        return { kind: 'final', text: 'The first path is missing; the cause is still unverified.' };
      }
    },
    policy: runPolicy({ maxSteps: 4, maxToolCalls: 4, maxModelRetries: 0 })
  });
  assert.equal(presented.includes('github_writeback_publish'), false);
  const intelligence = [...result.receipts].reverse().find(receipt => receipt.name === 'mission.intelligence');
  assert.equal(intelligence?.output?.hypotheses?.schema, 'nyaninja/causal-hypothesis-set/v1');
  assert.equal(intelligence.output.hypotheses.refutedIds.includes('cause_at:src/decoy.mjs'), false);
  assert.equal(intelligence.output.hypotheses.hypotheses.some(item => item.id === 'cause_at:src/decoy.mjs' && item.status === 'open'), true);
});

test('resume recomputes hypotheses from the hydrated same-run journal', async () => {
  const store = memoryJournalStore();
  const journal = new RunJournal({ runId: 'hypothesis-resume', store });
  await journal.append({
    kind: 'tool', name: 'workspace_read_file', status: 'failed',
    input: { path: 'src/decoy.mjs' }, output: { error: 'PATH_NOT_IN_WORKSPACE' }
  });
  const hydrated = await new RunJournal({ runId: 'hypothesis-resume', store }).hydrate();
  let intelligence = null;
  const result = await runAgent({
    runId: 'hypothesis-resume',
    goal: 'Repair the unseen defect',
    registry: new ToolRegistry(),
    journal: hydrated,
    toolCapabilities: ['workspace.read'],
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    missionMemory: true,
    workspaceRevision: 1,
    model: {
      complete: async ({ messages }) => {
        const snapshot = messages.find(message =>
          message.role === 'system' && String(message.content).includes('CAUSAL HYPOTHESES'));
        intelligence = snapshot?.content ?? null;
        return { kind: 'final', text: 'The earlier missing path stays untested after resume.' };
      }
    },
    policy: runPolicy({ maxSteps: 2, maxToolCalls: 2, maxModelRetries: 0 })
  });
  assert.match(String(intelligence), /cause_at:src\/decoy\.mjs \[open\]/);
  const receipt = [...result.receipts].reverse().find(item => item.name === 'mission.intelligence');
  assert.equal(receipt.output.hypotheses.refutedIds.includes('cause_at:src/decoy.mjs'), false);
  assert.equal(result.receipts.some(item => item.kind === 'tool' && item.name === 'workspace_read_file' && item.status === 'failed'), true);
});

test('measured geometry feature loss becomes a revision-bound hypothesis', () => {
  const receipts = [{
    id: 'g1', seq: 1, kind: 'tool', name: 'application_invoke', status: 'ok',
    input: { operations: [{ op: 'add_sdf_mesh', args: { name: 'Body' } }] },
    output: {
      status: 'ok',
      sceneDigest: 'a'.repeat(64),
      operationResults: [{
        op: 'add_sdf_mesh',
        output: {
          name: 'Body',
          coverage: { percent: 100, missP95: 0.00002 },
          featureReport: { preserved: false, lostFeatures: ['lost_sharp_edges', 'small_details_below_sampling'] }
        }
      }]
    }
  }];
  const set = composeCausalHypothesisSet({ receipts, workspaceRevision: 4 });
  const defect = set.hypotheses.find(item => item.id === 'geometry_feature_loss:Body');
  assert.equal(defect?.status, 'investigating', JSON.stringify(set.hypotheses));
  assert.match(defect.claim, /lost_sharp_edges/);
  assert.equal(defect.revision, 4);
  assert.equal(set.nextProbe, 'application_invoke');
  assert.equal(set.hypotheses.some(item => item.id === 'geometry_cause:Body:undersampled_features' && item.status === 'open'), true);
  assert.equal(JSON.stringify(set).includes('Surface Nets'), false);
  const recovered = composeCausalHypothesisSet({
    receipts: [...receipts, {
      id: 'g2', seq: 2, kind: 'tool', name: 'application_invoke', status: 'ok',
      output: {
        status: 'ok',
        sceneDigest: 'b'.repeat(64),
        operationResults: [{
          op: 'measure_features',
          output: { name: 'Body', featureReport: { preserved: true, lostFeatures: [] }, coverage: { percent: 100 } }
        }]
      }
    }],
    workspaceRevision: 4
  });
  assert.equal(recovered.hypotheses.find(item => item.id === 'geometry_feature_loss:Body')?.status, 'refuted');
});

test('geometry hypotheses expose discriminating experiments and refuse a repeated identical trial', () => {
  const first = {
    id: 'g1', seq: 1, kind: 'tool', name: 'application_invoke', status: 'ok',
    input: { operations: [{ op: 'add_sdf_mesh', args: { name: 'Body', resolution: 24 } }] },
    output: {
      status: 'ok',
      sceneDigest: 'a'.repeat(64),
      operationResults: [{
        op: 'add_sdf_mesh',
        output: {
          name: 'Body',
          coverage: { percent: 100 },
          featureReport: { preserved: false, lostFeatures: ['small_details_below_sampling'] }
        }
      }]
    }
  };
  const set = composeCausalHypothesisSet({ receipts: [first], workspaceRevision: 5 });
  const defect = set.hypotheses.find(item => item.id === 'geometry_feature_loss:Body');
  assert.ok(Array.isArray(defect?.experiments) && defect.experiments.length >= 2, JSON.stringify(defect));
  assert.ok(defect.experiments.every(item => Number.isFinite(item.cost) && Number.isFinite(item.informationValue)));
  assert.ok(defect.experiments.some(item => item.confirms && item.refutes));
  assert.equal(set.nextExperiment?.repeated, false);
  const repeated = composeCausalHypothesisSet({
    receipts: [first, { ...first, id: 'g2', seq: 2 }],
    workspaceRevision: 5
  });
  assert.equal(repeated.nextExperiment?.repeated, true);
  assert.equal(repeated.nextProbe, 'change_strategy');
  assert.match(formatCausalHypothesisSet(repeated), /repeated under the same conditions/);
});

 test('a passing check on an older revision cannot support the current repair', () => {
  const receipts = [
    { id: 't1', seq: 1, kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 1, status: 'failed' } },
    { id: 'w1', seq: 2, kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'src/cause.mjs' }, output: { path: 'src/cause.mjs', workspaceRevision: 2 } },
    { id: 't2', seq: 3, kind: 'tool', name: 'run_tests', status: 'ok', output: { exitCode: 0, status: 'passed', workspaceRevision: 2 } }
  ];
  const current = composeCausalHypothesisSet({ receipts, workspaceRevision: 2 });
  assert.equal(current.hypotheses.find(item => item.id === 'last_change_fixes_failure')?.status, 'supported');
  const stale = composeCausalHypothesisSet({ receipts, workspaceRevision: 3 });
  assert.equal(stale.hypotheses.find(item => item.id === 'last_change_fixes_failure')?.status, 'invalidated');
});
