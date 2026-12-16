import test from 'node:test';
import assert from 'node:assert/strict';
import { runResearchRoleCycle, verifyResearchRoleCycle } from '../src/reality/research-role-runner.mjs';

const evidence = [
  { id: 'sensor-study', kind: 'measurement', description: 'Measured thermal sensor trace', status: 'measured', sourceRef: 'dataset:thermal-1' },
  { id: 'control-paper', kind: 'paper', description: 'Published controller comparison', status: 'published', sourceRef: 'paper:control-2' }
];
const budget = { maxExperiments: 2, maxCostUnits: 4 };

function fakeModel() {
  const calls = [];
  return { calls, provider: 'test-local', model: 'qwen-test', async complete({ messages, tools, signal }) {
    assert.deepEqual(tools, []);
    assert.equal(signal.aborted, false);
    const system = messages[0].content;
    const user = JSON.parse(messages[1].content);
    calls.push({ system, user });
    if (system.includes('hypothesis_scout_a')) return { kind: 'final', text: JSON.stringify({ hypotheses: [
      { id: 'baseline', claim: 'Baseline controller is adequate.', rationale: 'Reference behavior.', predictions: ['Margin remains stable.'], falsifiers: ['Margin collapses.'], evidenceRefs: ['sensor-study'] }
    ] }) };
    if (system.includes('hypothesis_scout_b')) return { kind: 'final', text: JSON.stringify({ hypotheses: [
      { id: 'adaptive', claim: 'Adaptive controller handles dust better.', rationale: 'Adaptive response.', predictions: ['Margin improves under dust.'], falsifiers: ['No improvement under matched dust.'], evidenceRefs: ['control-paper'] }
    ] }) };
    if (system.includes('adversarial_reviewer')) {
      assert.equal(user.hypotheses.length, 2);
      return { kind: 'final', text: JSON.stringify({ challenges: [
        { id: 'dust-counterexample', targetHypothesisId: 'adaptive', counterexample: 'Sensor lag hides transient margin loss.', test: 'Repeat with a lagged sensor trace.', evidenceRef: 'sensor-study' }
      ] }) };
    }
    if (system.includes('experiment_designer')) {
      assert.equal(user.hypotheses.length, 2);
      assert.equal(user.adversarialChallenges.length, 1);
      return { kind: 'final', text: JSON.stringify({ experiments: [
        { id: 'matched-dust-test', question: 'Compare controllers under matched dust loading.', discriminates: ['baseline','adaptive'], method: 'Run a deterministic paired offline simulation.', requiredEvidence: ['temperature_margin'], acceptanceCriteria: [{ metric: 'temperature_margin', operator: 'gte', threshold: 5, unit: 'C' }], falsification: 'Margin below 5 C.', costUnits: 1, executionClass: 'offline' }
      ] }) };
    }
    throw new Error('Unexpected research role');
  } };
}

test('role runner executes isolated scouts, adversarial review and experiment design then compiles a verified plan', async () => {
  const model = fakeModel();
  const cycle = await runResearchRoleCycle({ model, question: 'Which thermal controller is more robust?',
    evidence, constraints: ['offline only'], budget });
  assert.equal(model.calls.length, 4);
  const scoutA = model.calls.find(call => call.system.includes('hypothesis_scout_a'));
  const scoutB = model.calls.find(call => call.system.includes('hypothesis_scout_b'));
  assert.deepEqual(Object.keys(JSON.parse(scoutA.messages ?? JSON.stringify(scoutA.user))).sort(), ['budget','constraints','evidence','question']);
  assert.deepEqual(scoutA.user, scoutB.user);
  assert.equal(cycle.roleExecution.hypothesisScoutContextIsolated, true);
  assert.equal(cycle.plan.hypotheses.length, 2);
  assert.equal(cycle.plan.experimentPlan.selected[0], 'matched-dust-test');
  assert.equal(verifyResearchRoleCycle(cycle), true);
  assert.equal(verifyResearchRoleCycle({ ...cycle, plan: { ...cycle.plan, question: 'tampered' } }), false);
});

test('role runner fails closed when a model role returns malformed JSON', async () => {
  const model = fakeModel();
  const original = model.complete;
  model.complete = async args => args.messages[0].content.includes('hypothesis_scout_a')
    ? { kind: 'final', text: 'not json' } : original(args);
  await assert.rejects(() => runResearchRoleCycle({ model, question: 'Which thermal controller is more robust?',
    evidence, constraints: [], budget }), /RESEARCH_ROLE_JSON_INVALID/);
});
