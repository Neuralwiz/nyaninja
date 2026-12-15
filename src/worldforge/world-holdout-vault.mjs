import { createHash } from 'node:crypto';

const HASH = /^[a-f0-9]{64}$/;
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function createWorldHoldoutRequest({
  missionId = null, projectId = null, experimentId, baselineDigest, candidateDigest,
  evaluatorDigest, nonce, minimumScenarios = 3, maximumScenarios = 64
} = {}) {
  if (typeof experimentId !== 'string' || !experimentId.trim() || experimentId.length > 160 ||
      !HASH.test(baselineDigest ?? '') || !HASH.test(candidateDigest ?? '') ||
      baselineDigest === candidateDigest || !HASH.test(evaluatorDigest ?? '') ||
      !HASH.test(nonce ?? '') || !Number.isInteger(minimumScenarios) ||
      !Number.isInteger(maximumScenarios) || minimumScenarios < 1 ||
      maximumScenarios < minimumScenarios || maximumScenarios > 256) {
    throw new Error('WORLDFORGE_HOLDOUT_REQUEST_INVALID');
  }
  const payload = {
    schema: 'nyaninja/worldforge-sealed-holdout-request/v1',
    missionId, projectId, experimentId, baselineDigest, candidateDigest,
    evaluatorDigest, nonce, minimumScenarios, maximumScenarios,
    protocol: {
      providerWithholdsScenarioDefinitions: true,
      sameSealedScenariosForBothWorlds: true,
      candidateCannotChooseScenarios: true,
      providerMustRejectReplay: true,
      providerMustReturnSignedAttestation: true
    },
    authority: { worldMutation: false, productionMutation: false, executionAuthority: 'none' }
  };
  return Object.freeze({ ...payload, digest: sha(payload) });
}

export function verifyWorldHoldoutAttestation(attestation, request) {
  if (!request || request.schema !== 'nyaninja/worldforge-sealed-holdout-request/v1' ||
      !HASH.test(request.digest ?? '')) return false;
  const { digest: requestDigest, ...requestPayload } = request;
  const allowedFields = new Set(['schema', 'requestDigest', 'experimentId', 'baselineDigest',
    'candidateDigest', 'evaluatorDigest', 'scenarioSetCommitment', 'baselineRunDigest',
    'candidateRunDigest', 'resultDigest', 'providerId', 'scenarioCount',
    'sealedBeforeCandidateEvaluation', 'scenariosWithheldFromCaller', 'sameScenariosForBothArms',
    'independentExecution', 'replayRejected', 'simulationOnly', 'realWorldValidated',
    'productionMutation', 'executionAuthority', 'signature']);
  if (sha(requestPayload) !== requestDigest || !attestation ||
      Object.keys(attestation).some(key => !allowedFields.has(key)) ||
      attestation.schema !== 'nyaninja/worldforge-sealed-holdout-attestation/v1' ||
      attestation.requestDigest !== request.digest ||
      attestation.experimentId !== request.experimentId ||
      attestation.baselineDigest !== request.baselineDigest ||
      attestation.candidateDigest !== request.candidateDigest ||
      attestation.evaluatorDigest !== request.evaluatorDigest ||
      !HASH.test(attestation.scenarioSetCommitment ?? '') ||
      !HASH.test(attestation.baselineRunDigest ?? '') ||
      !HASH.test(attestation.candidateRunDigest ?? '') ||
      !HASH.test(attestation.resultDigest ?? '') ||
      typeof attestation.providerId !== 'string' || !attestation.providerId.trim() ||
      typeof attestation.signature !== 'string' || !attestation.signature.trim() ||
      !Number.isInteger(attestation.scenarioCount) ||
      attestation.scenarioCount < request.minimumScenarios ||
      attestation.scenarioCount > request.maximumScenarios ||
      attestation.sealedBeforeCandidateEvaluation !== true ||
      attestation.scenariosWithheldFromCaller !== true ||
      attestation.sameScenariosForBothArms !== true ||
      attestation.independentExecution !== true ||
      attestation.replayRejected !== true ||
      attestation.simulationOnly !== true ||
      attestation.realWorldValidated !== false ||
      attestation.productionMutation !== false ||
      attestation.executionAuthority !== 'none') return false;
  return true;
}
