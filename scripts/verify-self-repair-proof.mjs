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
const EVALUATOR_PATH = resolve(ROOT, 'src/repair/route-segment-evaluator.mjs');
const INPUT = resolve(process.argv[2] ?? 'artifacts/self-repair-candidate.json');
const OUTPUT = resolve(ROOT, 'artifacts/self-repair-verification.json');

async function main() {
  const proof = JSON.parse(await readFile(INPUT, 'utf8'));
  const { proofSha256, ...body } = proof;
  if (proof.schema !== 'nyaninja/self-repair-proof-candidate/v1' ||
      proofSha256 !== sha256(canonicalJson(body))) throw new Error('INDEPENDENT_PROOF_DIGEST_INVALID');
  if (!verifyChangeCapsule(proof.capsule)) throw new Error('INDEPENDENT_CAPSULE_INVALID');

  const checkoutSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  if (proof.sourceCommitSha !== checkoutSha) throw new Error('INDEPENDENT_SOURCE_COMMIT_MISMATCH');
  if (proof.baseline?.path !== TARGET || proof.candidate?.path !== TARGET) throw new Error('INDEPENDENT_TARGET_PATH_INVALID');
  const baselineSource = await readFile(resolve(ROOT, TARGET), 'utf8');
  if (sha256(baselineSource) !== proof.baseline.sha256) throw new Error('INDEPENDENT_BASELINE_DIGEST_MISMATCH');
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
      proof.capsule.environment.execution !== 'bubblewrap-linux-userns-v1' ||
      proof.capsule.environment.hostFallback !== false) {
    throw new Error('INDEPENDENT_CANDIDATE_SELECTION_INVALID');
  }
  const baselineManifest = proof.capsule.baseline.files.find(file => file.path === TARGET);
  if (baselineManifest?.sha256 !== proof.baseline.sha256) throw new Error('INDEPENDENT_CAPSULE_BASELINE_MISMATCH');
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
    const executor = createBubblewrapRepairExecutor({
      evaluatorPath: EVALUATOR_PATH,
      timeoutMs: 15_000,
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
      baseline: { files: [{ path: TARGET, sha256: proof.baseline.sha256 }] },
      candidate: { files: [{ path: TARGET, sha256: proof.candidate.sha256 }] }
    });
    if (evaluation.status !== 'completed' || evaluation.exitCode !== 0 ||
        evaluation.testsPassed !== true || evaluation.evaluatorSha256 !== evaluatorSha256 ||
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
