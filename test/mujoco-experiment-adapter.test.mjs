import test from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { createResearchExperimentAdapterResolver } from '../src/core/research-experiment-adapter-registry.mjs';
import {
  MUJOCO_EXPERIMENT_TOOL,
  MUJOCO_EXPERIMENT_VERIFIER,
  MUJOCO_PYTHON,
  MUJOCO_SCRIPT,
  createMujocoExperimentTools,
  runMujocoExperimentScript
} from '../src/adapters/laboratory/mujoco-experiment-adapter.mjs';

const XML = '<mujoco><option timestep="0.002"/><worldbody><body pos="0 0 2"><freejoint/><geom type="sphere" size="0.1" mass="1"/></body></worldbody></mujoco>';
const fence = {
  projectId: 'project-1', missionId: 'mission-1', runId: 'run-1',
  attemptId: 'attempt-1', generation: 1, planDigest: 'a'.repeat(64)
};

async function mujocoPresent() {
  try {
    await access(MUJOCO_PYTHON, constants.X_OK);
    await access(MUJOCO_SCRIPT, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

test('missing MuJoCo runtime stays not_run and never passes', async () => {
  const receipt = await runMujocoExperimentScript({ xml: XML, steps: 20 }, {
    python: '/tmp/nyaninja-missing-mujoco-python',
    script: '/tmp/nyaninja-missing-mujoco-experiment.py'
  });
  assert.equal(receipt.status, 'not_run');
  assert.equal(receipt.reason, 'MUJOCO_RUNTIME_UNAVAILABLE');
  assert.equal(receipt.productVerification, 'not_run');
  assert.equal(receipt.modelCostUsd, 0);
  assert.notEqual(receipt.status, 'passed');
});

test('adapter and independent verifier register as distinct read-only research tools', async () => {
  const tools = createMujocoExperimentTools({
    runExperiment: async () => ({
      status: 'not_run', reason: 'MUJOCO_RUNTIME_UNAVAILABLE',
      physicalValidation: 'not_run', independentVerification: 'not_run',
      productVerification: 'not_run', modelCostUsd: 0
    })
  });
  const registry = new ToolRegistry();
  for (const tool of tools) registry.register(tool);
  assert.equal(registry.get(MUJOCO_EXPERIMENT_TOOL).risk, 'read');
  assert.deepEqual(registry.get(MUJOCO_EXPERIMENT_TOOL).effects, []);
  const resolver = createResearchExperimentAdapterResolver({
    registry,
    estimateCost: () => 1,
    costEstimatorId: 'zero-model-mujoco',
    costEstimatorVersion: '1.0.0'
  });
  const binding = resolver.resolve({
    experimentId: 'mujoco-1',
    fence,
    adapterId: MUJOCO_EXPERIMENT_TOOL,
    adapterVersion: '1.0.0',
    verifierId: MUJOCO_EXPERIMENT_VERIFIER,
    verifierVersion: '1.0.0',
    input: { xml: XML, steps: 20 }
  });
  assert.equal(binding.adapter.id, MUJOCO_EXPERIMENT_TOOL);
  assert.equal(binding.verifier.id, MUJOCO_EXPERIMENT_VERIFIER);
  assert.equal(resolver.verify(binding).ok, true);
  const unavailable = await registry.get(MUJOCO_EXPERIMENT_TOOL).execute({ xml: XML, steps: 20 });
  assert.equal(unavailable.status, 'not_run');
  assert.notEqual(unavailable.status, 'passed');
});

test('real MuJoCo falling-body experiment replays and independent verifier matches', async () => {
  if (!(await mujocoPresent())) {
    const receipt = await runMujocoExperimentScript({ xml: XML, steps: 100, sampleEvery: 20 });
    assert.equal(receipt.status, 'not_run');
    assert.equal(receipt.reason, 'MUJOCO_RUNTIME_UNAVAILABLE');
    assert.notEqual(receipt.status, 'passed');
    return;
  }
  const [adapter, verifier] = createMujocoExperimentTools();
  const receipt = await adapter.execute({ xml: XML, steps: 100, sampleEvery: 20 });
  assert.equal(receipt.status, 'passed');
  assert.equal(receipt.replayMatches, true);
  assert.equal(receipt.engineVersion, '3.3.5');
  assert.equal(receipt.physicalValidation, 'not_run');
  assert.equal(receipt.productVerification, 'not_run');
  assert.equal(receipt.modelCostUsd, 0);
  assert.ok(receipt.durationMs > 0);
  assert.ok(receipt.frameCount >= 2);
  const verified = await verifier.execute({
    xml: XML, steps: 100, sampleEvery: 20,
    evidenceSha256: receipt.evidenceSha256,
    modelSha256: receipt.modelSha256
  });
  assert.equal(verified.status, 'passed');
  assert.equal(verified.independentVerification, 'passed');
  assert.equal(verified.productVerification, 'not_run');
});

test('negative control: invalid MJCF and mismatched evidence never pass', async () => {
  if (!(await mujocoPresent())) {
    const receipt = await runMujocoExperimentScript({ xml: XML, steps: 10 });
    assert.equal(receipt.status, 'not_run');
    return;
  }
  const [adapter, verifier] = createMujocoExperimentTools();
  const invalid = await adapter.execute({
    xml: '<notmujoco><worldbody/></notmujoco>',
    steps: 10
  });
  assert.notEqual(invalid.status, 'passed');
  const receipt = await adapter.execute({ xml: XML, steps: 40, sampleEvery: 20 });
  assert.equal(receipt.status, 'passed');
  const mismatch = await verifier.execute({
    xml: XML, steps: 40, sampleEvery: 20,
    evidenceSha256: 'b'.repeat(64),
    modelSha256: receipt.modelSha256
  });
  assert.equal(mismatch.status, 'failed');
  assert.equal(mismatch.verdict, 'rejected');
  assert.notEqual(mismatch.productVerification, 'passed');
});
