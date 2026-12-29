import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROJECT_ID, isolationAvailable, localCoordinator, localExecution, localRepairSandbox, runFixtureChat
} from './support/algorithm-chat-harness.mjs';

const output = latest => latest?.output ?? latest;
const genesis = {
  conditions: { lengthM: 1, loadN: 100, youngPa: 70e9, densityKgM3: 2700, maxStressPa: 100e6, maxDeflectionM: 0.01 },
  baseline: { id: 'base', widthM: 0.04, heightM: 0.08 },
  axes: [{ metric: 'massKg', unit: 'kg', min: 0, max: 10, bins: 4 }, { metric: 'deflectionM', unit: 'm', min: 0, max: 0.01, bins: 4 }],
  generations: 4, evaluationBudget: 12
};

const plan = missionId => ({
  schema: 'nyaninja/mission-plan/v1', projectId: PROJECT_ID, missionId, maxParallelism: 1,
  tasks: [{
    id: 'inspect', goal: 'Read the current workspace file and bind the result.',
    capability: { id: 'workspace.read', version: '1.0.0' }, risk: 'read', permissions: ['workspace.read'], dependsOn: [],
    context: { toolArguments: { path: 'src/value.mjs' } }, resultSchema: 'nyaninja/mission-task-result/v1'
  }]
});

test('chat carries Genesis results, pulse questions and observed environments into later decisions', async () => {
  const coordinator = localCoordinator();
  const execution = await localExecution({ blender: true });
  const sandbox = localRepairSandbox();
  try {
    let evolved = null;
    const first = await runFixtureChat({
      coordinator, execution, sandbox, missionId: 'continuity-a', connectingIp: '198.51.100.120',
      message: 'Optimize a beam design with an experiment and inspect the workspace.',
      decide: ({ step, latest }) => {
        if (step === 1) return { name: 'genesis_beam_evolution', args: genesis };
        if (step === 2) {
          evolved = output(latest);
          return { name: 'workspace_read_file', args: { path: 'src/missing.mjs' } };
        }
        return null;
      }
    });
    assert.equal(first.status, 200);
    const receipt = first.receipts.find(row => row.name === 'genesis_beam_evolution');
    assert.equal(receipt?.output?.stored?.status, 'stored', JSON.stringify(evolved).slice(0, 300));
    const pulse = first.receipts.find(row => row.name === 'intelligence.pulse');
    assert.ok(pulse?.output?.nextQuestionId, 'the failed read leaves a pulse question');

    const missionId = 'continuity-a';
    const second = await runFixtureChat({
      coordinator, execution, sandbox, missionId, connectingIp: '198.51.100.121',
      message: 'Continue the beam design work and inspect the workspace.',
      decide: ({ step }) => {
        if (step === 1) return { name: 'computer_observe', args: {} };
        if (step === 2) return { name: 'mission_commit_plan', args: { plan: plan(missionId) } };
        return null;
      }
    });
    const opening = JSON.stringify(second.inputs[0]);
    assert.match(opening, /STORED GENESIS BEAM RESULTS/);
    assert.ok(opening.includes(receipt.output.evolutionSha256.slice(0, 12)));
    assert.ok(opening.includes('Prior intelligence pulse left question ' + pulse.output.nextQuestionId), opening.slice(-2000));
    const commit = second.receipts.find(row => row.name === 'mission_commit_plan');
    assert.equal(commit?.status, 'ok', JSON.stringify(commit?.output).slice(0, 400));
    const environment = commit.output.capabilityCompile.chatView.environment;
    assert.notEqual(environment.status, 'not_run');
    assert.equal(environment.blender, true);
  } finally {
    execution.cleanup();
  }
});

const scale = 'def solve(data):\n    v = data.get("v")\n    if not isinstance(v, (int, float)):\n        raise ValueError("v")\n    return {"w": v * 2}\n';
const suite = n => ({
  fixtures: [{ id: 'a', input: { v: n }, expected: { w: n * 2 } }, { id: 'b', input: { v: n + 1 }, expected: { w: (n + 1) * 2 } }],
  holdout: [{ id: 'c', input: { v: n + 2 }, expected: { w: (n + 2) * 2 } }],
  negatives: [{ id: 'd', input: { v: 'x' + n } }]
});

test('chat keeps measured method reuse outcomes across separate missions', { skip: !isolationAvailable }, async () => {
  const coordinator = localCoordinator();
  const execution = await localExecution();
  const sandbox = localRepairSandbox();
  try {
    let stored = null;
    await runFixtureChat({
      coordinator, execution, sandbox, missionId: 'usage-a', connectingIp: '198.51.100.122',
      message: 'Develop and verify an algorithm that doubles a value, and store the method.',
      decide: ({ step, latest }) => {
        if (step === 1) return { name: 'algorithm_evaluate', args: {
          algorithmId: 'double_value', language: 'python', source: scale, ...suite(1), persistMethod: true, applicability: ['scaling'],
          properties: { generator: { v: { kind: 'number', min: -10, max: 10 } }, checks: [{ kind: 'varies', output: 'w' }, { kind: 'deterministic', output: 'w' }], samples: 4 }
        } };
        stored = output(latest);
        return null;
      }
    });
    assert.equal(stored.storedMethod.status, 'stored', JSON.stringify(stored).slice(0, 400));
    const identity = stored.storedMethod.identity;
    const outcomes = [];
    const wrong = suite(20);
    wrong.fixtures[0].expected = { w: 999 };
    await runFixtureChat({
      coordinator, execution, sandbox, missionId: 'usage-b', connectingIp: '198.51.100.123',
      message: 'Reuse the stored scaling algorithm method on new values.',
      decide: ({ step, latest }) => {
        if (step === 1) return { name: 'algorithm_method_reuse', args: { action: 'reuse', identity, applicability: 'scaling', ...suite(10) } };
        if (step === 2) { outcomes.push(output(latest)); return { name: 'algorithm_method_reuse', args: { action: 'reuse', identity, applicability: 'scaling', ...wrong } }; }
        if (step === 3) { outcomes.push(output(latest)); return { name: 'algorithm_method_reuse', args: { action: 'reuse', identity, applicability: 'other', ...suite(30) } }; }
        outcomes.push(output(latest));
        return null;
      }
    });
    assert.deepEqual(outcomes.slice(0, 3).map(item => item.status), ['passed', 'failed', 'refused']);
    assert.equal(outcomes[0].usage, 'recorded');
    let discovered = null;
    const third = await runFixtureChat({
      coordinator, execution, sandbox, missionId: 'usage-c', connectingIp: '198.51.100.124',
      message: 'Find a stored algorithm method for scaling values.',
      decide: ({ step, latest }) => {
        if (step === 1) return { name: 'algorithm_method_reuse', args: { action: 'discover' } };
        discovered = output(latest);
        return null;
      }
    });
    assert.match(JSON.stringify(third.inputs[0]), /reuse history: 1 passed, 1 failed/);
    const evidence = discovered.methods[0].priorEvidence;
    assert.equal(evidence.successfulReuses, 1);
    assert.equal(evidence.failedReuses, 1);
    assert.equal(evidence.lastReuseStatus, 'failed');
    const provenance = discovered.methods[0].provenance;
    assert.equal(provenance.origin.missionId, 'usage-a');
    assert.ok(provenance.origin.runId);
    assert.equal(provenance.lifecycle, 'stored');
    assert.equal(provenance.reverificationRequired, true);
    assert.equal(outcomes[0].provenance.origin.missionId, 'usage-a');
    assert.equal(outcomes[0].grantsPermission, false);
  } finally {
    execution.cleanup();
  }
});
