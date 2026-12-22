import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyBrowserAuthState, evaluateSignInEscalation } from '../src/adapters/browser/index.mjs';
import { composeObservationWorkingSet, formatObservationWorkingSet } from '../src/core/investigation-target.mjs';
import { composeCausalHypothesisSet } from '../src/core/causal-hypothesis.mjs';
import { composeMissionIntelligence } from '../src/core/closed-loop-decision.mjs';
import { focusMissionTools } from '../src/core/mission-tool-focus.mjs';
import { createBrowserTakeoverStore } from '../src/runner/browser-resume-url-store.mjs';

const digest = 'a'.repeat(64);
const nextDigest = 'b'.repeat(64);

test('working set retains screenshot, DOM and terminal observations and invalidates a changed page digest', () => {
  const first = {
    id: 's1', seq: 1, kind: 'tool', name: 'browser_snapshot', status: 'ok',
    output: {
      status: 'ok', url: 'https://app.example.com/inbox',
      authState: classifyBrowserAuthState({ url: 'https://app.example.com/inbox', title: 'Inbox', nodes: [{ role: 'button', name: 'Sign out' }] }),
      observation: { digest, screenshotDigest: 'c'.repeat(64), elementCount: 8, modalities: { screenshot: 'observed', dom_accessibility: 'observed', pixels: 'observed', console: 'observed', browser_state: 'observed' } }
    }
  };
  const terminal = {
    id: 't1', seq: 2, kind: 'tool', name: 'terminal_exec', status: 'ok',
    input: { command: 'npm test' },
    output: { exitCode: 0, success: true, workspaceRevision: 2 }
  };
  const changed = {
    id: 's2', seq: 3, kind: 'tool', name: 'browser_snapshot', status: 'ok',
    output: {
      status: 'ok', url: 'https://app.example.com/inbox',
      authState: classifyBrowserAuthState({ url: 'https://app.example.com/inbox', title: 'Inbox', nodes: [{ role: 'button', name: 'Sign out' }] }),
      observation: { digest: nextDigest, screenshotDigest: 'd'.repeat(64), elementCount: 11, modalities: { screenshot: 'observed', dom_accessibility: 'observed', pixels: 'observed', console: 'not_run', browser_state: 'observed' } }
    }
  };
  const working = composeObservationWorkingSet({ receipts: [first, terminal, changed], workspaceRevision: 2 });
  assert.ok(working.retained.some(item => item.tool === 'browser_snapshot' && item.digest === nextDigest));
  assert.ok(working.retained.some(item => item.kind === 'terminal_result' && item.exitCode === 0));
  assert.equal(working.invalidated[0].staleReason, 'browser_observation_changed');
  assert.match(formatObservationWorkingSet(working), /obs b{12}|shot d{12}|dom/);
});

test('post-action mismatch, failed click and sign-in ladder drive hypotheses, decision and tool focus', () => {
  const login = classifyBrowserAuthState({
    url: 'https://app.example.com/login',
    title: 'Sign in',
    nodes: [{ role: 'textbox', name: 'Password', type: 'password' }]
  });
  const receipts = [
    { id: 'n1', kind: 'tool', name: 'browser_act', status: 'ok', output: { status: 'ok', url: 'https://app.example.com/login', authState: login, changes: { url: true } } },
    { id: 'n2', kind: 'tool', name: 'browser_snapshot', status: 'ok', output: { status: 'ok', url: login.url, authState: login, observation: { digest, modalities: { dom_accessibility: 'observed' } } } },
    { id: 'v1', kind: 'tool', name: 'secrets_list', status: 'ok', output: { status: 'ok', secrets: [{ name: 'APP_CRED', allowedHosts: ['app.example.com'] }] } }
  ];
  const working = composeObservationWorkingSet({ receipts });
  assert.ok(working.knowledgeGaps.includes('browser_auth_blocked'));
  assert.equal(working.computer.escalation.step, 'vault_credentials');
  assert.deepEqual(working.computer.escalation.matchedSecretNames, ['APP_CRED']);
  assert.equal(evaluateSignInEscalation({ authState: login, vaultSecrets: [{ name: 'APP_CRED', allowedHosts: ['app.example.com'] }] }).step, 'vault_credentials');

  const failed = [
    { id: 'a1', kind: 'tool', name: 'browser_snapshot', status: 'ok', output: { status: 'ok', url: 'https://app.example.com/inbox', authState: { state: 'signed_in', domain: 'app.example.com', requiresTakeover: false }, observation: { digest } } },
    { id: 'a2', kind: 'tool', name: 'browser_act', status: 'ok', output: { status: 'no_effect', reason: 'BROWSER_STAGNATION_LIMIT', url: 'https://app.example.com/inbox', prediction: { status: 'mismatch' }, authState: { state: 'signed_in', domain: 'app.example.com', requiresTakeover: false } } },
    { id: 'a3', kind: 'tool', name: 'browser_act', status: 'ok', output: { status: 'stale_ref', url: 'https://app.example.com/inbox', prediction: { status: 'mismatch' }, authState: { state: 'signed_in', domain: 'app.example.com', requiresTakeover: false } } }
  ];
  const intel = composeMissionIntelligence({ receipts: failed });
  assert.ok(intel.observations.knowledgeGaps.includes('browser_prediction_mismatch'));
  assert.ok(intel.observations.knowledgeGaps.includes('browser_action_loop'));
  assert.equal(intel.execute.nextAction, 'change_strategy');
  const hyp = composeCausalHypothesisSet({ receipts: failed });
  assert.equal(hyp.hypotheses.find(item => item.id === 'browser_strategy')?.nextProbe, 'change_strategy');
  const focused = focusMissionTools([
    { name: 'workspace_read_file', description: 'read' },
    { name: 'browser_snapshot', description: 'observe' },
    { name: 'browser_find', description: 'find' },
    { name: 'browser_tabs', description: 'tabs' }
  ], { goal: 'continue inbox task', receipts: failed });
  assert.ok(focused.slice(0, 3).some(tool => tool.name === 'browser_snapshot' || tool.name === 'browser_find'));
});

test('takeover store persists a secret-free waiting checkpoint and fences the mission', async () => {
  const rows = new Map();
  const projectId = 'a'.repeat(32);
  const missionId = 'mission-takeover';
  let current = { projectId, missionId, runId: 'run-1', attemptId: 'attempt-1', generation: 1 };
  const store = createBrowserTakeoverStore({
    storage: {
      get: async key => rows.get(key) ?? null,
      put: async (key, value) => rows.set(key, structuredClone(value)),
      delete: async key => rows.delete(key)
    },
    assertMissionRunFence: async supplied => {
      if (JSON.stringify(supplied) !== JSON.stringify(current)) throw new Error('MISSION_RUN_FENCE_LOST');
    },
    now: () => 10_000,
    ttlMs: 60_000
  });
  const saved = await store.set({
    missionFence: current,
    takeover: {
      status: 'waiting',
      handoffId: 'handoff_' + 'ab'.repeat(16),
      resumePoint: 'open billing',
      expectedPostCondition: 'Inloggad',
      domain: 'cursor.com',
      url: 'https://cursor.com/login?token=secret',
      observationDigest: digest
    }
  });
  assert.equal(saved.handoffId, 'handoff_' + 'ab'.repeat(16));
  assert.equal(saved.url, 'https://cursor.com/login');
  assert.equal((await store.get({ missionFence: current })).resumePoint, 'open billing');
  current = { ...current, generation: 2, attemptId: 'attempt-2' };
  assert.equal((await store.get({ missionFence: current })).handoffId, saved.handoffId);
  await store.clear({ missionFence: current });
  assert.equal(await store.get({ missionFence: current }), null);
});
