import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBubblewrapRepairExecutor } from '../src/repair/bubblewrap-executor.mjs';
import { ROUTE_SEGMENT_EVALUATOR_ID } from '../src/repair/route-segment-evaluator.mjs';
import { canonicalJson, sha256, verifyChangeCapsule } from '../src/repair/change-capsule.mjs';
import { analyzeRepairFailure } from '../src/repair/failure-intelligence.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = 'src/repair/fixtures/route-segment.mjs';
const TEST_FILE = 'scripts/repair-proof-tests/route-segment.test.mjs';
const EVALUATOR_PATH = resolve(ROOT, 'src/repair/route-segment-evaluator.mjs');
const INPUT = resolve(process.argv[2] ?? 'artifacts/self-repair-candidate.json');
const OUTPUT = resolve(process.env.NYANINJA_VERIFICATION_OUTPUT ?? resolve(ROOT, 'artifacts/self-repair-verification.json'));

function verifyExportedJournal(entries, runId) {
  if (!Array.isArray(entries) || entries.length > 2000) throw new Error('INDEPENDENT_JOURNAL_SHAPE_INVALID');
  let previousHash = 'GENESIS';
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (entry?.seq !== index + 1 || entry?.id !== 'r' + (index + 1) ||
        entry?.runId !== runId || entry?.previousHash !== previousHash) {
      throw new Error('INDEPENDENT_JOURNAL_SEQUENCE_INVALID');
    }
    const { hash, ...body } = entry;
    if (typeof hash !== 'string' || sha256(previousHash + ':' + canonicalJson(body)) !== hash) {
      throw new Error('INDEPENDENT_JOURNAL_HASH_INVALID');
    }
    previousHash = hash;
  }
  return previousHash;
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
  const expected = analyzeRepairFailure({
    status: attempt.status,
    candidates: (capsule.candidates ?? []).map(summarizeCapsuleCandidate),
    baselineDiagnostic: diagnostic
  });
  if (canonicalJson(attempt.failureIntelligence ?? null) !== canonicalJson(expected)) {
    throw new Error('INDEPENDENT_FAILURE_INTELLIGENCE_RECOMPUTE_MISMATCH');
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

async function evaluateSource(executor, { source, sourceSha256, candidateId, evaluatorSha256, baselineSha256, baselineTestSha256, baselineTestSource }) {
  const executor = createBubblewrapRepairExecutor({
    evaluatorPath: EVALUATOR_PATH,
    timeoutMs: 60_000,
    maxOutputBytes: 256 * 1024
  });
  const exploitEvaluation = await evaluateSource(executor, {
    source: baselineSource,
    sourceSha256: proof.baseline.sha256,
    candidateId: 'baseline-exploit-replay',
    evaluatorSha256,
    baselineSha256: proof.baseline.sha256,
    baselineTestSha256,
    baselineTestSource
  });
  if (!rejectedByPinnedEvaluator(exploitEvaluation, evaluatorSha256)) {
    throw new Error('INDEPENDENT_EXPLOIT_REPLAY_NOT_REPRODUCED');
  }

  const reverseEdit = proof.candidate.patch[0];
  if (typeof reverseEdit.replace !== 'string' || !reverseEdit.replace ||
      reconstructed.indexOf(reverseEdit.replace) < 0 ||
      reconstructed.indexOf(reverseEdit.replace) !== reconstructed.lastIndexOf(reverseEdit.replace)) {
    throw new Error('INDEPENDENT_REGRESSION_MUTANT_CANNOT_BE_CONSTRUCTED');
  }
  const mutantContent = proof.candidate.content.replace(reverseEdit.replace, reverseEdit.find);
  if (mutantContent === proof.candidate.content) throw new Error('INDEPENDENT_REGRESSION_MUTANT_UNCHANGED');
  const mutantSha256 = sha256(mutantContent);
  const mutantEvaluation = await evaluateSource(executor, {
    source: mutantContent,
    sourceSha256: mutantSha256,
    candidateId: 'reverse-patch-regression-mutant',
    evaluatorSha256,
    baselineSha256: proof.baseline.sha256,
    baselineTestSha256,
    baselineTestSource
  });
  if (!rejectedByPinnedEvaluator(mutantEvaluation, evaluatorSha256)) {
    throw new Error('INDEPENDENT_REGRESSION_MUTANT_NOT_REJECTED');
  }

  const candidateEvaluations = [];
  for (const candidateRun of [1, 2]) {
    const evaluation = await evaluateSource(executor, {
      source: proof.candidate.content,
      sourceSha256: proof.candidate.sha256,
      candidateId: proof.candidate.id + '-independent-run-' + candidateRun,
      evaluatorSha256,
      baselineSha256: proof.baseline.sha256,
      baselineTestSha256,
      baselineTestSource
    });
    if (!passedByPinnedEvaluator(evaluation, evaluatorSha256)) {
      throw new Error('INDEPENDENT_SANDBOX_VERIFICATION_FAILED');
    }
    candidateEvaluations.push(evaluation);
  }
  if (canonicalJson(candidateRunSummary(candidateEvaluations[0])) !==
      canonicalJson(candidateRunSummary(candidateEvaluations[1]))) {
    throw new Error('INDEPENDENT_REPLAY_UNSTABLE');
  }

  const firstEvaluation = candidateEvaluations[0];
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
      passed: firstEvaluation.sandbox.testSuite.passed,
      exitCode: firstEvaluation.sandbox.testSuite.exitCode,
      files: firstEvaluation.sandbox.testSuite.files
    },
    replay: {
      exploit: {
        reproduced: true,
        baselineSha256: proof.baseline.sha256,
        evaluation: candidateRunSummary(exploitEvaluation)
      },
      candidateRuns: candidateEvaluations.map(candidateRunSummary),
      regressionMutant: {
        rejected: true,
        sourceSha256: mutantSha256,
        evaluation: candidateRunSummary(mutantEvaluation)
      }
    },
    status: 'passed',
    environment: executor.environment,
    sandbox: firstEvaluation.sandbox,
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
    exploitReproduced: receipt.replay.exploit.reproduced,
    candidateRuns: receipt.replay.candidateRuns.length,
    regressionMutantRejected: receipt.replay.regressionMutant.rejected,
    holdout: firstEvaluation.sandbox.holdoutPassed + '/' + firstEvaluation.sandbox.holdoutTotal,
    projectTestSuite: firstEvaluation.sandbox.testSuite,
    networkBlocked: firstEvaluation.sandbox.boundaryProbe.networkBlocked,
    workspaceReadOnly: firstEvaluation.sandbox.boundaryProbe.workspaceReadOnly,
    hostFilesystemHidden: firstEvaluation.sandbox.boundaryProbe.hostHidden,
    receiptSha256: receipt.receiptSha256
  }) + '\n');
}

main().catch(error => {
  process.stderr.write('INDEPENDENT_REPAIR_VERIFICATION_FAILED: ' + String(error?.message ?? error) + '\n');
  process.exitCode = 1;
});
