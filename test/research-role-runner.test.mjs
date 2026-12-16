import test from 'node:test';
import assert from 'node:assert/strict';
import { runResearchRoleCycle, verifyResearchRoleCycle } from '../src/reality/research-role-runner.mjs';
import { createResearchRoleRunnerTool } from '../src/core/mission-research-role-runner-tool.mjs';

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
  assert.deepEqual(Object.keys(scoutA.user).sort(), ['budget','constraints','evidence','question']);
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

test('Mission role runner enforces one bounded role cycle per run and journals the receipt', async () => {
  const model = fakeModel();
  const events = [];
  const tool = createResearchRoleRunnerTool({ model, emit: event => events.push(event) });
  const input = { question: 'Which thermal controller is more robust?', evidence,
    constraints: ['offline only'], budget };
  const receipt = await tool.execute(input);
  assert.equal(verifyResearchRoleCycle(receipt), true);
  const completedEvents = events.filter(event => event.type === 'mission.research_role_cycle_completed');
  assert.equal(completedEvents.length, 1);
  assert.equal(completedEvents[0].modelCalls, 4);
  assert.equal(events.filter(event => event.type === 'agent.model_started').length, 4);
  assert.equal(events.filter(event => event.type === 'agent.model_completed').length, 4);
  assert.equal(model.calls.length, 4);
  await assert.rejects(() => tool.execute(input), /RESEARCH_ROLE_CYCLE_RUN_LIMIT/);
  assert.equal(model.calls.length, 4);
});

test('role runner emits visible start and completion activity for every specialist stage', async () => {
  const events = [];
  await runResearchRoleCycle({ model: fakeModel(), question: 'Which thermal controller is more robust?',
    evidence, constraints: [], budget, onProgress: event => events.push(event) });
  const starts = events.filter(event => event.type === 'agent.model_started').map(event => event.stage).sort();
  const completed = events.filter(event => event.type === 'agent.model_completed').map(event => event.stage).sort();
  assert.deepEqual(starts, ['adversarial_reviewer','experiment_designer','hypothesis_scout_a','hypothesis_scout_b']);
  assert.deepEqual(completed, starts);
});

test('role runner validates budget and evidence before spending model calls', async () => {
  const model = fakeModel();
  await assert.rejects(() => runResearchRoleCycle({ model, question: 'Which thermal controller is more robust?',
    evidence, constraints: [], budget: { maxExperiments: 0, maxCostUnits: 1 } }), /RESEARCH_ROLE_CYCLE_INPUT_INVALID/);
  assert.equal(model.calls.length, 0);
});

test('a failed independent scout aborts its still-running sibling model call', async () => {
  let siblingAborted = false;
  const model = { provider: 'test-local', model: 'qwen-test', async complete({ messages, signal }) {
    const system = messages[0].content;
    if (system.includes('hypothesis_scout_a')) throw new Error('SCOUT_A_FAILED');
    if (system.includes('hypothesis_scout_b')) return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => {
        siblingAborted = true;
        reject(new Error('SIBLING_ABORTED'));
      }, { once: true });
    });
    throw new Error('Unexpected later role should not run');
  } };
  await assert.rejects(() => runResearchRoleCycle({ model, question: 'Which thermal controller is more robust?',
    evidence, constraints: [], budget }), /SCOUT_A_FAILED/);
  assert.equal(siblingAborted, true);
});
