import { createHash } from 'node:crypto';
import {
  evaluateGameSkeptic,
  judgeGameSkepticV1
} from './game-skeptic.mjs';
import { verifyGameSkepticRatchet } from './game-skeptic-ratchet.mjs';
import { evaluateGameSkepticRatchetIsolated } from './game-skeptic-ratchet-process.mjs';

export const GAME_SKEPTIC_RATCHET_BRIDGE_SCHEMA =
  'nyaninja/game-skeptic-ratchet-bridge/v1';

const canonical = value => Array.isArray(value)
  ? '[' + value.map(canonical).join(',') + ']'
  : value && typeof value === 'object'
    ? '{' + Object.keys(value).sort().map(key =>
        JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
    : JSON.stringify(value);
const sha256 = value => createHash('sha256').update(canonical(value)).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const notRun = (reason, identity = {}) => Object.freeze({
  schema: GAME_SKEPTIC_RATCHET_BRIDGE_SCHEMA,
  status: 'not_run',
  passed: false,
  acceptedForReview: false,
  reason,
  ...identity
});

/**
 * The explicit hand-off from trusted Browser Run evidence to the verifier
 * ratchet. This function judges evidence; it does not launch a browser or
 * manufacture measurements. Missing/planned execution stays not_run.
 *
 * Corpus contract:
 * - goodCorpus: source/artifact-bound packets that pass the current skeptic.
 * - exploitCorpus: historical packets rejected by the V1 skeptic.
 * - newExploit: a V1 blind spot (genuine input works, negative-control mutant
 *   is not detected) that V2 must reject.
 */
export async function runGameSkepticRatchetBridge({
  goodCorpus, exploitCorpus, newExploit,
  previousCapsuleHash = null, epoch = 1, maxRunMs = 1000
} = {}) {
  if (!Array.isArray(goodCorpus) || !Array.isArray(exploitCorpus) ||
      !isRecord(newExploit) || !isRecord(newExploit.artifact)) {
    return notRun('GAME_SKEPTIC_RATCHET_INPUT_NOT_EXECUTED');
  }
  if (goodCorpus.length < 1 || goodCorpus.length > 500 ||
      exploitCorpus.length < 1 || exploitCorpus.length > 500) {
    return notRun('GAME_SKEPTIC_RATCHET_CORPUS_INCOMPLETE');
  }

  const all = [...goodCorpus, ...exploitCorpus, newExploit];
  if (all.some(item => !isRecord(item) || typeof item.id !== 'string' ||
      !item.id.trim() || !isRecord(item.artifact) ||
      item.artifact.schema !== 'nyaninja/game-skeptic-proof/v1')) {
    return notRun('GAME_SKEPTIC_RATCHET_ARTIFACT_INVALID');
  }
  if (new Set(all.map(item => item.id)).size !== all.length) {
    return Object.freeze({
      schema: GAME_SKEPTIC_RATCHET_BRIDGE_SCHEMA,
      status: 'failed',
      passed: false,
      acceptedForReview: false,
      reason: 'GAME_SKEPTIC_RATCHET_CORPUS_IDS_NOT_UNIQUE'
    });
  }

  const good = goodCorpus.map(item => evaluateGameSkeptic(item.artifact));
  const historical = exploitCorpus.map(item => evaluateGameSkeptic(item.artifact));
  const fresh = evaluateGameSkeptic(newExploit.artifact);

  if ([...good, ...historical, fresh].some(proof => proof.status === 'not_run')) {
    return notRun('GAME_SKEPTIC_BROWSER_EVIDENCE_NOT_EXECUTED', {
      evidence: {
        good: good.map(proof => proof.status),
        historical: historical.map(proof => proof.status),
        newExploit: fresh.status
      }
    });
  }
  if (good.some(proof => proof.status !== 'passed') ||
      historical.some((proof, index) =>
        judgeGameSkepticV1(exploitCorpus[index].artifact) !== 'failed') ||
      judgeGameSkepticV1(newExploit.artifact) !== 'passed' ||
      fresh.status !== 'failed') {
    return Object.freeze({
      schema: GAME_SKEPTIC_RATCHET_BRIDGE_SCHEMA,
      status: 'failed',
      passed: false,
      acceptedForReview: false,
      reason: 'GAME_SKEPTIC_RATCHET_CORPUS_CONTRACT_FAILED',
      evidence: {
        good: good.map(proof => proof.status),
        historical: historical.map(proof => proof.status),
        newExploit: fresh.status,
        newExploitV1: judgeGameSkepticV1(newExploit.artifact)
      }
    });
  }

  const result = await evaluateGameSkepticRatchetIsolated({
    goodCorpus, exploitCorpus, newExploit,
    previousCapsuleHash, epoch, maxRunMs
  });
  if (result.status === 'not_run') {
    return notRun(result.reason, { execution: result.process });
  }
  const body = {
    schema: GAME_SKEPTIC_RATCHET_BRIDGE_SCHEMA,
    status: result.acceptedForReview ? 'eligible_for_tcb_review' : 'rejected',
    passed: result.acceptedForReview,
    acceptedForReview: result.acceptedForReview,
    reason: result.reason,
    execution: result.process,
    corpusDigest: result.capsule.corpusDigest,
    evidence: {
      good: good.map(proof => ({ runId: proof.runId, evidenceDigest: proof.evidenceDigest })),
      historical: historical.map(proof => ({ runId: proof.runId, evidenceDigest: proof.evidenceDigest })),
      newExploit: {
        runId: fresh.runId,
        evidenceDigest: fresh.evidenceDigest,
        v1Status: judgeGameSkepticV1(newExploit.artifact),
        v2Status: fresh.status
      }
    },
    ratchet: result.capsule
  };
  return Object.freeze({ ...body, bridgeSha256: sha256(body) });
}

export function verifyGameSkepticRatchetBridge(bridge, options = {}) {
  if (!isRecord(bridge) ||
      bridge.schema !== GAME_SKEPTIC_RATCHET_BRIDGE_SCHEMA ||
      bridge.status !== 'eligible_for_tcb_review' ||
      bridge.passed !== true || bridge.acceptedForReview !== true ||
      bridge.ratchet?.corpusDigest !== bridge.corpusDigest ||
      !verifyGameSkepticRatchet({
        schema: 'nyaninja/game-skeptic-ratchet-result/v1',
        acceptedForReview: true,
        capsule: bridge.ratchet
      }, options)) return false;
  const { bridgeSha256, ...body } = bridge;
  return /^[a-f0-9]{64}$/.test(bridgeSha256 ?? '') &&
    sha256(body) === bridgeSha256;
}
