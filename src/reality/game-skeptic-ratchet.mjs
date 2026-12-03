import { createHash } from 'node:crypto';
import { evaluateVerifierUpgrade, verifyVerifierUpgradeCapsule } from './verifier-ratchet.mjs';
import {
  GAME_SKEPTIC_SCHEMA,
  judgeGameSkepticV1,
  judgeGameSkepticV2,
  verifyGameSkepticProof
} from './game-skeptic.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const V1_MANIFEST = 'nyaninja/game-skeptic/v1:genuine-input-response-only';
const V2_MANIFEST = 'nyaninja/game-skeptic/v2:genuine-input-response+source-bound-adversarial-negative-control';
export const GAME_SKEPTIC_RATCHET_V1 = Object.freeze({ id: 'game-skeptic-v1', hash: sha(V1_MANIFEST) });
export const GAME_SKEPTIC_RATCHET_V2 = Object.freeze({ id: 'game-skeptic-v2', hash: sha(V2_MANIFEST) });

function judge(verifier, artifact) {
  if (verifier.id === GAME_SKEPTIC_RATCHET_V1.id) return judgeGameSkepticV1(artifact);
  if (verifier.id === GAME_SKEPTIC_RATCHET_V2.id) return judgeGameSkepticV2(artifact);
  return 'inconclusive';
}

/**
 * Run the verifier ratchet against real, source/artifact-bound game-skeptic
 * evidence packets. The new exploit must be a V1 blind spot and V2 must reject
 * it, while known-good and historical exploit corpora remain stable.
 */
export async function evaluateGameSkepticRatchet({
  goodCorpus, exploitCorpus, newExploit,
  previousCapsuleHash = null, epoch = 1, maxRunMs = 1000
} = {}) {
  const valid = [ ...(goodCorpus ?? []), ...(exploitCorpus ?? []), newExploit ];
  for (const item of valid) {
    if (item?.artifact?.schema !== GAME_SKEPTIC_SCHEMA) {
      throw new Error('GAME_SKEPTIC_RATCHET_ARTIFACT_SCHEMA_INVALID');
    }
  }
  const result = await evaluateVerifierUpgrade({
    runVerifier: async (verifier, { artifact }) => ({
      status: judge(verifier, artifact),
      durationMs: 0
    }),
    v1: GAME_SKEPTIC_RATCHET_V1,
    v2: GAME_SKEPTIC_RATCHET_V2,
    goodCorpus,
    exploitCorpus,
    newExploit,
    previousCapsuleHash,
    epoch,
    maxRunMs
  });
  return Object.freeze({
    schema: 'nyaninja/game-skeptic-ratchet-result/v1',
    acceptedForReview: result.promote,
    reason: result.reason,
    capsule: result.capsule
  });
}

export function verifyGameSkepticRatchet(result, options = {}) {
  return result?.schema === 'nyaninja/game-skeptic-ratchet-result/v1' &&
    result.acceptedForReview === true &&
    verifyVerifierUpgradeCapsule(result.capsule, options) &&
    result.capsule.previousVerifier?.hash === GAME_SKEPTIC_RATCHET_V1.hash &&
    result.capsule.nextVerifier?.hash === GAME_SKEPTIC_RATCHET_V2.hash;
}
