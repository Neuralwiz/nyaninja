import { canonicalJson, sha256 } from './change-capsule.mjs';

export const REPAIR_SELECTOR_ID = 'evidence-risk-selector-v1';

function candidatePatchDigest(candidate) {
  if (!Array.isArray(candidate?.patch) || candidate.patch.length === 0) return null;
  return sha256(canonicalJson(candidate.patch));
}

function proofState(candidate, requirements = {}, expectedEvaluatorSha256 = null) {
  if (candidate?.reason === 'DUPLICATE_PATCH') return 'DUPLICATE_PATCH';
  const evaluation = candidate?.evaluation;
  if (evaluation?.status !== 'completed') return 'EVALUATION_NOT_COMPLETED';
  if (evaluation.exitCode !== 0 || evaluation.testsPassed !== true) return 'EVALUATION_FAILED';
  if (evaluation.evaluatorTrusted !== true ||
      !/^[a-f0-9]{64}$/.test(evaluation.evaluatorSha256 ?? '') ||
      (expectedEvaluatorSha256 !== null && evaluation.evaluatorSha256 !== expectedEvaluatorSha256)) {
    return 'EVALUATOR_NOT_TRUSTED';
  }

  const sandbox = evaluation.sandbox;
  if (requirements.boundaryProbe && sandbox?.boundaryProbe == null) return 'SANDBOX_BOUNDARY_EVIDENCE_MISSING';
  if (requirements.testSuite && sandbox?.testSuite == null) return 'PROJECT_TEST_SUITE_EVIDENCE_MISSING';
  if (requirements.holdout && !Number.isInteger(sandbox?.holdoutPassed) && !Number.isInteger(sandbox?.holdoutTotal)) {
    return 'HOLDOUT_EVIDENCE_MISSING';
  }
  if (sandbox && typeof sandbox === 'object') {
    const probe = sandbox.boundaryProbe;
    if (probe != null && (
      probe.hostHidden !== true ||
      probe.workspaceReadOnly !== true ||
      probe.networkBlocked !== true
    )) return 'SANDBOX_BOUNDARY_NOT_PROVEN';

    if (sandbox.candidateTimedOut === true) return 'CANDIDATE_TIMED_OUT';

    const holdoutHasPassed = Object.hasOwn(sandbox, 'holdoutPassed');
    const holdoutHasTotal = Object.hasOwn(sandbox, 'holdoutTotal');
    if (holdoutHasPassed !== holdoutHasTotal) return 'HOLDOUT_EVIDENCE_INCOMPLETE';
    if (holdoutHasPassed && (
      !Number.isInteger(sandbox.holdoutPassed) ||
      !Number.isInteger(sandbox.holdoutTotal) ||
      sandbox.holdoutTotal < 1 ||
      sandbox.holdoutPassed !== sandbox.holdoutTotal
    )) return 'HOLDOUT_NOT_FULLY_PASSED';

    if (sandbox.testSuite != null && (
      sandbox.testSuite.passed !== true ||
      sandbox.testSuite.exitCode !== 0 ||
      sandbox.testSuite.errorCode != null
    )) return 'PROJECT_TEST_SUITE_NOT_PROVEN';
  }

  if (!candidate.eligible) return 'CANDIDATE_NOT_ELIGIBLE';
  if (!candidatePatchDigest(candidate)) return 'PATCH_EVIDENCE_MISSING';
  return null;
}

function rankingFacts(candidate) {
  const paths = [...new Set(candidate.patch.map(edit => edit.path))].sort();
  const editCount = candidate.patch.length;
  const changedBytes = candidate.patch.reduce((sum, edit) =>
    sum + Buffer.byteLength(edit.find ?? '', 'utf8') +
      Buffer.byteLength(edit.replace ?? '', 'utf8'), 0);
  const sandbox = candidate.evaluation?.sandbox ?? {};
  const holdoutPassed = Number.isInteger(sandbox.holdoutPassed) ? sandbox.holdoutPassed : 0;
  const holdoutTotal = Number.isInteger(sandbox.holdoutTotal) ? sandbox.holdoutTotal : 0;
  return {
    patchSha256: candidatePatchDigest(candidate),
    holdoutPassed,
    holdoutTotal,
    touchedPathCount: paths.length,
    editCount,
    changedBytes
  };
}

/**
 * Selects only candidates whose executor-produced evidence is internally
 * consistent. Candidate IDs and model-authored scores never participate in
 * ranking. Missing optional metrics remain unknown rather than being guessed.
 */
export function selectRepairCandidate(candidates = [], { expectedEvaluatorSha256 = null } = {}) {
  if (!Array.isArray(candidates)) throw new Error('REPAIR_SELECTOR_CANDIDATES_INVALID');
  if (expectedEvaluatorSha256 !== null && !/^[a-f0-9]{64}$/.test(expectedEvaluatorSha256)) {
    throw new Error('REPAIR_SELECTOR_EXPECTED_EVALUATOR_DIGEST_INVALID');
  }

  const requirements = {
    holdout: candidates.some(candidate => Number.isInteger(candidate?.evaluation?.sandbox?.holdoutPassed) ||
      Number.isInteger(candidate?.evaluation?.sandbox?.holdoutTotal)),
    boundaryProbe: candidates.some(candidate => candidate?.evaluation?.sandbox?.boundaryProbe != null),
    testSuite: candidates.some(candidate => candidate?.evaluation?.sandbox?.testSuite != null)
  };
  const evaluated = candidates.map(candidate => {
    const rejection = proofState(candidate, requirements, expectedEvaluatorSha256);
    return {
      candidate,
      rejection,
      facts: rejection ? null : rankingFacts(candidate)
    };
  });

  const compareFacts = (left, right) => {
    const a = left.facts;
    const b = right.facts;
    // More independently verified holdout cases is stronger evidence.
    if (a.holdoutTotal > 0 && b.holdoutTotal > 0 && a.holdoutPassed !== b.holdoutPassed) {
      return b.holdoutPassed - a.holdoutPassed;
    }
    // Prefer a smaller measured change surface; these are proxies, not claims
    // about semantic risk or runtime blast radius.
    if (a.touchedPathCount !== b.touchedPathCount) return a.touchedPathCount - b.touchedPathCount;
    if (a.editCount !== b.editCount) return a.editCount - b.editCount;
    if (a.changedBytes !== b.changedBytes) return a.changedBytes - b.changedBytes;
    if (a.patchSha256 < b.patchSha256) return -1;
    if (a.patchSha256 > b.patchSha256) return 1;
    return 0;
  };

  const eligible = evaluated.filter(item => item.rejection === null).sort(compareFacts);
  const rejected = evaluated.filter(item => item.rejection !== null).sort((a, b) => {
    const leftDigest = candidatePatchDigest(a.candidate) ?? '';
    const rightDigest = candidatePatchDigest(b.candidate) ?? '';
    if (leftDigest < rightDigest) return -1;
    if (leftDigest > rightDigest) return 1;
    return String(a.rejection).localeCompare(String(b.rejection));
  });

  const selectedCandidate = eligible[0]?.candidate ?? null;
  const ranking = [...eligible, ...rejected].map((item, index) => ({
    rank: index + 1,
    candidateId: item.candidate?.id ?? null,
    patchSha256: item.facts?.patchSha256 ?? candidatePatchDigest(item.candidate),
    eligible: item.rejection === null,
    rejection: item.rejection,
    facts: item.facts
  }));

  return {
    selector: REPAIR_SELECTOR_ID,
    selectedCandidate,
    ranking,
    rejectedCount: evaluated.length - eligible.length
  };
}
