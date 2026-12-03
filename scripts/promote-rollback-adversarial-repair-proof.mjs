import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, sha256, verifyChangeCapsule } from '../src/repair/change-capsule.mjs';
import { verifyExploitCapsule } from '../src/reality/exploit-capsule.mjs';
import { TARGET_SOURCE_PATH } from '../src/reality/experiment-001-repair-evaluator.mjs';
import { verifyExploitRepairLink } from '../src/reality/repair-from-exploit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROOF_PATH = resolve(process.argv[2] ?? 'artifacts/adversarial-repair-candidate.json');
const RECEIPT_PATH = resolve(process.argv[3] ?? 'artifacts/adversarial-repair-verification.json');
const OUTPUT = resolve(ROOT, 'artifacts/adversarial-repair-promotion-rollback.json');
const git = args => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

function reconstruct(source, patch, baselineSha) {
  if (!Array.isArray(patch) || patch.length < 1 || patch.length > 8) throw new Error('ADVERSARIAL_PROMOTION_PATCH_SHAPE_INVALID');
  let output = source;
  for (const edit of patch) {
    if (edit.path !== TARGET_SOURCE_PATH || edit.expectedSha256 !== baselineSha ||
        typeof edit.find !== 'string' || !edit.find || typeof edit.replace !== 'string' ||
        output.indexOf(edit.find) < 0 || output.indexOf(edit.find) !== output.lastIndexOf(edit.find)) {
      throw new Error('ADVERSARIAL_PROMOTION_PATCH_NOT_EXACT');
    }
    output = output.replace(edit.find, edit.replace);
  }
  return output;
}

async function main() {
  const proof = JSON.parse(await readFile(PROOF_PATH, 'utf8'));
  const verification = JSON.parse(await readFile(RECEIPT_PATH, 'utf8'));
  const { proofSha256, ...proofBody } = proof;
  const { receiptSha256, ...receiptBody } = verification;
  if (proofSha256 !== sha256(canonicalJson(proofBody)) ||
      receiptSha256 !== sha256(canonicalJson(receiptBody))) throw new Error('ADVERSARIAL_PROMOTION_PROOF_DIGEST_INVALID');
  if (!verifyExploitCapsule(proof.exploitCapsule) || !verifyChangeCapsule(proof.changeCapsule) ||
      !verifyExploitRepairLink(proof.link) || verification.status !== 'passed' ||
      verification.sameAttackPassed !== true || verification.stabilityPassed !== true ||
      verification.stabilityRuns !== 2 || !/^[a-f0-9]{64}$/.test(verification.stabilitySha256 ?? '')) {
    throw new Error('ADVERSARIAL_PROMOTION_VERIFICATION_NOT_PASSED');
  }
  if (verification.proofSha256 !== proofSha256 ||
      verification.sourceCommitSha !== proof.sourceCommitSha ||
      verification.exploitCapsuleSha256 !== proof.exploitCapsule.capsuleSha256 ||
      verification.changeCapsuleSha256 !== proof.changeCapsule.capsuleSha256 ||
      verification.linkSha256 !== proof.link.linkSha256 ||
      verification.candidateSha256 !== proof.candidate.sha256 ||
      verification.evaluatorSha256 !== proof.evaluator.sha256 ||
      verification.stabilitySha256 !== proof.link.verification.stabilitySha256 ||
      proof.link.verification.stabilityPassed !== true || proof.link.verification.stabilityRuns !== 2) {
    throw new Error('ADVERSARIAL_PROMOTION_BINDING_MISMATCH');
  }
  const baselineSha = git(['rev-parse', 'HEAD']);
  if (baselineSha !== proof.sourceCommitSha || baselineSha !== proof.exploitCapsule.source.commitSha) {
    throw new Error('ADVERSARIAL_PROMOTION_BASELINE_COMMIT_MISMATCH');
  }
  if (git(['status', '--porcelain'])) throw new Error('ADVERSARIAL_PROMOTION_WORKTREE_NOT_CLEAN');
  const baselineContent = await readFile(resolve(ROOT, TARGET_SOURCE_PATH), 'utf8');
  if (sha256(baselineContent) !== proof.baseline.sha256 ||
      sha256(baselineContent) !== proof.exploitCapsule.source.sourceSha256) {
    throw new Error('ADVERSARIAL_PROMOTION_BASELINE_FILE_MISMATCH');
  }
  const reconstructed = reconstruct(baselineContent, proof.candidate.patch, proof.baseline.sha256);
  if (reconstructed !== proof.candidate.content || sha256(reconstructed) !== proof.candidate.sha256) {
    throw new Error('ADVERSARIAL_PROMOTION_PATCH_CONTENT_MISMATCH');
  }
  if (proof.changeCapsule.decision?.status !== 'candidate_selected_pending_review' ||
      proof.changeCapsule.decision?.candidateId !== proof.candidate.id ||
      proof.link.verification?.sameAttackPassed !== true) {
    throw new Error('ADVERSARIAL_PROMOTION_CANDIDATE_SELECTION_INVALID');
  }

  const ref = 'refs/nyaninja/adversarial-proof/' + String(process.env.GITHUB_RUN_ID ?? Date.now()).replace(/[^a-zA-Z0-9-]/g, '-');
  const zero = '0'.repeat(baselineSha.length);
  let refCreated = false;
  let promotedSha = null;
  let promotionVerified = false;
  let rollbackVerified = false;
  try {
    await writeFile(resolve(ROOT, TARGET_SOURCE_PATH), proof.candidate.content, 'utf8');
    if (sha256(await readFile(resolve(ROOT, TARGET_SOURCE_PATH))) !== proof.candidate.sha256) {
      throw new Error('ADVERSARIAL_PROMOTION_CANDIDATE_FILE_DIGEST_MISMATCH');
    }
    git(['add', '--', TARGET_SOURCE_PATH]);
    git(['-c', 'user.name=NyaNinja Proof', '-c', 'user.email=nyaninja-proof@users.noreply.github.com',
      'commit', '-m', 'test: temporary adversarial repair promotion']);
    promotedSha = git(['rev-parse', 'HEAD']);
    if (git(['rev-parse', 'HEAD^']) !== baselineSha) throw new Error('ADVERSARIAL_PROMOTION_COMMIT_PARENT_MISMATCH');
    git(['update-ref', ref, baselineSha, zero]);
    refCreated = true;
    git(['update-ref', ref, promotedSha, baselineSha]);
    promotionVerified = git(['rev-parse', ref]) === promotedSha;
    if (!promotionVerified) throw new Error('ADVERSARIAL_PROMOTION_CAS_NOT_VERIFIED');
    git(['update-ref', ref, baselineSha, promotedSha]);
    rollbackVerified = git(['rev-parse', ref]) === baselineSha;
    if (!rollbackVerified) throw new Error('ADVERSARIAL_ROLLBACK_CAS_NOT_VERIFIED');
    git(['update-ref', '-d', ref, baselineSha]);
    refCreated = false;
  } finally {
    if (refCreated) { try { git(['update-ref', '-d', ref]); } catch {} }
    try { git(['reset', '--hard', baselineSha]); } catch {}
  }
  if (!promotionVerified || !rollbackVerified || git(['rev-parse', 'HEAD']) !== baselineSha ||
      git(['status', '--porcelain'])) throw new Error('ADVERSARIAL_PROMOTION_ROLLBACK_FINAL_STATE_INVALID');

  const body = {
    schema: 'nyaninja/adversarial-repair-git-cas-proof/v1',
    sourceCommitSha: baselineSha,
    exploitCapsuleSha256: proof.exploitCapsule.capsuleSha256,
    changeCapsuleSha256: proof.changeCapsule.capsuleSha256,
    candidateSha256: proof.candidate.sha256,
    stabilitySha256: verification.stabilitySha256,
    stabilityRuns: verification.stabilityRuns,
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
    status: 'adversarial_repair_git_promotion_and_rollback_verified',
    sourceCommitSha: baselineSha,
    candidateCommitSha: promotedSha,
    exploitCapsuleSha256: receipt.exploitCapsuleSha256,
    changeCapsuleSha256: receipt.changeCapsuleSha256,
    promotion: receipt.promotion,
    rollback: receipt.rollback,
    finalHeadSha: receipt.finalHeadSha,
    remoteMainChanged: false,
    receiptSha256: receipt.receiptSha256
  }) + '\n');
}

main().catch(error => {
  process.stderr.write('ADVERSARIAL_PROMOTION_ROLLBACK_FAILED: ' + String(error?.message ?? error) + '\n');
  process.exitCode = 1;
});
