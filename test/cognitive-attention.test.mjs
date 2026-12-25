import test from 'node:test';
import assert from 'node:assert/strict';
import { rankCognitiveAttention } from '../src/core/cognitive-attention.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { consolidateMissionExperience, deriveVerifiedExperienceLesson } from '../src/reality/experience-consolidation.mjs';
import { createDurableObjectProjectMemoryStore } from '../src/core/project-memory.mjs';
import { composeMissionIntelligence } from '../src/core/closed-loop-decision.mjs';

const observed = [{ kind: 'observed', ref: 'journal:r7', digest: 'a'.repeat(64) }];
const signal = (id, overrides = {}) => ({
  id, kind: 'goal_progress', status: 'active',
  severity: 40, urgency: 30, impact: 60, confidence: 90, freshness: 90, goalRelevance: 80,
  evidence: observed, ...overrides
});

test('attention ranking is deterministic and keeps current focus unless a verified interrupt exists', () => {
  const signals = [signal('later'), signal('current', { impact: 50 }), signal('urgent', {
    severity: 92, urgency: 88, impact: 95, confidence: 96
  })];
  const result = rankCognitiveAttention({ signals, currentFocusId: 'current' });
  assert.equal(result.status, 'interrupt_required');
  assert.equal(result.focus.id, 'urgent');
  assert.equal(result.policy.actionTaken, false);
  assert.deepEqual(result.ranked.map(item => item.id), ['urgent', 'current', 'later']);
});

test('inferred or synthetic evidence cannot trigger an interrupt', () => {
  const result = rankCognitiveAttention({
    signals: [signal('unproven-danger', {
      kind: 'safety', severity: 99, urgency: 99, confidence: 99,
      evidence: [{ kind: 'inferred', ref: 'model:guess' }]
    })]
  });
  assert.equal(result.status, 'focus_selected');
  assert.equal(result.focus.id, 'unproven-danger');
  assert.equal(result.ranked[0].interruptEligible, false);
  assert.equal(result.ranked[0].reason, 'OBSERVED_EVIDENCE_REQUIRED_FOR_INTERRUPT');
});

test('resolved and stale signals are excluded; ties use stable ids', () => {
  const result = rankCognitiveAttention({
    signals: [
      signal('zeta'),
      signal('alpha'),
      signal('resolved', { status: 'resolved', severity: 100 }),
      signal('stale', { status: 'stale', severity: 100 })
    ]
  });
  assert.deepEqual(result.ranked.map(item => item.id), ['alpha', 'zeta']);
  assert.equal(result.signalCount, 2);
});

test('malformed, duplicated and oversized attention inputs fail closed', () => {
  assert.throws(() => rankCognitiveAttention({ signals: [signal('x'), signal('x')] }),
    /COGNITIVE_ATTENTION_SIGNAL_DUPLICATE/);
  assert.throws(() => rankCognitiveAttention({ signals: [signal('x', { urgency: 101 })] }),
    /COGNITIVE_ATTENTION_SCORE_INVALID/);
  assert.throws(() => rankCognitiveAttention({ signals: Array(49).fill(signal('x')) }),
    /COGNITIVE_ATTENTION_SIGNALS_INVALID/);
});

test('runtime journals the attention decision in its existing RunJournal', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'cognitive-attention-runtime-test' });
  const result = await runtime.evaluateCognitiveAttention({
    signals: [signal('safety-stop', { kind: 'safety', severity: 85, urgency: 90, confidence: 95 })]
  });
  assert.equal(result.status, 'interrupt_required');
  assert.match(result.journalReceipt.hash, /^[a-f0-9]{64}$/);
  assert.equal(runtime.journal.entries.at(-1).name, 'cognition.attention_evaluated');
  assert.equal(runtime.journal.entries.at(-1).status, 'completed');
});

test('journal attention derives current blockers and closes them after a later successful receipt', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'cognitive-journal-attention-test' });
  await runtime.journal.append({
    kind: 'tool', name: 'project_build', status: 'failed',
    input: { command: 'npm run build' }, output: { exitCode: 1 }
  });
  const blocked = await runtime.evaluateJournalAttention();
  assert.equal(blocked.status, 'focus_selected');
  assert.equal(blocked.focus.kind, 'blocker');
  assert.equal(blocked.focus.id, 'r1');

  await runtime.journal.append({
    kind: 'tool', name: 'project_build', status: 'ok',
    input: { command: 'npm run build' }, output: { exitCode: 0 }
  });
  const recovered = await runtime.evaluateJournalAttention();
  assert.equal(recovered.status, 'no_active_signal');
  assert.equal(recovered.focus, null);
  assert.equal(runtime.journal.entries.at(-1).name, 'cognition.attention_evaluated');
});

test('unknown journal outcomes become knowledge gaps, never blockers or success', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'cognitive-journal-unknown-test' });
  await runtime.journal.append({
    kind: 'tool', name: 'browser_run', status: 'unknown',
    input: { artifactDigest: 'a'.repeat(64) }, output: { reason: 'RUNNER_DISCONNECTED' }
  });
  const result = await runtime.evaluateJournalAttention();
  assert.equal(result.focus.kind, 'knowledge_gap');
  assert.equal(result.focus.id, 'r1');
  assert.equal(result.policy.actionTaken, false);
});

test('verified interrupt keeps the previous mission focus first in the resume queue', () => {
  const result = rankCognitiveAttention({
    currentFocusId: 'current',
    signals: [
      signal('later', { severity: 55, urgency: 45, impact: 60 }),
      signal('current', { severity: 35, urgency: 25, impact: 45 }),
      signal('urgent', { kind: 'safety', severity: 92, urgency: 95, confidence: 99 })
    ]
  });
  assert.equal(result.focus.id, 'urgent');
  assert.deepEqual(result.ranked.map(item => item.id), ['urgent', 'current', 'later']);
});

test('runtime automatically evaluates journal attention after a completed agent run', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'cognitive-agent-auto-test' });
  const result = await runtime.runAgent({
    goal: 'Return a short completion',
    model: { complete: async () => ({ kind: 'final', text: 'Completed.' }) },
    registry: new ToolRegistry(),
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text }
  });
  assert.equal(result.status, 'completed');
  const attention = runtime.journal.entries.filter(entry => entry.name === 'cognition.attention_evaluated');
  assert.equal(attention.length, 1);
  assert.equal(attention[0].status, 'completed');
  assert.equal(attention[0].output.status, 'no_active_signal');
  assert.equal(await runtime.journal.verify(), true);
});

test('experience consolidation is deterministic, evidence-linked and idempotent', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'cognitive-consolidation-test' });
  await runtime.journal.append({
    kind: 'tool', name: 'test_suite', status: 'failed',
    input: { command: 'npm test' }, output: { exitCode: 1 }
  });
  await runtime.journal.append({
    kind: 'tool', name: 'test_suite', status: 'ok',
    input: { command: 'npm test' }, output: { exitCode: 0 }
  });
  const first = await consolidateMissionExperience({ journal: runtime.journal });
  assert.equal(first.status, 'consolidated');
  assert.equal(first.summary.counts.failure, 1);
  assert.equal(first.summary.counts.success, 1);
  assert.equal(first.summary.recurringSignatures[0].recovered, true);
  assert.equal(first.summary.causalClaims.length, 0);
  assert.equal(first.summary.strategyPromotions, 0);
  const second = await consolidateMissionExperience({ journal: runtime.journal });
  assert.equal(second.status, 'already_consolidated');
  assert.equal(second.receipt.id, first.receipt.id);
  await runtime.journal.append({
    kind: 'mission', name: 'mission.task_completed', status: 'completed',
    input: { taskId: 'repair' }, output: { verification: 'failed', resultDigest: 'c'.repeat(64) }
  });
  await runtime.journal.append({
    kind: 'mission', name: 'mission.task_completed', status: 'completed',
    input: { taskId: 'inspect' }, output: { verification: 'passed', resultDigest: 'd'.repeat(64) }
  });
  const verified = await consolidateMissionExperience({ journal: runtime.journal });
  assert.equal(verified.summary.counts.failure, 2);
  assert.equal(verified.summary.counts.success, 2);
  assert.equal(await runtime.journal.verify(), true);
  const mixed = deriveVerifiedExperienceLesson({
    journal: runtime.journal, projectId: 'project-1', consolidation: verified
  });
  assert.equal(mixed.status, 'not_eligible', 'a later failed task keeps experience from being stored as success');
});

test('verified experience is derived only from digest-bound independent passes', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'verified-experience-test' });
  await runtime.journal.append({
    kind: 'tool', name: 'terminal_exec', status: 'ok',
    input: { command: 'npm test' }, output: { exitCode: 0 }
  });
  const toolOnly = await consolidateMissionExperience({ journal: runtime.journal });
  assert.equal(deriveVerifiedExperienceLesson({
    journal: runtime.journal, projectId: 'project-1', consolidation: toolOnly
  }).status, 'not_eligible');

  await runtime.journal.append({
    kind: 'mission', name: 'mission.task_completed', status: 'completed',
    input: { taskId: 'repair' }, output: { verification: 'passed', resultDigest: 'e'.repeat(64) }
  });
  const passed = await consolidateMissionExperience({ journal: runtime.journal });
  const lesson = deriveVerifiedExperienceLesson({
    journal: runtime.journal, projectId: 'project-1', consolidation: passed
  });
  assert.equal(lesson.status, 'eligible');
  assert.equal(lesson.metadata.verificationStatus, 'passed');
  assert.equal(lesson.metadata.independentVerifier, true);
  assert.equal(lesson.metadata.resultDigest, 'e'.repeat(64));
});

test('a subsequent mission retrieves a verified engineering lesson without treating the journal record as learning by itself', async () => {
  const rows = new Map();
  const storage = {
    kv: {
      get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
      put(key, value) { rows.set(key, structuredClone(value)); },
      delete(key) { return rows.delete(key); },
      list({ prefix = '' } = {}) {
        return [...rows.entries()].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b))
          .map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
      }
    },
    transactionSync(callback) { return callback(); }
  };
  const memory = createDurableObjectProjectMemoryStore({ storage });
  const projectId = 'a'.repeat(32);
  const runtime = createNyaNinjaRuntime({
    runId: 'verified-experience-reuse', projectId, missionId: 'mission-repair', projectMemoryStore: memory
  });
  await runtime.journal.append({
    kind: 'verification', name: 'independent.workspace_edit', status: 'passed',
    output: { status: 'passed', resultDigest: 'c'.repeat(64) }
  });
  const consolidated = await runtime.consolidateMissionExperience();
  assert.equal(consolidated.projectMemoryPersistence.status, 'persisted');
  const lessons = (await memory.list({ projectId })).filter(record =>
    record?.kind === 'lesson' && record?.metadata?.schema === 'nyaninja/verified-experience-memory/v1'
  );
  assert.equal(lessons.length, 1);
  const snapshot = composeMissionIntelligence({
    receipts: [],
    goal: 'Repair the same workspace verification defect.',
    projectId,
    missionId: 'mission-followup',
    priorVerifiedLessons: lessons
  });
  assert.equal(snapshot.learn.priorVerifiedLessons.length, 1);
  assert.equal(snapshot.learn.priorVerifiedLessons[0].resultDigest, 'c'.repeat(64));
});

test('runtime persists a verified experience lesson only after independent verification', async () => {
  const rows = new Map();
  const storage = {
    kv: {
      get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
      put(key, value) { rows.set(key, structuredClone(value)); },
      delete(key) { return rows.delete(key); },
      list({ prefix = '' } = {}) {
        return [...rows.entries()].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b))
          .map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
      }
    },
    transactionSync(callback) { return callback(); }
  };
  const memory = createDurableObjectProjectMemoryStore({ storage });
  const projectId = 'a'.repeat(32);
  const runtime = createNyaNinjaRuntime({
    runId: 'verified-experience-persist', projectId, missionId: 'mission-1', projectMemoryStore: memory
  });
  await runtime.journal.append({
    kind: 'tool', name: 'terminal_exec', status: 'ok',
    input: { command: 'npm test' }, output: { exitCode: 0 }
  });
  const unverified = await runtime.consolidateMissionExperience();
  assert.equal(unverified.projectMemoryPersistence.status, 'not_eligible');
  await runtime.journal.append({
    kind: 'verification', name: 'independent.route_segment', status: 'passed',
    output: { status: 'passed', resultDigest: 'f'.repeat(64) }
  });
  const verified = await runtime.consolidateMissionExperience();
  assert.equal(verified.projectMemoryPersistence.status, 'persisted');
  const lessons = await memory.list({ projectId });
  assert.equal(lessons[0].metadata.schema, 'nyaninja/verified-experience-memory/v1');
});

test('experience consolidation refuses an invalid journal and excessive bounds', async () => {
  await assert.rejects(consolidateMissionExperience({ journal: { entries: [], verify: async () => false } }),
    /COGNITIVE_CONSOLIDATION_JOURNAL_INTEGRITY_FAILED/);
  const runtime = createNyaNinjaRuntime({ runId: 'cognitive-consolidation-bounds-test' });
  await assert.rejects(consolidateMissionExperience({ journal: runtime.journal, limit: 501 }),
    /COGNITIVE_CONSOLIDATION_LIMIT_INVALID/);
});

test('material observed priority changes shift focus while preserving the previous task', () => {
  const current = signal('current');
  const challenger = signal('challenger', { severity: 85, urgency: 80, impact: 95 });
  const result = rankCognitiveAttention({ signals: [current, challenger], currentFocusId: 'current' });
  assert.equal(result.focus.id, 'challenger');
  assert.equal(result.status, 'focus_selected');
  assert.equal(result.policy.focusSwitchReason, 'material_observed_priority_change');
  assert.equal(result.ranked[1].id, 'current');
  assert.equal(result.policy.actionTaken, false);
  for (const alternative of [signal('minor', { severity: 45 }), {...challenger, evidence: [{kind:'inferred',ref:'model:guess'}]}]) {
    assert.equal(rankCognitiveAttention({signals:[current,alternative],currentFocusId:'current'}).focus.id,'current');
  }
});

 test('transport success with incomplete source evidence retains an attention knowledge gap', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'attention-source-uncertainty' });
  const input = { path: 'src/index.mjs' };
  await runtime.journal.append({ kind: 'tool', name: 'github_inspect_source', status: 'ok', input, output: { sourceRead: false } });
  const uncertain = await runtime.evaluateJournalAttention();
  assert.equal(uncertain.focus?.kind, 'knowledge_gap');
  await runtime.journal.append({ kind: 'tool', name: 'github_inspect_source', status: 'ok', input, output: { sourceRead: true } });
  const recovered = await runtime.evaluateJournalAttention();
  assert.equal(recovered.focus, null);
 });
