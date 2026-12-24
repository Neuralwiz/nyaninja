import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const HASH = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const PRODUCT_RECEIPT_TOOL_NAME = /^(?:browser[._]|runtime[._]|game[._]|gameplay_|playtest[._]|build[._]|test[._]|reality[._]|project_build$|artifact_|computer_observe$|terminal_exec$|laboratory_)/i;
const RUNTIME_OBSERVATION_TOOL_NAME = /^(?:browser[._]|runtime[._]|game_(?:world_experiment|ecosystem_experiment)|gameplay_|playtest[._]|test[._]|reality[._]|computer_observe$|laboratory_)/i;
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
  if (contract.gameDesign !== undefined && contract.gameDesign !== null && !isRecord(contract.gameDesign)) {
    fail('PRODUCT_GENOME_GAME_DESIGN_INVALID');
  }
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
  if (!['inspected', 'partial', 'incomplete', 'unknown'].includes(profile.status)) fail(errorCode + '_STATUS_INVALID');
  if (schema === 'nyaninja/project-intelligence/v1' &&
      (!isRecord(profile.inventory) || !Array.isArray(profile.manifests) || profile.manifests.length > 5000 ||
       !Array.isArray(profile.lockfiles) || profile.lockfiles.length > 5000 ||
       !Array.isArray(profile.toolchains) || profile.toolchains.length > 5000 ||
       !Array.isArray(profile.dependencies) || profile.dependencies.length > 20_000 ||
       !Array.isArray(profile.extensions) || profile.extensions.length > 5000 ||
       !profile.manifests.every(isRecord) || !profile.lockfiles.every(isRecord) ||
       !profile.toolchains.every(isRecord) || !profile.dependencies.every(item => isRecord(item) && typeof item.name === 'string') ||
       !profile.extensions.every(isRecord))) fail(errorCode + '_SHAPE_INVALID');
  if (schema === 'nyaninja/product-experience-intelligence/v1' &&
      (!isRecord(profile.productSurface) || !Array.isArray(profile.productSurface.pageCandidates) ||
       !Array.isArray(profile.productSurface.stylesheetCandidates) || !Array.isArray(profile.productSurface.routeHints) ||
       !Array.isArray(profile.productSurface.visualAssets) || !isRecord(profile.signals) ||
       !isRecord(profile.interpretation))) fail(errorCode + '_SHAPE_INVALID');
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
      // Projection receipts must not feed back into their own digest; proposals are not runtime observations.
      if (entry?.name === 'product.genome_snapshot' || entry?.name === 'adaptive_experiment.proposed' || entry?.name === 'mission_propose_adaptive_experiment') continue;
      // Model/planning/chat receipts are not product reality. Keep only evidence and registered runtime/build observations.
      if (entry?.kind !== 'evidence' && !(entry?.kind === 'tool' && PRODUCT_RECEIPT_TOOL_NAME.test(entry?.name ?? ''))) continue;
      if (entry?.missionId != null && entry.missionId !== missionId) {
        fail('PRODUCT_GENOME_JOURNAL_MISSION_MISMATCH');
      }
      if (entry?.runId !== journal.runId || !Number.isSafeInteger(entry.seq) ||
          !HASH.test(entry.hash ?? '') || typeof entry.kind !== 'string' ||
          typeof entry.name !== 'string' || typeof entry.status !== 'string') {
        fail('PRODUCT_GENOME_JOURNAL_RECEIPT_INVALID');
      }
      const evidence = entry.kind === 'evidence' ? entry.input?.evidence : null;
      const evidenceReferences = Array.isArray(evidence?.references)
        ? evidence.references.filter(reference => isRecord(reference) &&
          typeof reference.kind === 'string' && typeof reference.id === 'string' &&
          (reference.digest == null || HASH.test(reference.digest))).slice(0, 40).map(reference => ({
            kind: reference.kind, id: reference.id, digest: reference.digest ?? null
          }))
        : [];
      receipts.push({
        runId: entry.runId, seq: entry.seq, kind: entry.kind,
        name: entry.name, status: entry.status, hash: entry.hash,
        ...(evidence && isRecord(evidence.subject) ? {
          evidenceKind: evidence.kind ?? null,
          subjectType: evidence.subject.type ?? null,
          subjectId: evidence.subject.id ?? null,
          artifactDigest: evidence.digests?.artifact ?? null,
          sourceDigest: evidence.digests?.source ?? null,
          evaluatorDigest: evidence.digests?.evaluator ?? null,
          environmentDigest: evidence.digests?.environment ?? null,
          references: evidenceReferences
        } : {})
      });
      if (receipts.length > 4000) fail('PRODUCT_GENOME_RECEIPT_LIMIT');
    }
  }
  receipts.sort((a, b) => a.runId.localeCompare(b.runId) || a.seq - b.seq);
  const evidenceReceipts = receipts.filter(item => item.kind === 'evidence');
  const passedEvidenceReceipts = evidenceReceipts.filter(item => item.status === 'passed');
  const unknownReceipts = receipts.filter(item => ['unknown', 'not_run', 'timed_out', 'cancelled'].includes(item.status));
  const runtimeObservations = receipts.filter(item =>
    (RUNTIME_OBSERVATION_TOOL_NAME.test(item.name) && ['ok', 'completed'].includes(item.status)) ||
    (item.kind === 'evidence' && item.evidenceKind === 'observation' &&
      ['runtime_capture', 'browser_reality'].includes(item.subjectType)));
  const evidenceObservations = receipts.filter(item =>
    item.kind === 'evidence' && item.evidenceKind === 'observation' &&
    ['runtime_capture', 'browser_reality'].includes(item.subjectType)).map(item => ({
      runId: item.runId, seq: item.seq, status: item.status,
      subjectType: item.subjectType, subjectId: item.subjectId,
      artifactDigest: item.artifactDigest, sourceDigest: item.sourceDigest,
      evaluatorDigest: item.evaluatorDigest, environmentDigest: item.environmentDigest,
      references: item.references ?? [], journalReceiptHash: item.hash
    }));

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
      passedEvidenceReceiptCount: passedEvidenceReceipts.length,
      evidenceOutcomeVerification: 'not_asserted',
      runtimeObservationCount: runtimeObservations.length,
      evidenceObservationCount: evidenceObservations.length,
      evidenceObservations: evidenceObservations.slice(-200),
      evidenceObservationsTruncated: evidenceObservations.length > 200,
      unknownReceiptCount: unknownReceipts.length,
      chainIntegrity: journals.length ? 'verified' : 'not_available',
      outcomeVerification: 'not_asserted',
      receipts: receipts.slice(-600),
      receiptsTruncated: receipts.length > 600
    },
    profileIntegrity: {
      project: project ? 'digest_consistent_provenance_not_attested' : 'not_supplied',
      experience: experience ? 'digest_consistent_provenance_not_attested' : 'not_supplied',
      requirementContract: 'digest_consistent_owner_provenance_not_attested'
    },
    epistemicBoundary: {
      sourceDiscovery: project?.status ?? 'not_inspected',
      sourceExperienceAnalysis: experience?.status ?? 'not_inspected',
      visualQuality: 'not_assessed',
      runtimeBehavior: runtimeObservations.length ? 'observed_not_independently_concluded' : 'not_observed',
      requirementConformance: 'not_asserted',
      unknownAndNotRunCountAsPass: false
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


/** Persist only the immutable snapshot reference in the existing RunJournal, not a second copy of product state. */
export async function appendProductGenomeSnapshot(journal, snapshot, expected = {}) {
  assertProductGenomeSnapshot(snapshot, expected);
  if (!journal || typeof journal.append !== 'function' ||
      journal.runId !== expected.runId ||
      (journal.missionId && journal.missionId !== expected.missionId)) {
    fail('PRODUCT_GENOME_JOURNAL_FENCE_MISMATCH');
  }
  return journal.append({
    kind: 'cognition',
    name: 'product.genome_snapshot',
    status: 'recorded',
    input: {
      missionId: snapshot.missionId,
      runId: expected.runId,
      planDigest: snapshot.planDigest,
      genomeDigest: snapshot.genomeDigest,
      requirementDigest: snapshot.requirementModel.digest,
      projectProfileDigest: snapshot.projectModel.profileDigest,
      experienceProfileDigest: snapshot.experienceModel.profileDigest,
      journalCount: snapshot.realityModel.journalCount,
      receiptCount: snapshot.realityModel.receiptCount,
      evidenceReceiptCount: snapshot.realityModel.evidenceReceiptCount,
      runtimeObservationCount: snapshot.realityModel.runtimeObservationCount,
      unknownReceiptCount: snapshot.realityModel.unknownReceiptCount
    }
  });
}
