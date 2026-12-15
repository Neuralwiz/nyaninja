import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const HASH = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha256 = value => createHash('sha256').update(value).digest('hex');

function verifyRequirementContract(contract) {
  if (!isRecord(contract) ||
      !['nyaninja/requirement-contract/v1', 'nyaninja/game-requirement-contract/v1'].includes(contract.schema) ||
      typeof contract.intent !== 'string' || !contract.intent.trim() || contract.intent.length > 12_000 ||
      !Array.isArray(contract.objectives) || contract.objectives.length < 1 || contract.objectives.length > 24 ||
      !HASH.test(contract.sourceDigest ?? '') || !HASH.test(contract.digest ?? '') ||
      sha256(contract.intent) !== contract.sourceDigest) fail('PRODUCT_GENOME_REQUIREMENT_CONTRACT_INVALID');
  const allowed = contract.schema === 'nyaninja/game-requirement-contract/v1'
    ? ['schema', 'gameDesign', 'intent', 'objectives', 'sourceDigest', 'digest']
    : ['schema', 'intent', 'objectives', 'sourceDigest', 'digest'];
  if (Object.keys(contract).some(key => !allowed.includes(key)) ||
      (contract.schema === 'nyaninja/requirement-contract/v1' && contract.gameDesign !== undefined)) {
    fail('PRODUCT_GENOME_REQUIREMENT_CONTRACT_INVALID');
  }
  const ids = new Set();
  for (const objective of contract.objectives) {
    if (!isRecord(objective) || !ID.test(objective.id ?? '') ||
        typeof objective.sourceText !== 'string' || !objective.sourceText ||
        !contract.intent.includes(objective.sourceText) ||
        typeof objective.outcome !== 'string' || !objective.outcome.trim() ||
        typeof objective.importance !== 'number' || !Number.isFinite(objective.importance) ||
        objective.importance < 0 || objective.importance > 1 || ids.has(objective.id)) {
      fail('PRODUCT_GENOME_REQUIREMENT_OBJECTIVE_INVALID');
    }
    ids.add(objective.id);
  }
  const body = {
    schema: contract.schema,
    ...(contract.gameDesign === undefined ? {} : { gameDesign: contract.gameDesign }),
    intent: contract.intent,
    objectives: contract.objectives,
    sourceDigest: contract.sourceDigest
  };
  if (sha256(JSON.stringify(body)) !== contract.digest) fail('PRODUCT_GENOME_REQUIREMENT_DIGEST_MISMATCH');
}

function verifyProfile(profile, schema, errorCode) {
  if (profile == null) return null;
  if (!isRecord(profile) || profile.schema !== schema || !HASH.test(profile.profileDigest ?? '')) {
    fail(errorCode);
  }
  const { profileDigest, ...body } = profile;
  if (sha256(JSON.stringify(body)) !== profileDigest) fail(errorCode + '_DIGEST_MISMATCH');
  return profile;
}

/**
 * Compose existing project/product inspection and verified Mission journals into
 * one read-only product model. This is a projection, not a second source of truth.
 * Source patterns, browser observations and requirement intent remain distinct.
 */
export async function createProductGenomeSnapshot({
  missionId, planDigest, requirementContract,
  projectProfile = null, experienceProfile = null, journals = []
} = {}) {
  if (!ID.test(missionId ?? '') || !HASH.test(planDigest ?? '')) {
    fail('PRODUCT_GENOME_IDENTITY_INVALID');
  }
  verifyRequirementContract(requirementContract);
  const project = verifyProfile(projectProfile, 'nyaninja/project-intelligence/v1', 'PRODUCT_GENOME_PROJECT_PROFILE_INVALID');
  const experience = verifyProfile(experienceProfile, 'nyaninja/product-experience-intelligence/v1', 'PRODUCT_GENOME_EXPERIENCE_PROFILE_INVALID');
  if (!Array.isArray(journals) || journals.length > 32) fail('PRODUCT_GENOME_JOURNALS_INVALID');

  const receipts = [];
  for (const journal of journals) {
    if (!journal || !Array.isArray(journal.entries) || typeof journal.verify !== 'function' ||
        typeof journal.runId !== 'string' || !ID.test(journal.runId) ||
        (journal.missionId != null && journal.missionId !== missionId)) {
      fail('PRODUCT_GENOME_JOURNAL_INVALID');
    }
    if (journal.tail && typeof journal.tail.then === 'function') await journal.tail;
    if (!await journal.verify()) fail('PRODUCT_GENOME_JOURNAL_INTEGRITY_FAILED');
    for (const entry of journal.entries) {
      if (entry?.missionId != null && entry.missionId !== missionId) {
        fail('PRODUCT_GENOME_JOURNAL_MISSION_MISMATCH');
      }
      if (entry?.runId !== journal.runId || !Number.isSafeInteger(entry.seq) ||
          !HASH.test(entry.hash ?? '') || typeof entry.kind !== 'string' ||
          typeof entry.name !== 'string' || typeof entry.status !== 'string') {
        fail('PRODUCT_GENOME_JOURNAL_RECEIPT_INVALID');
      }
      receipts.push({
        runId: entry.runId, seq: entry.seq, kind: entry.kind,
        name: entry.name, status: entry.status, hash: entry.hash
      });
      if (receipts.length > 4000) fail('PRODUCT_GENOME_RECEIPT_LIMIT');
    }
  }
  receipts.sort((a, b) => a.runId.localeCompare(b.runId) || a.seq - b.seq);
  const evidenceReceipts = receipts.filter(item => item.kind === 'evidence');
  const unknownReceipts = receipts.filter(item => ['unknown', 'not_run', 'timed_out', 'cancelled'].includes(item.status));
  const runtimeObservations = receipts.filter(item =>
    /^(?:browser|runtime|game|playtest|build|test|reality|adaptive_experiment)\./i.test(item.name));

  const body = {
    schema: 'nyaninja/product-genome/v1',
    missionId,
    planDigest,
    requirementModel: {
      schema: requirementContract.schema,
      digest: requirementContract.digest,
      sourceDigest: requirementContract.sourceDigest,
      objectives: requirementContract.objectives.map(item => ({
        id: item.id, sourceText: item.sourceText, outcome: item.outcome, importance: item.importance
      })),
      gameDesign: requirementContract.gameDesign ?? null
    },
    projectModel: project ? {
      status: project.status,
      profileDigest: project.profileDigest,
      inventory: project.inventory,
      manifests: project.manifests,
      lockfiles: project.lockfiles,
      toolchains: project.toolchains,
      dependencies: project.dependencies.map(item => ({ name: item.name, declaredVersion: item.declaredVersion, section: item.section })),
      extensions: project.extensions
    } : { status: 'not_inspected', profileDigest: null },
    experienceModel: experience ? {
      status: experience.status,
      profileDigest: experience.profileDigest,
      productSurface: experience.productSurface,
      signals: experience.signals,
      interpretation: experience.interpretation
    } : { status: 'not_inspected', profileDigest: null },
    realityModel: {
      journalCount: journals.length,
      receiptCount: receipts.length,
      evidenceReceiptCount: evidenceReceipts.length,
      runtimeObservationCount: runtimeObservations.length,
      unknownReceiptCount: unknownReceipts.length,
      chainIntegrity: journals.length ? 'verified' : 'not_available',
      outcomeVerification: 'not_asserted',
      receipts: receipts.slice(-600),
      receiptsTruncated: receipts.length > 600
    },
    epistemicBoundary: {
      sourceDiscovery: project?.status ?? 'not_inspected',
      sourceExperienceAnalysis: experience?.status ?? 'not_inspected',
      visualQuality: 'not_assessed',
      runtimeBehavior: runtimeObservations.length ? 'observed_not_independently_concluded' : 'not_observed',
      requirementConformance: 'not_asserted',
      unknownAndNotRunAreFailuresToProve: true
    },
    limitations: [
      'This genome is a read-only projection of existing source profiles, owner-grounded requirements and verified journal receipts.',
      'Source inspection is not proof of runtime behavior; runtime observation is not proof of backend truth.',
      'A recorded receipt is not a successful outcome unless its own verifier and evidence chain establish that outcome.',
      'Missing profiles or runtime evidence remain explicitly unavailable rather than being inferred.'
    ]
  };
  return Object.freeze({ ...body, genomeDigest: sha256(canonicalJson(body)) });
}

/** Recheck a genome before binding a generated experiment to it. */
export function assertProductGenomeSnapshot(snapshot, expected = {}) {
  if (!isRecord(snapshot) || snapshot.schema !== 'nyaninja/product-genome/v1' ||
      snapshot.missionId !== expected.missionId || snapshot.planDigest !== expected.planDigest ||
      !HASH.test(snapshot.genomeDigest ?? '')) fail('PRODUCT_GENOME_FENCE_MISMATCH');
  const { genomeDigest, ...body } = snapshot;
  if (sha256(canonicalJson(body)) !== genomeDigest) fail('PRODUCT_GENOME_DIGEST_INVALID');
  return true;
}
