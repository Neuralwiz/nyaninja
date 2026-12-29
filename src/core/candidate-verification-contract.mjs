/**
 * Immutable candidate verification contract between the execution computer
 * (constructor) and the repair sandbox (independent evaluator).
 * The constructor cannot modify acceptance tests.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const CANDIDATE_VERIFICATION_SCHEMA = 'nyaninja/laboratory-candidate-verification/v1';
const SHA256 = /^[a-f0-9]{64}$/;
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };

export const LABORATORY_REPORT_MARKER = 'NYANINJA_LABORATORY_REPORT ';
export const LABORATORY_REPORT_MAX_CHARS = 16_000;

/** Read the single bounded report line a trusted harness writes to its TAP output. */
export function extractLaboratoryReport(stdout) {
  const lines = String(stdout ?? '').split(/\r?\n/).filter(line => line.startsWith('# ' + LABORATORY_REPORT_MARKER));
  if (lines.length !== 1) return null;
  const body = lines[0].slice(2 + LABORATORY_REPORT_MARKER.length);
  if (body.length > LABORATORY_REPORT_MAX_CHARS) return null;
  try { return JSON.parse(body); } catch { return null; }
}

export function hashLaboratoryFiles(files) {
  if (!Array.isArray(files) || files.length < 1) fail('LABORATORY_FILES_INVALID');
  const normalized = files.map(file => {
    if (!isRecord(file) || typeof file.path !== 'string' || !file.path || typeof file.content !== 'string') {
      fail('LABORATORY_FILE_INVALID');
    }
    const sha256 = createHash('sha256').update(file.content).digest('hex');
    if (file.sha256 && file.sha256 !== sha256) fail('LABORATORY_FILE_HASH_MISMATCH');
    return { path: file.path, sha256, content: file.content };
  }).sort((left, right) => left.path.localeCompare(right.path));
  return {
    files: normalized,
    digest: digest(normalized.map(({ path, sha256 }) => ({ path, sha256 })))
  };
}

export function createCandidateVerificationContract({
  candidateId,
  candidateFiles,
  baselineFiles,
  acceptanceTests,
  environmentDigest,
  artifactDigest,
  constructorId = 'NyaNinjaExecutionAgent',
  evaluatorId = 'NyaNinjaRepairSandbox',
  offlineDependencies = true,
  missionId = null
} = {}) {
  if (typeof candidateId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(candidateId)) {
    fail('LABORATORY_CANDIDATE_ID_INVALID');
  }
  if (constructorId !== 'NyaNinjaExecutionAgent' || evaluatorId !== 'NyaNinjaRepairSandbox') {
    fail('LABORATORY_VERIFICATION_PARTIES_INVALID');
  }
  if (!SHA256.test(environmentDigest ?? '') || !SHA256.test(artifactDigest ?? '')) {
    fail('LABORATORY_VERIFICATION_DIGEST_INVALID');
  }
  if (offlineDependencies !== true) fail('LABORATORY_OFFLINE_DEPENDENCIES_REQUIRED');
  if (missionId != null && (typeof missionId !== 'string' || !missionId.trim() || missionId.length > 128)) {
    fail('LABORATORY_MISSION_ID_INVALID');
  }
  const candidate = hashLaboratoryFiles(candidateFiles);
  const baseline = hashLaboratoryFiles(baselineFiles);
  const tests = hashLaboratoryFiles(acceptanceTests);
  const candidatePaths = new Set(candidate.files.map(file => file.path));
  for (const testFile of tests.files) {
    if (candidatePaths.has(testFile.path)) fail('LABORATORY_CONSTRUCTOR_MODIFIED_ACCEPTANCE_TESTS');
  }
  const body = {
    schema: CANDIDATE_VERIFICATION_SCHEMA,
    candidateId,
    candidateDigest: candidate.digest,
    baselineDigest: baseline.digest,
    acceptanceTestDigest: tests.digest,
    environmentDigest,
    artifactDigest,
    constructorId,
    evaluatorId,
    missionId: missionId ? missionId.trim() : null,
    offlineDependencies: true,
    constructorMayModifyAcceptanceTests: false
  };
  return Object.freeze({
    ...body,
    digest: digest(body),
    candidateFiles: candidate.files,
    baselineFiles: baseline.files,
    acceptanceTests: tests.files
  });
}

export function verifyCandidateVerificationContract(contract) {
  if (!isRecord(contract) || contract.schema !== CANDIDATE_VERIFICATION_SCHEMA) return false;
  try {
    const rebuilt = createCandidateVerificationContract(contract);
    return rebuilt.digest === contract.digest &&
      rebuilt.candidateDigest === contract.candidateDigest &&
      rebuilt.acceptanceTestDigest === contract.acceptanceTestDigest &&
      contract.constructorMayModifyAcceptanceTests === false;
  } catch {
    return false;
  }
}

export function bindCandidateVerificationEvidence(contract, evidence) {
  if (!verifyCandidateVerificationContract(contract)) {
    return Object.freeze({ status: 'rejected', reason: 'LABORATORY_CONTRACT_INVALID' });
  }
  if (!isRecord(evidence)) {
    return Object.freeze({ status: 'rejected', reason: 'LABORATORY_EVIDENCE_INCOMPLETE' });
  }
  if (evidence.evaluatorId !== 'NyaNinjaRepairSandbox') {
    return Object.freeze({ status: 'rejected', reason: 'LABORATORY_EVALUATOR_MISMATCH' });
  }
  if ((contract.missionId ?? null) !== (evidence.missionId ?? null)) {
    return Object.freeze({ status: 'rejected', reason: 'LABORATORY_MISSION_MISMATCH' });
  }
  if (evidence.contractDigest !== contract.digest ||
      evidence.candidateDigest !== contract.candidateDigest ||
      evidence.acceptanceTestDigest !== contract.acceptanceTestDigest ||
      evidence.environmentDigest !== contract.environmentDigest ||
      evidence.artifactDigest !== contract.artifactDigest) {
    return Object.freeze({ status: 'rejected', reason: 'LABORATORY_EVIDENCE_MISMATCH' });
  }
  if (evidence.stale === true) {
    return Object.freeze({ status: 'rejected', reason: 'LABORATORY_EVIDENCE_STALE' });
  }
  if (evidence.status !== 'passed' || evidence.testPassed !== true ||
      !SHA256.test(evidence.logsDigest ?? '')) {
    return Object.freeze({ status: 'rejected', reason: 'LABORATORY_EVIDENCE_INCOMPLETE' });
  }
  const body = {
    schema: 'nyaninja/laboratory-verification-evidence/v1',
    contractDigest: contract.digest,
    candidateDigest: contract.candidateDigest,
    acceptanceTestDigest: contract.acceptanceTestDigest,
    environmentDigest: contract.environmentDigest,
    artifactDigest: contract.artifactDigest,
    evaluatorId: 'NyaNinjaRepairSandbox',
    missionId: contract.missionId ?? null,
    status: 'passed',
    testPassed: true,
    logsDigest: evidence.logsDigest
  };
  return Object.freeze({ status: 'accepted', reason: null, evidence: Object.freeze({ ...body, digest: digest(body) }) });
}
