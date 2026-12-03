import { createHash } from 'node:crypto';

export const GAME_SKEPTIC_SCHEMA = 'nyaninja/game-skeptic-proof/v1';
export const GAME_SKEPTIC_MUTATION = 'input_capture_block';
const SHA256 = /^[a-f0-9]{64}$/;
const DEVICES = Object.freeze(['desktop', 'mobile']);
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' :
  value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}' : JSON.stringify(value);
const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const notRun = (reason, identity = {}) => ({
  schema: GAME_SKEPTIC_SCHEMA,
  status: 'not_run',
  passed: false,
  reason,
  ...identity
});

/**
 * Judge source/artifact-bound browser evidence. This parser does not run a
 * browser itself: only the trusted Browser Run adapter may create the raw
 * measurements. Missing execution is explicitly not_run, never a green.
 */
export function evaluateGameSkeptic({
  runId, sourceDigest, artifactSha256, checks = [], mutants = [],
  minInputEffect = 0.05
} = {}) {
  const identity = { runId, sourceDigest, artifactSha256 };
  if (typeof runId !== 'string' || !runId || runId.length > 120 ||
      !SHA256.test(sourceDigest ?? '') || !SHA256.test(artifactSha256 ?? '') ||
      !Number.isFinite(minInputEffect) || minInputEffect <= 0 || minInputEffect > 10) {
    return notRun('GAME_SKEPTIC_CONTRACT_INVALID', identity);
  }
  if (!Array.isArray(checks) || !Array.isArray(mutants)) {
    return notRun('GAME_SKEPTIC_EVIDENCE_INVALID', identity);
  }
  if (checks.length === 0 || mutants.length === 0) {
    return notRun('GAME_SKEPTIC_EVIDENCE_NOT_EXECUTED', identity);
  }

  const checkByDevice = new Map(checks.map(row => [row?.device, row]));
  const mutantByDevice = new Map(mutants.map(row => [row?.device, row]));
  if (checkByDevice.size !== checks.length || mutantByDevice.size !== mutants.length) {
    return notRun('GAME_SKEPTIC_DUPLICATE_DEVICE', identity);
  }

  const genuine = DEVICES.map(device => {
    const row = checkByDevice.get(device);
    if (!isRecord(row) || row.status === 'not_run' || row.status === 'planned_not_run') {
      return { device, status: 'not_run', reason: 'GAME_INPUT_CHECK_NOT_EXECUTED' };
    }
    if (row.status !== 'passed' ||
        row.sourceDigest !== sourceDigest || row.artifactSha256 !== artifactSha256 ||
        !SHA256.test(row.replayDigest ?? '') ||
        !Number.isFinite(row.inputEffect) || row.inputEffect < minInputEffect ||
        row.loaded !== true || row.consoleErrors?.length) {
      return { device, status: 'failed', reason: 'GAME_INPUT_RESPONSE_NOT_PROVEN' };
    }
    return { device, status: 'passed', replayDigest: row.replayDigest, inputEffect: row.inputEffect };
  });

  const adversarial = DEVICES.map(device => {
    const row = mutantByDevice.get(device);
    const valid = isRecord(row) &&
      row.mutation === GAME_SKEPTIC_MUTATION &&
      row.sourceDigest === sourceDigest && row.artifactSha256 === artifactSha256 &&
      row.loaded === true && Number.isInteger(row.interceptedInputs) &&
      row.interceptedInputs >= 1 && row.status === 'failed' &&
      ['GAME_INPUT_RESPONSE_NOT_PROVEN', 'GAME_INPUT_IGNORED', 'GAME_PLAYFIELD_STATIC'].includes(row.reason) &&
      SHA256.test(row.mutantReplayDigest ?? '');
    return valid
      ? { device, status: 'passed', mutation: GAME_SKEPTIC_MUTATION, interceptedInputs: row.interceptedInputs, mutantReplayDigest: row.mutantReplayDigest }
      : { device, status: !row || row.status === 'not_run' || row.status === 'planned_not_run' ? 'not_run' : 'failed', reason: 'SKEPTIC_MUTATION_NOT_PROVEN', mutation: GAME_SKEPTIC_MUTATION };
  });

  const genuinePassed = genuine.every(row => row.status === 'passed');
  const skepticPassed = adversarial.every(row => row.status === 'passed');
  const hasNotRun = genuine.some(row => row.status === 'not_run') || adversarial.some(row => row.status === 'not_run');
  const status = genuinePassed && skepticPassed ? 'passed' : hasNotRun ? 'not_run' : 'failed';
  const body = {
    schema: GAME_SKEPTIC_SCHEMA,
    status,
    passed: status === 'passed',
    reason: status === 'passed' ? null : status === 'not_run' ? 'GAME_SKEPTIC_EVIDENCE_NOT_EXECUTED' : !genuinePassed ? 'GAME_SELFPLAY_NOT_VERIFIED' : 'SKEPTIC_MUTATION_NOT_PROVEN',
    scope: 'source-bound-input-response-and-negative-control-not-game-win',
    runId, sourceDigest, artifactSha256,
    contract: {
      devices: [...DEVICES],
      mutation: GAME_SKEPTIC_MUTATION,
      minInputEffect
    },
    genuine,
    adversarial,
    evidence: { checks: structuredClone(checks), mutants: structuredClone(mutants) },
    evidenceDigest: digest({ checks, mutants })
  };
  return Object.freeze(body);
}

export function verifyGameSkepticProof(proof, expected = {}) {
  if (!isRecord(proof) || proof.schema !== GAME_SKEPTIC_SCHEMA ||
      proof.status !== 'passed' || proof.passed !== true ||
      proof.runId !== expected.runId ||
      proof.sourceDigest !== expected.sourceDigest ||
      proof.artifactSha256 !== expected.artifactSha256 ||
      !SHA256.test(proof.evidenceDigest ?? '') ||
      !isRecord(proof.evidence) ||
      digest(proof.evidence) !== proof.evidenceDigest) return false;
  const recomputed = evaluateGameSkeptic({
    runId: proof.runId,
    sourceDigest: proof.sourceDigest,
    artifactSha256: proof.artifactSha256,
    checks: proof.evidence.checks,
    mutants: proof.evidence.mutants,
    minInputEffect: proof.contract?.minInputEffect
  });
  return recomputed.status === 'passed' &&
    canonical(recomputed.genuine) === canonical(proof.genuine) &&
    canonical(recomputed.adversarial) === canonical(proof.adversarial) &&
    canonical(recomputed.contract) === canonical(proof.contract);
}

/** Legacy V1 judgement is intentionally weaker and exists only as ratchet baseline. */
export function judgeGameSkepticV1(artifact = {}) {
  const { runId, sourceDigest, artifactSha256, checks = [] } = artifact;
  if (typeof runId !== 'string' || !SHA256.test(sourceDigest ?? '') ||
      !SHA256.test(artifactSha256 ?? '') || !Array.isArray(checks)) return 'failed';
  const byDevice = new Map(checks.map(row => [row?.device, row]));
  return DEVICES.every(device => {
    const row = byDevice.get(device);
    return row?.status === 'passed' && row.sourceDigest === sourceDigest &&
      row.artifactSha256 === artifactSha256 && Number.isFinite(row.inputEffect) &&
      row.inputEffect >= 0.05 && SHA256.test(row.replayDigest ?? '');
  }) ? 'passed' : 'failed';
}

export function judgeGameSkepticV2(artifact = {}) {
  const proof = evaluateGameSkeptic(artifact);
  return proof.status === 'passed' ? 'passed' : proof.status === 'not_run' ? 'inconclusive' : 'failed';
}
