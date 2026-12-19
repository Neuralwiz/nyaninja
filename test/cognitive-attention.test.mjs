import test from 'node:test';
import assert from 'node:assert/strict';
import { rankCognitiveAttention } from '../src/core/cognitive-attention.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { consolidateMissionExperience } from '../src/reality/experience-consolidation.mjs';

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

test('runtime journals attention only after authenticating observed evidence against its hash chain', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'cognitive-attention-runtime-test' });
  const observation = await runtime.journal.append({
    kind: 'observation', name: 'safety.sensor_observed', status: 'completed',
    input: { source: 'trusted-test-observer' }, output: { state: 'unsafe' }
  });
  const result = await runtime.evaluateCognitiveAttention({
    signals: [signal('safety-stop', {
      kind: 'safety', severity: 85, urgency: 90, confidence: 95,
      evidence: [{ kind: 'observed', ref: 'journal:cognitive-attention-runtime-test:' + observation.id, digest: observation.hash }]
    })]
  });
  assert.equal(result.status, 'interrupt_required');
  assert.equal(result.provenance.journalIntegrity, 'verified');
  assert.equal(result.provenance.observedEvidenceAccepted, 1);
  assert.equal(result.provenance.observedEvidenceDowngraded, 0);
  assert.match(result.journalReceipt.hash, /^[a-f0-9]{64}$/);
  assert.equal(runtime.journal.entries.at(-1).name, 'cognition.attention_evaluated');
  assert.equal(runtime.journal.entries.at(-1).status, 'completed');
});

test('runtime downgrades fabricated observed refs so they cannot trigger interrupts', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'cognitive-attention-forgery-test' });
  const result = await runtime.evaluateCognitiveAttention({
    signals: [signal('fabricated-danger', {
      kind: 'safety', severity: 99, urgency: 99, confidence: 99,
      evidence: [{ kind: 'observed', ref: 'journal:invented:r999', digest: 'f'.repeat(64) }]
    })]
  });
  assert.notEqual(result.status, 'interrupt_required');
  assert.equal(result.ranked[0].interruptEligible, false);
  assert.equal(result.ranked[0].reason, 'OBSERVED_EVIDENCE_REQUIRED_FOR_INTERRUPT');
  assert.equal(result.provenance.observedEvidenceAccepted, 0);
  assert.equal(result.provenance.observedEvidenceDowngraded, 1);
});

test('attention fails closed when the journal hash chain has been tampered with', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'cognitive-attention-tamper-test' });
  await runtime.journal.append({
    kind: 'observation', name: 'sensor.observed', status: 'completed',
    input: { source: 'test' }, output: { state: 'safe' }
  });
  runtime.journal.entries[0].output.state = 'unsafe';
  await assert.rejects(runtime.evaluateCognitiveAttention({
    signals: [signal('danger', { kind: 'safety', severity: 99, urgency: 99, confidence: 99 })]
  }), /COGNITIVE_ATTENTION_JOURNAL_INTEGRITY_FAILED/);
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
  assert.equal(await runtime.journal.verify(), true);
});

test('experience consolidation refuses an invalid journal and excessive bounds', async () => {
  await assert.rejects(consolidateMissionExperience({ journal: { entries: [], verify: async () => false } }),
    /COGNITIVE_CONSOLIDATION_JOURNAL_INTEGRITY_FAILED/);
  const runtime = createNyaNinjaRuntime({ runId: 'cognitive-consolidation-bounds-test' });
  await assert.rejects(consolidateMissionExperience({ journal: runtime.journal, limit: 501 }),
    /COGNITIVE_CONSOLIDATION_LIMIT_INVALID/);
});
