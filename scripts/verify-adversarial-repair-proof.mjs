import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBubblewrapRepairExecutor } from '../src/repair/bubblewrap-executor.mjs';
import { createStableRepairExecutor } from '../src/repair/stability-gate.mjs';
import { canonicalJson, sha256, verifyChangeCapsule } from '../src/repair/change-capsule.mjs';
import { verifyExploitCapsule } from '../src/reality/exploit-capsule.mjs';
import { ATTACK_ACTIONS, EXPERIMENT_001_REPAIR_EVALUATOR_ID, REGRESSION_TEST_PATH, TARGET_SOURCE_PATH } from '../src/reality/experiment-001-repair-evaluator.mjs';
import { verifyExploitRepairLink } from '../src/reality/repair-from-exploit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const INPUT = resolve(process.argv[2] ?? 'artifacts/adversarial-repair-candidate.json');
const OUTPUT = resolve(ROOT, 'artifacts/adversarial-repair-verification.json');
const EVALUATOR_PATH = resolve(ROOT, 'src/reality/experiment-001-repair-evaluator.mjs');
const git = args => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

function reconstruct(source, patch, baselineSha) {
  if (!Array.isArray(patch) || patch.length < 1 || patch.length > 8) throw new Error('ADVERSARIAL_VERIFY_PATCH_SHAPE_INVALID');
  let output = source;
  for (const edit of patch) {
    if (edit.path !== TARGET_SOURCE_PATH || edit.expectedSha256 !== baselineSha ||
        typeof edit.find !== 'string' || !edit.find || typeof edit.replace !== 'string' ||
        output.indexOf(edit.find) < 0 || output.indexOf(edit.find) !== output.lastIndexOf(edit.find)) {
      throw new Error('ADVERSARIAL_VERIFY_PATCH_NOT_EXACT');
    }
    output = output.replace(edit.find, edit.replace);
  }
  return output;
}

async function main() {
  const proof = JSON.parse(await readFile(INPUT, 'utf8'));
  const { proofSha256, ...proofBody } = proof;
  if (proof.schema !== 'nyaninja/adversarial-repair-proof-candidate/v2' ||
      proofSha256 !== sha256(canonicalJson(proofBody))) throw new Error('ADVERSARIAL_PROOF_DIGEST_INVALID');
  if (!verifyExploitCapsule(proof.exploitCapsule) || !verifyChangeCapsule(proof.changeCapsule) ||
      !verifyExploitRepairLink(proof.link)) throw new Error('ADVERSARIAL_PROOF_CAPSULE_INVALID');
  const checkoutSha = git(['rev-parse', 'HEAD']);
  if (proof.sourceCommitSha !== checkoutSha ||
      proof.exploitCapsule.source?.commitSha !== checkoutSha ||
      proof.link.sourceCommitSha !== checkoutSha) throw new Error('ADVERSARIAL_SOURCE_COMMIT_MISMATCH');
  const baseline = await readFile(resolve(ROOT, TARGET_SOURCE_PATH), 'utf8');
  const baselineSha256 = sha256(baseline);
  if (proof.baseline?.path !== TARGET_SOURCE_PATH || proof.baseline.sha256 !== baselineSha256 ||
      proof.exploitCapsule.source.sourceSha256 !== baselineSha256) throw new Error('ADVERSARIAL_BASELINE_DIGEST_MISMATCH');
  if (proof.candidate?.path !== TARGET_SOURCE_PATH || sha256(proof.candidate.content ?? '') !== proof.candidate.sha256) {
    throw new Error('ADVERSARIAL_CANDIDATE_DIGEST_INVALID');
  }
  const reconstructed = reconstruct(baseline, proof.candidate.patch, baselineSha256);
  if (reconstructed !== proof.candidate.content) throw new Error('ADVERSARIAL_PATCH_CONTENT_MISMATCH');
  if (proof.exploitCapsule.attack.seed !== 17 || canonicalJson(proof.exploitCapsule.attack.actions) !== canonicalJson(ATTACK_ACTIONS) ||
      proof.changeCapsule.capsuleSha256 !== proof.link.changeCapsuleSha256 ||
      proof.exploitCapsule.capsuleSha256 !== proof.link.exploitCapsuleSha256 ||
      proof.link.verification.sameAttackPassed !== true ||
      proof.link.verification.stabilityPassed !== true || proof.link.verification.stabilityRuns !== 2 ||
      proof.link.verification.stabilitySha256 !== proof.sandbox?.stability?.semanticSha256 ||
      proof.evaluator?.id !== EXPERIMENT_001_REPAIR_EVALUATOR_ID ||
      proof.evaluator.sha256 !== sha256(await readFile(EVALUATOR_PATH))) {
    throw new Error('ADVERSARIAL_PROOF_BINDING_MISMATCH');
  }
  const selectedCapsuleCandidates = proof.changeCapsule.candidates?.filter(candidate => candidate.id === proof.candidate.id) ?? [];
  if (selectedCapsuleCandidates.length !== 1 || selectedCapsuleCandidates[0].eligible !== true ||
      canonicalJson(selectedCapsuleCandidates[0].patch) !== canonicalJson(proof.candidate.patch)) {
    throw new Error('ADVERSARIAL_CHANGE_CAPSULE_CANDIDATE_MISMATCH');
  }
  const lastAttempt = proof.repairLoop?.attempts?.at(-1);
  if (!lastAttempt || lastAttempt.status !== 'candidate_selected_pending_review' ||
      lastAttempt.selectedCandidateId !== proof.candidate.id ||
      proof.changeCapsule.decision?.candidateId !== proof.candidate.id ||
      proof.changeCapsule.decision?.status !== 'candidate_selected_pending_review') {
    throw new Error('ADVERSARIAL_REPAIR_LOOP_SELECTION_INVALID');
  }
  const testSource = await readFile(resolve(ROOT, REGRESSION_TEST_PATH), 'utf8');
  const testSha256 = sha256(testSource);
  const expectedFiles = [
    { path: TARGET_SOURCE_PATH, sha256: proof.candidate.sha256 },
    { path: REGRESSION_TEST_PATH, sha256: testSha256 }
  ].sort((a, b) => a.path.localeCompare(b.path));
  const actualFiles = [...(proof.candidate.files ?? [])].sort((a, b) => a.path.localeCompare(b.path));
  if (canonicalJson(actualFiles) !== canonicalJson(expectedFiles)) {
    throw new Error('ADVERSARIAL_CANDIDATE_MANIFEST_INVALID');
  }
  const tempRoot = await mkdtemp(join(ROOT, '.nyaninja-adversarial-verify-'));
  try {
    const candidatePath = resolve(tempRoot, TARGET_SOURCE_PATH);
    await mkdir(dirname(candidatePath), { recursive: true });
    await writeFile(candidatePath, proof.candidate.content, { encoding: 'utf8', flag: 'wx' });
    const testPath = resolve(tempRoot, REGRESSION_TEST_PATH);
    await mkdir(dirname(testPath), { recursive: true });
    await writeFile(testPath, testSource, { encoding: 'utf8', flag: 'wx' });
    const baseExecutor = createBubblewrapRepairExecutor({ evaluatorPath: EVALUATOR_PATH, timeoutMs: 60_000, maxOutputBytes: 256 * 1024 });
    const executor = createStableRepairExecutor(baseExecutor);
    const evaluatorSha256 = proof.evaluator.sha256;
    const evaluation = await executor.evaluate({
      workspacePath: tempRoot,
      candidateId: proof.candidate.id,
      evaluator: { id: proof.evaluator.id, sha256: evaluatorSha256, command: ['frozen-exploit-evaluator', proof.evaluator.id] },
      baseline: { files: [
        { path: TARGET_SOURCE_PATH, sha256: baselineSha256 },
        { path: REGRESSION_TEST_PATH, sha256: testSha256 }
      ] },
      candidate: { files: expectedFiles }
    });
    if (evaluation.status !== 'completed' || evaluation.exitCode !== 0 || evaluation.testsPassed !== true ||
        evaluation.evaluatorSha256 !== evaluatorSha256 ||
        evaluation.sandbox?.holdoutPassed !== 2 || evaluation.sandbox?.holdoutTotal !== 2 ||
        evaluation.sandbox?.testSuite?.passed !== true || evaluation.sandbox?.testSuite?.exitCode !== 0 ||
        evaluation.sandbox?.boundaryProbe?.networkBlocked !== true ||
        evaluation.sandbox?.boundaryProbe?.workspaceReadOnly !== true ||
        evaluation.sandbox?.boundaryProbe?.hostHidden !== true ||
        evaluation.sandbox?.stability?.status !== 'passed' ||
        evaluation.sandbox?.stability?.completedRuns !== 2 ||
        evaluation.sandbox?.stability?.semanticDigests?.length !== 2 ||
        evaluation.sandbox?.stability?.semanticDigests?.[0] !== evaluation.sandbox?.stability?.semanticDigests?.[1]) {
      throw new Error('ADVERSARIAL_INDEPENDENT_SANDBOX_VERIFICATION_FAILED');
    }
    const body = {
      schema: 'nyaninja/adversarial-repair-independent-verification/v1',
      verificationId: randomUUID(),
      verifiedAt: new Date().toISOString(),
      sourceCommitSha: checkoutSha,
      proofSha256,
      exploitCapsuleSha256: proof.exploitCapsule.capsuleSha256,
      changeCapsuleSha256: proof.changeCapsule.capsuleSha256,
      linkSha256: proof.link.linkSha256,
      candidateId: proof.candidate.id,
      baselineSha256,
      candidateSha256: proof.candidate.sha256,
      evaluatorSha256,
      seed: proof.exploitCapsule.attack.seed,
      actionDigest: proof.exploitCapsule.attack.actionDigest,
      sameAttackPassed: true,
      stabilityPassed: evaluation.sandbox.stability.status === 'passed',
      stabilityRuns: evaluation.sandbox.stability.completedRuns,
      stabilitySha256: evaluation.sandbox.stability.semanticSha256,
      stabilitySemanticDigests: evaluation.sandbox.stability.semanticDigests,
      status: 'passed',
      environment: executor.environment,
      sandbox: evaluation.sandbox,
      verifierJobId: process.env.GITHUB_JOB ?? 'local-independent-verifier',
      workflowRunId: process.env.GITHUB_RUN_ID ?? null
    };
    const receipt = { ...body, receiptSha256: sha256(canonicalJson(body)) };
    await mkdir(dirname(OUTPUT), { recursive: true });
    await writeFile(OUTPUT, JSON.stringify(receipt, null, 2) + '\n', 'utf8');
    process.stdout.write(JSON.stringify({
      status: receipt.status, candidateId: receipt.candidateId,
      exploitCapsuleSha256: receipt.exploitCapsuleSha256,
      changeCapsuleSha256: receipt.changeCapsuleSha256,
      candidateSha256: receipt.candidateSha256,
      sameAttackPassed: receipt.sameAttackPassed,
      stabilityPassed: receipt.stabilityPassed,
      stabilityRuns: receipt.stabilityRuns,
      stabilitySha256: receipt.stabilitySha256,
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
  process.stderr.write('ADVERSARIAL_INDEPENDENT_VERIFICATION_FAILED: ' + String(error?.message ?? error) + '\n');
  process.exitCode = 1;
});
