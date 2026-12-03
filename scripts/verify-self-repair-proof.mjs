import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBubblewrapRepairExecutor } from '../src/repair/bubblewrap-executor.mjs';
import { ROUTE_SEGMENT_EVALUATOR_ID } from '../src/repair/route-segment-evaluator.mjs';
import { canonicalJson, sha256, verifyChangeCapsule } from '../src/repair/change-capsule.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = 'src/repair/fixtures/route-segment.mjs';
const TEST_FILE = 'scripts/repair-proof-tests/route-segment.test.mjs';
const EVALUATOR_PATH = resolve(ROOT, 'src/repair/route-segment-evaluator.mjs');
const INPUT = resolve(process.argv[2] ?? 'artifacts/self-repair-candidate.json');
const OUTPUT = resolve(ROOT, 'artifacts/self-repair-verification.json');

function expectedBaselineComparison(diagnostic) {
  if (!diagnostic || diagnostic.status === 'not_run') {
    return { status: 'not_run', evidence: 'not_run' };
  }
  const completed = diagnostic.status === 'completed' && Number.isInteger(diagnostic.exitCode);
  if (!completed || diagnostic.evaluatorTrusted !== true) {
    return { status: 'inconclusive', evidence: diagnostic.status ?? 'unknown' };
  }
  if (diagnostic.exitCode === 0 && diagnostic.testsPassed === true) {
    return { status: 'baseline_passes_candidate_failed', evidence: 'baseline_passed_same_pinned_evaluator' };
  }
  if (diagnostic.exitCode !== 0 || diagnostic.testsPassed === false) {
    return { status: 'baseline_also_fails', evidence: 'baseline_failed_same_pinned_evaluator' };
  }
  return { status: 'inconclusive', evidence: 'baseline_result_inconsistent' };
}

function verifyAttemptBaselineDiagnostic(attempt) {
  const capsule = attempt.capsule;
  if (!capsule || attempt.status === 'candidate_selected_pending_review') return;
  const diagnostic = capsule.environment?.baselineDiagnostic ?? { status: 'not_run' };
  if (diagnostic.status !== 'not_run') {
    if (diagnostic.baselineDigest !== capsule.baseline.sourceSha256 ||
        diagnostic.evaluatorTrusted !== (diagnostic.evaluatorSha256 === capsule.evaluator.sha256) ||
        (diagnostic.artifactDigest != null && !/^[a-f0-9]{64}$/.test(diagnostic.artifactDigest)) ||
        (diagnostic.logsDigest != null && !/^[a-f0-9]{64}$/.test(diagnostic.logsDigest))) {
      throw new Error('INDEPENDENT_BASELINE_DIAGNOSTIC_BINDING_INVALID');
    }
  }
  const expected = expectedBaselineComparison(diagnostic);
  if (canonicalJson(attempt.failureIntelligence?.baselineComparison ?? null) !== canonicalJson(expected)) {
    throw new Error('INDEPENDENT_BASELINE_DIFFERENTIAL_INVALID');
  }
}

function summarizeCapsuleCandidate(candidate) {
  const sandbox = candidate.evaluation?.sandbox ?? null;
  const stderr = typeof sandbox?.candidateStderr === 'string' ? sandbox.candidateStderr.slice(-1600) : '';
  const stdout = typeof sandbox?.candidateStdout === 'string' ? sandbox.candidateStdout.slice(-800) : '';
  return {
    id: candidate.id,
    files: (candidate.files ?? []).map(file => ({ path: file.path, sha256: file.sha256 })),
    patchSha256: Array.isArray(candidate.patch) && candidate.patch.length
      ? sha256(canonicalJson(candidate.patch)) : null,
    eligible: candidate.eligible === true,
    reason: candidate.reason ?? null,
    deniedWrites: (candidate.writeAuthorization?.denied ?? []).map(item => ({
      path: item?.path ?? null,
      reason: item?.reason ?? null
    })),
    evaluation: candidate.evaluation ? {
      status: candidate.evaluation.status ?? null,
      exitCode: candidate.evaluation.exitCode ?? null,
      testsPassed: candidate.evaluation.testsPassed === true,
      evaluatorTrusted: candidate.evaluation.evaluatorTrusted == null ? null : candidate.evaluation.evaluatorTrusted === true,
      errorCode: candidate.evaluation.errorCode ?? null,
      sandbox: sandbox ? {
        boundaryProbe: sandbox.boundaryProbe ?? null,
        holdoutPassed: sandbox.holdoutPassed ?? null,
        holdoutTotal: sandbox.holdoutTotal ?? null,
        holdoutFailures: sandbox.holdoutFailures ?? [],
        stability: sandbox.stability ?? null,
        candidateExitCode: sandbox.candidateExitCode ?? null,
        candidateTimedOut: sandbox.candidateTimedOut === true,
        candidateStderr: stderr,
        candidateStdout: stdout,
        projectTestSuite: sandbox.testSuite ? {
          passed: sandbox.testSuite.passed === true,
          exitCode: Number.isInteger(sandbox.testSuite.exitCode) ? sandbox.testSuite.exitCode : null,
          errorCode: sandbox.testSuite.errorCode ?? null,
          files: sandbox.testSuite.files ?? [],
          stdout: typeof sandbox.testSuite.stdout === 'string' ? sandbox.testSuite.stdout.slice(-3000) : '',
          stderr: typeof sandbox.testSuite.stderr === 'string' ? sandbox.testSuite.stderr.slice(-3000) : ''
        } : null
      } : null
    } : null
  };
}

async function main() {
  const proof = JSON.parse(await readFile(INPUT, 'utf8'));
  const { proofSha256, ...body } = proof;
  if (proof.schema !== 'nyaninja/self-repair-proof-candidate/v2' ||
      proofSha256 !== sha256(canonicalJson(body))) throw new Error('INDEPENDENT_PROOF_DIGEST_INVALID');
  if (!verifyChangeCapsule(proof.capsule)) throw new Error('INDEPENDENT_CAPSULE_INVALID');
  if (!proof.repairLoop || !Number.isInteger(proof.repairLoop.maxAttempts) ||
      proof.repairLoop.maxAttempts < 1 || proof.repairLoop.maxAttempts > 3 ||
      !Array.isArray(proof.repairLoop.attempts) ||
      proof.repairLoop.attempts.length < 1 ||
      proof.repairLoop.attempts.length > proof.repairLoop.maxAttempts ||
      proof.repairLoop.attempts.length > 3) {
    throw new Error('INDEPENDENT_REPAIR_LOOP_HISTORY_INVALID');
  }
  for (let index = 0; index < proof.repairLoop.attempts.length; index++) {
    const attempt = proof.repairLoop.attempts[index];
    if (attempt.attempt !== index + 1 ||
        (index < proof.repairLoop.attempts.length - 1 && attempt.status === 'candidate_selected_pending_review')) {
      throw new Error('INDEPENDENT_REPAIR_ATTEMPT_ORDER_INVALID');
    }
    if (attempt.capsule) {
      verifyAttemptBaselineDiagnostic(attempt);
      if (!verifyChangeCapsule(attempt.capsule) ||
          attempt.capsule.capsuleSha256 !== attempt.capsuleSha256 ||
          attempt.capsule.decision.status !== attempt.status ||
          canonicalJson((attempt.capsule.candidates ?? []).map(summarizeCapsuleCandidate)) !==
            canonicalJson(attempt.candidates ?? [])) {
        throw new Error('INDEPENDENT_REPAIR_ATTEMPT_CAPSULE_INVALID');
      }
    } else if (attempt.capsuleSha256 !== null || (attempt.candidates ?? []).length > 0) {
      throw new Error('INDEPENDENT_REPAIR_ATTEMPT_CAPSULE_MISSING');
    }
  }
  const lastAttempt = proof.repairLoop.attempts.at(-1);
  if (lastAttempt.status !== 'candidate_selected_pending_review' ||
      lastAttempt.selectedCandidateId !== proof.candidate.id ||
      !lastAttempt.capsule ||
      lastAttempt.capsuleSha256 !== lastAttempt.capsule.capsuleSha256) {
    throw new Error('INDEPENDENT_REPAIR_LOOP_FINAL_ATTEMPT_MISMATCH');
  }
  const { capsuleSha256: finalCapsuleSha256, ...finalCapsuleBody } = proof.capsule;
  const baseEnvironment = { ...finalCapsuleBody.environment };
  delete baseEnvironment.repairLoop;
  const originalFinalCapsuleBody = { ...finalCapsuleBody, environment: baseEnvironment };
  const originalFinalCapsule = {
    ...originalFinalCapsuleBody,
    capsuleSha256: sha256(canonicalJson(originalFinalCapsuleBody))
  };
  if (canonicalJson(originalFinalCapsule) !== canonicalJson(lastAttempt.capsule)) {
    throw new Error('INDEPENDENT_REPAIR_LOOP_FINAL_CAPSULE_BINDING_MISMATCH');
  }
  const expectedLoopEvidence = {
    maxAttempts: proof.repairLoop.maxAttempts,
    attempts: proof.repairLoop.attempts.map(attempt => ({
      attempt: attempt.attempt,
      status: attempt.status,
      selectedCandidateId: attempt.selectedCandidateId,
      capsuleSha256: attempt.capsuleSha256,
      errorCode: attempt.errorCode ?? null,
      failureSignature: attempt.failureSignature ?? null,
      progress: attempt.progress ?? 'unknown',
      failureIntelligence: attempt.failureIntelligence ?? null,
      candidateOutcomes: (attempt.candidates ?? []).map(candidate => ({
        patchSha256: candidate.patchSha256 ?? null,
        id: candidate.id,
        reason: candidate.reason,
        evaluationStatus: candidate.evaluation?.status ?? null,
        errorCode: candidate.evaluation?.errorCode ?? null,
        holdoutPassed: candidate.evaluation?.sandbox?.holdoutPassed ?? null,
        holdoutTotal: candidate.evaluation?.sandbox?.holdoutTotal ?? null,
        holdoutFailureCount: candidate.evaluation?.sandbox?.holdoutFailures?.length ?? 0,
        holdoutFailuresSha256: sha256(JSON.stringify(candidate.evaluation?.sandbox?.holdoutFailures ?? [])),
        projectTestSuitePassed: candidate.evaluation?.sandbox?.projectTestSuite?.passed ?? null,
        projectTestSuiteExitCode: candidate.evaluation?.sandbox?.projectTestSuite?.exitCode ?? null,
        projectTestSuiteErrorCode: candidate.evaluation?.sandbox?.projectTestSuite?.errorCode ?? null,
        projectTestSuiteStderrSha256: sha256(candidate.evaluation?.sandbox?.projectTestSuite?.stderr ?? '')
      }))
    }))
  };
  if (canonicalJson(expectedLoopEvidence) !== canonicalJson(proof.capsule.environment.repairLoop)) {
    throw new Error('INDEPENDENT_REPAIR_LOOP_CAPSULE_BINDING_MISMATCH');
  }

  const checkoutSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  if (proof.sourceCommitSha !== checkoutSha) throw new Error('INDEPENDENT_SOURCE_COMMIT_MISMATCH');
  if (proof.baseline?.path !== TARGET || proof.candidate?.path !== TARGET) throw new Error('INDEPENDENT_TARGET_PATH_INVALID');
  const baselineSource = await readFile(resolve(ROOT, TARGET), 'utf8');
  if (sha256(baselineSource) !== proof.baseline.sha256) throw new Error('INDEPENDENT_BASELINE_DIGEST_MISMATCH');
  const baselineTestSource = await readFile(resolve(ROOT, TEST_FILE), 'utf8');
  const baselineTestSha256 = sha256(baselineTestSource);
  const evaluatorSha256 = sha256(await readFile(EVALUATOR_PATH));
  if (proof.evaluator?.id !== ROUTE_SEGMENT_EVALUATOR_ID ||
      proof.evaluator.sha256 !== evaluatorSha256 ||
      proof.capsule.evaluator.sha256 !== evaluatorSha256) {
    throw new Error('INDEPENDENT_EVALUATOR_DIGEST_MISMATCH');
  }
  if (typeof proof.candidate.content !== 'string' ||
      sha256(proof.candidate.content) !== proof.candidate.sha256) {
    throw new Error('INDEPENDENT_CANDIDATE_DIGEST_MISMATCH');
  }

  const selected = proof.capsule.candidates.filter(candidate => candidate.id === proof.candidate.id);
  if (selected.length !== 1 || selected[0].eligible !== true ||
      proof.capsule.candidates.filter(candidate => candidate.eligible === true).length !== 1 ||
      proof.capsule.decision.status !== 'candidate_selected_pending_review' ||
      proof.capsule.decision.candidateId !== proof.candidate.id ||
      canonicalJson(selected[0].patch) !== canonicalJson(proof.candidate.patch) ||
      canonicalJson(selected[0].files) !== canonicalJson(proof.candidate.files) ||
      proof.capsule.environment.execution !== 'bubblewrap-linux-userns-v1' ||
      proof.capsule.environment.hostFallback !== false) {
    throw new Error('INDEPENDENT_CANDIDATE_SELECTION_INVALID');
  }
  const baselineManifest = proof.capsule.baseline.files.find(file => file.path === TARGET);
  const baselineTestManifest = proof.capsule.baseline.files.find(file => file.path === TEST_FILE);
  if (baselineManifest?.sha256 !== proof.baseline.sha256 ||
      baselineTestManifest?.sha256 !== baselineTestSha256) throw new Error('INDEPENDENT_CAPSULE_BASELINE_MISMATCH');
  const expectedCandidateFiles = [
    { path: TARGET, sha256: proof.candidate.sha256 },
    { path: TEST_FILE, sha256: baselineTestSha256 }
  ];
  if (!Array.isArray(proof.candidate.files) ||
      canonicalJson(proof.candidate.files) !== canonicalJson(expectedCandidateFiles)) {
    throw new Error('INDEPENDENT_CANDIDATE_WORKSPACE_MANIFEST_INVALID');
  }
  let reconstructed = baselineSource;
  if (!Array.isArray(proof.candidate.patch) || proof.candidate.patch.length !== 1) {
    throw new Error('INDEPENDENT_PATCH_SHAPE_INVALID');
  }
  for (const edit of proof.candidate.patch) {
    if (edit.path !== TARGET || edit.expectedSha256 !== proof.baseline.sha256 ||
        typeof edit.find !== 'string' || !edit.find ||
        typeof edit.replace !== 'string' ||
        reconstructed.indexOf(edit.find) < 0 ||
        reconstructed.indexOf(edit.find) !== reconstructed.lastIndexOf(edit.find)) {
      throw new Error('INDEPENDENT_PATCH_NOT_EXACT');
    }
    reconstructed = reconstructed.replace(edit.find, edit.replace);
  }
  if (reconstructed !== proof.candidate.content) throw new Error('INDEPENDENT_PATCH_CONTENT_MISMATCH');

  const tempRoot = await mkdtemp(join(ROOT, '.nyaninja-independent-verify-'));
  try {
    const candidatePath = resolve(tempRoot, TARGET);
    await mkdir(dirname(candidatePath), { recursive: true });
    await writeFile(candidatePath, proof.candidate.content, { encoding: 'utf8', flag: 'wx' });
    const testPath = resolve(tempRoot, TEST_FILE);
    await mkdir(dirname(testPath), { recursive: true });
    await writeFile(testPath, baselineTestSource, { encoding: 'utf8', flag: 'wx' });
    const executor = createBubblewrapRepairExecutor({
      evaluatorPath: EVALUATOR_PATH,
      timeoutMs: 60_000,
      maxOutputBytes: 256 * 1024
    });
    const evaluation = await executor.evaluate({
      workspacePath: tempRoot,
      candidateId: proof.candidate.id,
      evaluator: {
        id: ROUTE_SEGMENT_EVALUATOR_ID,
        sha256: evaluatorSha256,
        command: ['trusted-host-evaluator', ROUTE_SEGMENT_EVALUATOR_ID]
      },
      baseline: { files: [
        { path: TARGET, sha256: proof.baseline.sha256 },
        { path: TEST_FILE, sha256: baselineTestSha256 }
      ] },
      candidate: { files: proof.candidate.files }
    });
    if (evaluation.status !== 'completed' || evaluation.exitCode !== 0 ||
        evaluation.testsPassed !== true || evaluation.evaluatorSha256 !== evaluatorSha256 ||
        evaluation.sandbox?.testSuite?.passed !== true ||
        evaluation.sandbox?.testSuite?.exitCode !== 0 ||
        evaluation.sandbox?.boundaryProbe?.networkBlocked !== true ||
        evaluation.sandbox?.boundaryProbe?.workspaceReadOnly !== true ||
        evaluation.sandbox?.boundaryProbe?.hostHidden !== true) {
      throw new Error('INDEPENDENT_SANDBOX_VERIFICATION_FAILED');
    }

    const receiptBody = {
      schema: 'nyaninja/self-repair-independent-verification/v1',
      verificationId: randomUUID(),
      verifiedAt: new Date().toISOString(),
      sourceCommitSha: checkoutSha,
      proofSha256,
      capsuleSha256: proof.capsule.capsuleSha256,
      candidateId: proof.candidate.id,
      baselineSha256: proof.baseline.sha256,
      candidateSha256: proof.candidate.sha256,
      evaluatorSha256,
      projectTestSuite: {
        passed: evaluation.sandbox.testSuite.passed,
        exitCode: evaluation.sandbox.testSuite.exitCode,
        files: evaluation.sandbox.testSuite.files
      },
      status: 'passed',
      environment: executor.environment,
      sandbox: evaluation.sandbox,
      verifierJobId: process.env.GITHUB_JOB ?? 'local-independent-verifier',
      workflowRunId: process.env.GITHUB_RUN_ID ?? null
    };
    const receipt = { ...receiptBody, receiptSha256: sha256(canonicalJson(receiptBody)) };
    await mkdir(dirname(OUTPUT), { recursive: true });
    await writeFile(OUTPUT, JSON.stringify(receipt, null, 2) + '\n', 'utf8');
    process.stdout.write(JSON.stringify({
      status: receipt.status,
      candidateId: receipt.candidateId,
      candidateSha256: receipt.candidateSha256,
      evaluatorSha256,
      holdout: evaluation.sandbox.holdoutPassed + '/' + evaluation.sandbox.holdoutTotal,
      projectTestSuite: evaluation.sandbox.testSuite,
      networkBlocked: evaluation.sandbox.boundaryProbe.networkBlocked,
      workspaceReadOnly: evaluation.sandbox.boundaryProbe.workspaceReadOnly,
      hostFilesystemHidden: evaluation.sandbox.boundaryProbe.hostHidden,
      receiptSha256: receipt.receiptSha256
    }) + '\n');
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

main().catch(error => {
  process.stderr.write('INDEPENDENT_REPAIR_VERIFICATION_FAILED: ' + String(error?.message ?? error) + '\n');
  process.exitCode = 1;
});
