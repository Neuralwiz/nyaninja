import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, sha256, verifyChangeCapsule } from '../src/repair/change-capsule.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = 'src/repair/fixtures/route-segment.mjs';
const PROOF_PATH = resolve(process.argv[2] ?? 'artifacts/self-repair-candidate.json');
const RECEIPT_PATH = resolve(process.argv[3] ?? 'artifacts/self-repair-verification.json');
const OUTPUT = resolve(process.env.NYANINJA_PROMOTION_ROLLBACK_OUTPUT ?? resolve(ROOT, 'artifacts/self-repair-promotion-rollback.json'));

const git = args => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

async function main() {
  const proof = JSON.parse(await readFile(PROOF_PATH, 'utf8'));
  const verification = JSON.parse(await readFile(RECEIPT_PATH, 'utf8'));
  const { proofSha256, ...proofBody } = proof;
  const { receiptSha256, ...receiptBody } = verification;
  if (proofSha256 !== sha256(canonicalJson(proofBody)) ||
      receiptSha256 !== sha256(canonicalJson(receiptBody))) throw new Error('PROMOTION_PROOF_DIGEST_INVALID');
  if (!verifyChangeCapsule(proof.capsule) || verification.status !== 'passed') {
    throw new Error('PROMOTION_VERIFICATION_NOT_PASSED');
  }
  if (!proof.repairLoop || !Array.isArray(proof.repairLoop.attempts) ||
      proof.repairLoop.attempts.length < 1 ||
      proof.repairLoop.attempts.length > proof.repairLoop.maxAttempts ||
      proof.repairLoop.attempts.length > 3 ||
      proof.repairLoop.attempts.at(-1)?.status !== 'candidate_selected_pending_review' ||
      proof.repairLoop.attempts.at(-1)?.selectedCandidateId !== proof.candidate.id) {
    throw new Error('PROMOTION_REPAIR_LOOP_HISTORY_INVALID');
  }
  if (verification.proofSha256 !== proofSha256 ||
      verification.sourceCommitSha !== proof.sourceCommitSha ||
      verification.candidateId !== proof.candidate.id ||
      verification.capsuleSha256 !== proof.capsule.capsuleSha256 ||
      verification.baselineSha256 !== proof.baseline.sha256 ||
      verification.candidateSha256 !== proof.candidate.sha256 ||
      verification.evaluatorSha256 !== proof.evaluator.sha256) {
    throw new Error('PROMOTION_VERIFICATION_BINDING_MISMATCH');
  }

  const baselineSha = git(['rev-parse', 'HEAD']);
  if (baselineSha !== proof.sourceCommitSha) throw new Error('PROMOTION_BASELINE_COMMIT_MISMATCH');
  if (git(['status', '--porcelain'])) throw new Error('PROMOTION_WORKTREE_NOT_CLEAN');
  const baselineContent = await readFile(resolve(ROOT, TARGET), 'utf8');
  if (sha256(baselineContent) !== proof.baseline.sha256) throw new Error('PROMOTION_BASELINE_FILE_MISMATCH');
  const selected = proof.capsule.candidates.filter(candidate => candidate.id === proof.candidate.id);
  if (selected.length !== 1 || selected[0].eligible !== true ||
      proof.capsule.candidates.filter(candidate => candidate.eligible === true).length !== 1 ||
      canonicalJson(selected[0].patch) !== canonicalJson(proof.candidate.patch)) {
    throw new Error('PROMOTION_CANDIDATE_SELECTION_INVALID');
  }
  if (!Array.isArray(proof.candidate.patch) || proof.candidate.patch.length !== 1) {
    throw new Error('PROMOTION_PATCH_SHAPE_INVALID');
  }
  let reconstructed = baselineContent;
  for (const edit of proof.candidate.patch) {
    if (edit.path !== TARGET || edit.expectedSha256 !== proof.baseline.sha256 ||
        typeof edit.find !== 'string' || !edit.find ||
        typeof edit.replace !== 'string' ||
        reconstructed.indexOf(edit.find) < 0 ||
        reconstructed.indexOf(edit.find) !== reconstructed.lastIndexOf(edit.find)) {
      throw new Error('PROMOTION_PATCH_NOT_EXACT');
    }
    reconstructed = reconstructed.replace(edit.find, edit.replace);
  }
  if (reconstructed !== proof.candidate.content ||
      sha256(reconstructed) !== proof.candidate.sha256) throw new Error('PROMOTION_PATCH_CONTENT_MISMATCH');

  const ref = 'refs/nyaninja/repair-proof/' + String(process.env.GITHUB_RUN_ID ?? Date.now()).replace(/[^a-zA-Z0-9-]/g, '-');
  const zero = '0'.repeat(baselineSha.length);
  let refCreated = false;
  let promotedSha = null;
  let promotionVerified = false;
  let rollbackVerified = false;
  try {
    await writeFile(resolve(ROOT, TARGET), proof.candidate.content, 'utf8');
    if (sha256(await readFile(resolve(ROOT, TARGET))) !== proof.candidate.sha256) {
      throw new Error('PROMOTION_CANDIDATE_FILE_DIGEST_MISMATCH');
    }
    git(['add', '--', TARGET]);
    git([
      '-c', 'user.name=NyaNinja Proof',
      '-c', 'user.email=nyaninja-proof@users.noreply.github.com',
      'commit', '-m', 'test: temporary model-generated self-repair promotion'
    ]);
    promotedSha = git(['rev-parse', 'HEAD']);
    if (git(['rev-parse', 'HEAD^']) !== baselineSha) throw new Error('PROMOTION_COMMIT_PARENT_MISMATCH');

    // Create a temporary ref, then use update-ref's expected-old-value as an atomic CAS.
    git(['update-ref', ref, baselineSha, zero]);
    refCreated = true;
    git(['update-ref', ref, promotedSha, baselineSha]);
    promotionVerified = git(['rev-parse', ref]) === promotedSha;
    if (!promotionVerified) throw new Error('PROMOTION_CAS_NOT_VERIFIED');

    git(['update-ref', ref, baselineSha, promotedSha]);
    rollbackVerified = git(['rev-parse', ref]) === baselineSha;
    if (!rollbackVerified) throw new Error('ROLLBACK_CAS_NOT_VERIFIED');
    git(['update-ref', '-d', ref, baselineSha]);
    refCreated = false;
  } finally {
    if (refCreated) {
      try { git(['update-ref', '-d', ref]); } catch {}
    }
    try { git(['reset', '--hard', baselineSha]); } catch {}
  }

  if (!promotionVerified || !rollbackVerified || git(['rev-parse', 'HEAD']) !== baselineSha ||
      git(['status', '--porcelain'])) {
    throw new Error('PROMOTION_ROLLBACK_FINAL_STATE_INVALID');
  }

  const body = {
    schema: 'nyaninja/self-repair-git-cas-proof/v1',
    sourceCommitSha: baselineSha,
    candidateSha256: proof.candidate.sha256,
    candidateCommitSha: promotedSha,
    temporaryRef: ref,
    promotion: 'compare_and_swap_promoted',
    rollback: 'compare_and_swap_rolled_back',
    finalHeadSha: git(['rev-parse', 'HEAD']),
    finalWorktreeClean: true,
    remoteMainChanged: false,
    verificationReceiptSha256: receiptSha256,
    createdAt: new Date().toISOString()
  };
  const receipt = { ...body, receiptSha256: sha256(canonicalJson(body)) };
  await mkdir(dirname(OUTPUT), { recursive: true });
  await writeFile(OUTPUT, JSON.stringify(receipt, null, 2) + '\n', 'utf8');
  process.stdout.write(JSON.stringify({
    status: 'self_repair_git_promotion_and_rollback_verified',
    sourceCommitSha: baselineSha,
    candidateCommitSha: promotedSha,
    promotion: receipt.promotion,
    rollback: receipt.rollback,
    finalHeadSha: receipt.finalHeadSha,
    remoteMainChanged: false,
    receiptSha256: receipt.receiptSha256
  }) + '\n');
}

main().catch(error => {
  process.stderr.write('SELF_REPAIR_PROMOTION_ROLLBACK_FAILED: ' + String(error?.message ?? error) + '\n');
  process.exitCode = 1;
});
