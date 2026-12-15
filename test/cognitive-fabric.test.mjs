import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCognitiveSignals, resolveCognitiveIntent, formatCognitiveIntent, verifyCognitiveIntent } from '../src/core/cognitive-fabric.mjs';

test('normalizes bounded unique signals and labels forecasts separately', () => {
  const signals = normalizeCognitiveSignals([
    { id: 'uncertainty', value: 120, present: true, source: 'tool_receipts', confidence: 90 },
    { id: 'uncertainty', value: 10, present: false, source: 'duplicate' },
    { id: 'made_up', value: 100, present: true, source: 'unknown' },
    { id: 'stagnation', value: 40, present: true, source: 'progress', evidenceKind: 'forecast', receiptSeq: 4 }
  ]);
  assert.equal(signals.length, 2);
  assert.equal(signals[0].value, 100);
  assert.equal(signals[1].evidenceKind, 'forecast');
  assert.equal(signals[1].receiptSeq, 4);
});

test('treats even one observed unknown outcome as a reason to reconcile evidence', () => {
  const state = resolveCognitiveIntent({ signals: [
    { id: 'uncertainty', value: 8, present: true, source: 'tool_receipts', confidence: 55 }
  ]});
  assert.equal(state.intent.primary, 'gather_evidence');
});

test('maps uncertainty to evidence gathering, not generic curiosity', () => {
  const state = resolveCognitiveIntent({ signals: [
    { id: 'uncertainty', value: 80, present: true, source: 'receipts', confidence: 90 }
  ]});
  assert.equal(state.intent.primary, 'gather_evidence');
  assert.equal(state.intent.evidence.minimumConfidence, 85);
});

test('maps stagnation to a changed strategy', () => {
  const state = resolveCognitiveIntent({ signals: [
    { id: 'stagnation', value: 70, present: true, source: 'progress', confidence: 80 }
  ]});
  assert.equal(state.intent.primary, 'change_strategy');
});

test('integrity risk dominates resource pressure', () => {
  const state = resolveCognitiveIntent({ taskRisk: 'high', signals: [
    { id: 'integrity_risk', value: 100, present: true, source: 'journal', confidence: 100 },
    { id: 'resource_pressure', value: 95, present: true, source: 'budget', confidence: 100 }
  ]});
  assert.equal(state.intent.primary, 'verify_result');
});

test('intent is advisory and formatter rejects authority escalation', () => {
  const state = resolveCognitiveIntent({ userIntent: 'curiosity' });
  assert.equal(state.intent.primary, 'explore_hypotheses');
  assert.equal(state.boundary.executionAuthority, 'none');
  assert.match(formatCognitiveIntent(state), /not authority/);
  assert.throws(() => formatCognitiveIntent({ ...state, boundary: { ...state.boundary, executionAuthority: 'policy' } }), /INVALID/);
});

test('resolution is deterministic for the same signals', () => {
  const input = { signals: [{ id: 'execution_friction', value: 50, present: true, source: 'tools' }] };
  assert.equal(resolveCognitiveIntent(input).digest, resolveCognitiveIntent(input).digest);
});

test('uses resonance novelty as a bounded hypothesis prompt', () => {
  const state = resolveCognitiveIntent({ signals: [
    { id: 'novelty_opportunity', value: 80, present: true, source: 'resonance_shadow', confidence: 80 }
  ]});
  assert.equal(state.intent.primary, 'explore_hypotheses');
  assert.equal(state.boundary.executionAuthority, 'none');
});

test('formatter verifies the actual content digest and immutable policy boundary', () => {
  const state = resolveCognitiveIntent({ userIntent: 'curiosity' });
  assert.equal(verifyCognitiveIntent(state), true);
  assert.equal(verifyCognitiveIntent({ ...state, intent: { ...state.intent, primary: 'continue' } }), false);
  assert.throws(() => formatCognitiveIntent({ ...state, intent: { ...state.intent, primary: 'continue' } }), /INVALID/);
  assert.throws(() => formatCognitiveIntent({ ...state, boundary: { ...state.boundary, policyRemainsSoleAuthority: false } }), /INVALID/);
});

test('does not let a forecast-only novelty hypothesis drive an observed exploration intent', () => {
  const state = resolveCognitiveIntent({ signals: [
    { id: 'novelty_opportunity', value: 90, present: true, source: 'resonance_shadow',
      confidence: 20, evidenceKind: 'forecast' }
  ]});
  assert.equal(state.intent.primary, 'continue');
});

test('routes elevated tool-risk forecasts into diagnosis, never automatic blocking', () => {
  const state = resolveCognitiveIntent({ signals: [
    { id: 'tool_failure_risk', value: 82, present: false, source: 'tool_failure_forecast',
      confidence: 20, evidenceKind: 'forecast' }
  ]});
  assert.equal(state.intent.primary, 'diagnose_execution');
  assert.equal(state.intent.evidence.minimumConfidence, 90);
  assert.equal(state.boundary.executionAuthority, 'none');
  assert.equal(state.boundary.actionTaken, false);
});

test('does not silently label unassessed task risk as normal', () => {
  const state = resolveCognitiveIntent();
  assert.equal(state.taskRisk, 'unknown');
});
