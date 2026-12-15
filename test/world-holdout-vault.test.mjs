import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createWorldHoldoutRequest, verifyWorldHoldoutAttestation } from '../src/worldforge/world-holdout-vault.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const digest = value => createHash('sha256').update(value).digest('hex');
const modelInput = (id, production) => ({
  id, seed: 9, horizon: 5,
  resources: [{ id: 'energy', unit: 'kWh' }],
  nodes: [
    { id: 'source', stocks: {}, production: { energy: production }, demand: {}, capacity: { energy: 100 } },
    { id: 'town', stocks: {}, production: {}, demand: { energy: 2 }, capacity: { energy: 100 } }
  ],
  flows: [{ id: 'line', from: 'source', to: 'town', resource: 'energy', rate: 10, efficiency: 0.9 }]
});

function attestationFor(request) {
  return {
    schema: 'nyaninja/worldforge-sealed-holdout-attestation/v1',
    requestDigest: request.digest, experimentId: request.experimentId,
    baselineDigest: request.baselineDigest, candidateDigest: request.candidateDigest,
    evaluatorDigest: request.evaluatorDigest,
    scenarioSetCommitment: digest('sealed-scenario-set'),
    baselineRunDigest: digest('baseline-run'), candidateRunDigest: digest('candidate-run'),
    resultDigest: digest('paired-result'), providerId: 'trusted-test-vault',
    scenarioCount: request.minimumScenarios,
    sealedBeforeCandidateEvaluation: true, scenariosWithheldFromCaller: true,
    sameScenariosForBothArms: true, independentExecution: true, replayRejected: true,
    simulationOnly: true, realWorldValidated: false, productionMutation: false,
    executionAuthority: 'none', signature: 'test-signature'
  };
}

test('sealed holdout request is bound and rejects tampering', () => {
  const request = createWorldHoldoutRequest({
    experimentId: 'world-test', baselineDigest: digest('baseline'),
    candidateDigest: digest('candidate'), evaluatorDigest: digest('evaluator'),
    nonce: digest('nonce'), minimumScenarios: 4, maximumScenarios: 8
  });
  const attestation = attestationFor(request);
  assert.equal(verifyWorldHoldoutAttestation(attestation, request), true);
  assert.equal(verifyWorldHoldoutAttestation({ ...attestation, scenariosWithheldFromCaller: false }, request), false);
  assert.equal(verifyWorldHoldoutAttestation({ ...attestation, scenarioDefinitions: [{ secret: true }] }, request), false);
  assert.equal(verifyWorldHoldoutAttestation(attestation, { ...request, experimentId: 'tampered' }), false);
});

test('WorldForge records not_run when no sealed provider is connected', async () => {
  const runtime = createNyaNinjaRuntime({ runId: 'holdout-no-provider' });
  const baseline = await runtime.createWorldModel(modelInput('baseline', 5));
  const candidate = await runtime.createWorldModel(modelInput('candidate', 6));
  const result = await runtime.evaluateWorldHoldout({
    baseline, candidate, evaluatorDigest: digest('evaluator'), minimumScenarios: 2
  });
  assert.equal(result.status, 'not_run');
  assert.equal(result.reason, 'SEALED_HOLDOUT_PROVIDER_NOT_CONNECTED');
  assert.ok(runtime.journal.entries.some(entry =>
    entry.name === 'cognition.worldforge_holdout_request' && entry.status === 'not_run'));
});

test('WorldForge accepts only provider-attested sealed paired results and never promotes', async () => {
  let providerCalls = 0;
  const provider = {
    async evaluateSealedHoldout({ request, baseline, candidate }) {
      providerCalls++;
      assert.ok(baseline.digest);
      assert.ok(candidate.digest);
      return attestationFor(request);
    }
  };
  const runtime = createNyaNinjaRuntime({
    runId: 'holdout-provider',
    worldHoldoutProvider: provider,
    verifyWorldHoldoutProviderAttestation: async () => true
  });
  const baseline = await runtime.createWorldModel(modelInput('baseline', 5));
  const candidate = await runtime.createWorldModel(modelInput('candidate', 6));
  const result = await runtime.evaluateWorldHoldout({
    baseline, candidate, evaluatorDigest: digest('evaluator'), minimumScenarios: 2
  });
  assert.equal(providerCalls, 1);
  assert.equal(result.status, 'completed');
  assert.equal(result.candidateAccepted, false);
  assert.equal(result.candidatePromoted, false);
  assert.ok(runtime.journal.entries.some(entry =>
    entry.name === 'cognition.worldforge_holdout_evaluated' && entry.status === 'completed'));
});

test('WorldForge downgrades a missing signature verifier to unknown', async () => {
  const runtime = createNyaNinjaRuntime({
    runId: 'holdout-no-verifier',
    worldHoldoutProvider: { async evaluateSealedHoldout({ request }) { return attestationFor(request); } }
  });
  const baseline = await runtime.createWorldModel(modelInput('baseline', 5));
  const candidate = await runtime.createWorldModel(modelInput('candidate', 6));
  const result = await runtime.evaluateWorldHoldout({
    baseline, candidate, evaluatorDigest: digest('evaluator'), minimumScenarios: 2
  });
  assert.equal(result.status, 'unknown');
  assert.equal(result.candidateAccepted, false);
});
