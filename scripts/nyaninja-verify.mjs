#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson } from '../src/core/journal.mjs';
import { inspectProofBundle, PROOF_BUNDLE_EXIT, readTrustConfig } from '../src/proof/inspect-bundle.mjs';
import { readSafeZip } from '../src/proof/zip-reader.mjs';

const execFileAsync = promisify(execFile);
const sha256 = value => createHash('sha256').update(value).digest('hex');

function parseArgs(args) {
  const options = { bundle: null, trustConfig: null, json: false, phase: 'all', inspectReceipt: null, writeInspectReceipt: null };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--json') options.json = true;
    else if (arg === '--inspect-only') options.phase = 'inspect';
    else if (arg === '--phase') {
      const value = args[++index];
      if (!['inspect', 'replay', 'all'].includes(value)) throw new Error('PROOF_CLI_PHASE_INVALID');
      options.phase = value;
    } else if (arg === '--trust-config') options.trustConfig = args[++index];
    else if (arg === '--inspect-receipt') options.inspectReceipt = args[++index];
    else if (arg === '--write-inspect-receipt') options.writeInspectReceipt = args[++index];
    else if (arg.startsWith('-')) throw new Error('PROOF_CLI_OPTION_UNKNOWN');
    else if (options.bundle == null) options.bundle = arg;
    else throw new Error('PROOF_CLI_ARGUMENT_EXTRA');
  }
  if (!options.bundle || !options.trustConfig) throw new Error('PROOF_CLI_USAGE');
  return options;
}

function output(result, json) {
  if (json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  else {
    process.stdout.write('NyaNinja Proof Protocol v1: ' + result.verdict + '\n');
    for (const [key, value] of Object.entries(result)) {
      if (key !== 'verdict' && key !== 'message') process.stdout.write('  ' + key + ': ' + (typeof value === 'string' ? value : JSON.stringify(value)) + '\n');
    }
    if (result.message) process.stdout.write('  message: ' + result.message + '\n');
  }
}

function makeInspectReceipt(inspected) {
  return {
    schema: 'nyaninja/proof-inspect-receipt/v1',
    status: 'INSPECTED',
    rootSha256: inspected.rootSha256,
    integrity: inspected.integrity,
    signatureTrust: inspected.signatureTrust,
    evaluatorTrust: inspected.evaluatorTrust,
    verifierTrust: inspected.verifierTrust,
    linkage: inspected.linkage,
    adapterConformance: inspected.adapterConformance
  };
}
function verifyInspectReceipt(receipt, inspected) {
  return receipt?.schema === 'nyaninja/proof-inspect-receipt/v1' &&
    receipt.status === 'INSPECTED' && receipt.rootSha256 === inspected.rootSha256 &&
    receipt.integrity === inspected.integrity && receipt.signatureTrust === inspected.signatureTrust &&
    receipt.evaluatorTrust === inspected.evaluatorTrust && receipt.verifierTrust === inspected.verifierTrust &&
    receipt.linkage === inspected.linkage &&
    receipt.adapterConformance === inspected.adapterConformance;
}
function verifyReceiptDigest(receipt) {
  if (!receipt || typeof receipt.receiptSha256 !== 'string') return false;
  const { receiptSha256, ...body } = receipt;
  return sha256(canonicalJson(body)) === receiptSha256;
}
async function gitValue(root, args) {
  const { stdout } = await execFileAsync('git', args, { cwd: root, timeout: 15_000, maxBuffer: 1024 * 1024 });
  return stdout.trim();
}

async function runReplay(files, inspected) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const proof = JSON.parse(files.get('self-repair-candidate.json').toString('utf8'));
  const bundledVerification = JSON.parse(files.get('self-repair-verification.json').toString('utf8'));
  const bundledRollback = JSON.parse(files.get('self-repair-promotion-rollback.json').toString('utf8'));
  let head;
  let status;
  try {
    head = await gitValue(root, ['rev-parse', 'HEAD']);
    status = await gitValue(root, ['status', '--porcelain']);
  } catch {
    const error = new Error('PROOF_REPLAY_GIT_UNAVAILABLE'); error.code = 'PROOF_REPLAY_GIT_UNAVAILABLE'; error.verdict = 'INCOMPLETE'; throw error;
  }
  if (head !== proof.sourceCommitSha) {
    const error = new Error('PROOF_REPLAY_SOURCE_COMMIT_MISMATCH'); error.verdict = 'INCOMPLETE'; throw error;
  }
  if (status) {
    const error = new Error('PROOF_REPLAY_REQUIRES_CLEAN_WORKTREE'); error.verdict = 'INCOMPLETE'; throw error;
  }

  const tempRoot = await mkdtemp(join(tmpdir(), 'nyaninja-proof-replay-'));
  try {
    const proofPath = join(tempRoot, 'self-repair-candidate.json');
    const verificationPath = join(tempRoot, 'self-repair-verification.json');
    await writeFile(proofPath, files.get('self-repair-candidate.json'), { flag: 'wx' });
    const verificationOutput = join(tempRoot, 'replayed-verification.json');
    const rollbackOutput = join(tempRoot, 'replayed-rollback.json');
    const verifierScript = resolve(root, 'scripts/verify-self-repair-proof.mjs');
    const promoterScript = resolve(root, 'scripts/promote-rollback-self-repair-proof.mjs');

    try {
      await execFileAsync(process.execPath, [verifierScript, proofPath], {
        cwd: root,
        env: { ...process.env, NYANINJA_VERIFICATION_OUTPUT: verificationOutput },
        timeout: 240_000,
        maxBuffer: 8 * 1024 * 1024
      });
    } catch (error) {
      const detail = String(error?.stderr ?? '') + String(error?.stdout ?? '') + String(error?.message ?? '');
      const infrastructure = /SANDBOX_INFRA|BWRAP_UNAVAILABLE|(?:bwrap|bubblewrap).*?(?:not found|unavailable|ENOENT)|spawn .*ENOENT/i.test(detail);
      const replayError = new Error('PROOF_REPLAY_VERIFIER_FAILED: ' + detail.slice(-1200));
      replayError.verdict = infrastructure ? 'INCOMPLETE' : 'FAILED';
      throw replayError;
    }
    const replayedVerification = JSON.parse(await readFile(verificationOutput, 'utf8'));
    if (!verifyReceiptDigest(replayedVerification) || replayedVerification.status !== 'passed' ||
        replayedVerification.sourceCommitSha !== proof.sourceCommitSha ||
        replayedVerification.proofSha256 !== proof.proofSha256 ||
        replayedVerification.capsuleSha256 !== proof.capsule.capsuleSha256 ||
        replayedVerification.candidateSha256 !== proof.candidate.sha256 ||
        replayedVerification.replay?.exploit?.reproduced !== true ||
        replayedVerification.replay?.candidateRuns?.length !== 2 ||
        replayedVerification.replay?.candidateRuns?.some(run => run.testsPassed !== true || run.exitCode !== 0) ||
        replayedVerification.replay?.regressionMutant?.rejected !== true ||
        canonicalJson(replayedVerification.replay) !== canonicalJson(bundledVerification.replay)) {
      const error = new Error('PROOF_REPLAY_VERIFICATION_RECEIPT_INVALID'); error.verdict = 'FAILED'; throw error;
    }

    await writeFile(verificationPath, JSON.stringify(replayedVerification), { flag: 'wx' });
    try {
      await execFileAsync(process.execPath, [promoterScript, proofPath, verificationPath], {
        cwd: root,
        env: { ...process.env, NYANINJA_PROMOTION_ROLLBACK_OUTPUT: rollbackOutput },
        timeout: 120_000,
        maxBuffer: 4 * 1024 * 1024
      });
    } catch (error) {
      const detail = String(error?.stderr ?? '') + String(error?.stdout ?? '') + String(error?.message ?? '');
      const replayError = new Error('PROOF_REPLAY_CAS_ROLLBACK_FAILED: ' + detail.slice(-1200));
      replayError.verdict = 'FAILED';
      throw replayError;
    }
    const replayedRollback = JSON.parse(await readFile(rollbackOutput, 'utf8'));
    if (!verifyReceiptDigest(replayedRollback) || replayedRollback.sourceCommitSha !== proof.sourceCommitSha ||
        replayedRollback.candidateSha256 !== proof.candidate.sha256 ||
        replayedRollback.verificationReceiptSha256 !== replayedVerification.receiptSha256 ||
        replayedRollback.promotion !== 'compare_and_swap_promoted' ||
        replayedRollback.rollback !== 'compare_and_swap_rolled_back' ||
        replayedRollback.finalHeadSha !== proof.sourceCommitSha ||
        replayedRollback.finalWorktreeClean !== true || replayedRollback.remoteMainChanged !== false) {
      const error = new Error('PROOF_REPLAY_ROLLBACK_RECEIPT_INVALID'); error.verdict = 'FAILED'; throw error;
    }
    const finalHead = await gitValue(root, ['rev-parse', 'HEAD']);
    const finalStatus = await gitValue(root, ['status', '--porcelain']);
    if (finalHead !== proof.sourceCommitSha || finalStatus) {
      const error = new Error('PROOF_REPLAY_FINAL_GIT_STATE_INVALID'); error.verdict = 'FAILED'; throw error;
    }

    return {
      status: 'VERIFIED',
      rootSha256: inspected.rootSha256,
      sourceCommitSha: proof.sourceCommitSha,
      proofSha256: proof.proofSha256,
      baseCapsuleSha256: proof.repairLoop.baseCapsuleSha256,
      finalCapsuleSha256: proof.capsule.capsuleSha256,
      exploitReproduced: replayedVerification.replay.exploit.reproduced,
      independentCandidateRuns: replayedVerification.replay.candidateRuns.length,
      regressionMutantRejected: replayedVerification.replay.regressionMutant.rejected,
      evaluatorSha256: replayedVerification.evaluatorSha256,
      replayVerificationReceiptSha256: replayedVerification.receiptSha256,
      replayRollbackReceiptSha256: replayedRollback.receiptSha256,
      bundledVerificationReceiptSha256: bundledVerification.receiptSha256,
      bundledRollbackReceiptSha256: bundledRollback.receiptSha256,
      finalHeadSha: finalHead,
      finalWorktreeClean: true
    };
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

async function main() {
  let options;
  try { options = parseArgs(process.argv.slice(2)); }
  catch (error) {
    output({ verdict: 'INCOMPLETE', message: error.message, exitCode: PROOF_BUNDLE_EXIT.INCOMPLETE }, false);
    process.exitCode = PROOF_BUNDLE_EXIT.INCOMPLETE;
    return;
  }
  try {
    const [archive, trust] = await Promise.all([readFile(options.bundle), readTrustConfig(options.trustConfig)]);
    const files = readSafeZip(archive);
    const inspected = inspectProofBundle(archive, trust);
    const inspectReceipt = makeInspectReceipt(inspected);
    if (options.writeInspectReceipt) {
      await writeFile(resolve(options.writeInspectReceipt), JSON.stringify(inspectReceipt, null, 2) + '\n', { flag: 'wx' });
    }
    if (options.phase === 'inspect') {
      const result = { verdict: 'INCOMPLETE', phase: 'inspect', ...inspected, replay: 'not_run', message: 'Offline inspection passed; replay has not been run.', exitCode: PROOF_BUNDLE_EXIT.INCOMPLETE };
      output(result, options.json);
      process.exitCode = PROOF_BUNDLE_EXIT.INCOMPLETE;
      return;
    }
    if (options.phase === 'replay') {
      if (!options.inspectReceipt) {
        const result = { verdict: 'INCOMPLETE', phase: 'replay', rootSha256: inspected.rootSha256, message: 'Replay requires --inspect-receipt from a successful inspect of this exact bundle root.', exitCode: PROOF_BUNDLE_EXIT.INCOMPLETE };
        output(result, options.json);
        process.exitCode = PROOF_BUNDLE_EXIT.INCOMPLETE;
        return;
      }
      const savedInspect = JSON.parse(await readFile(options.inspectReceipt, 'utf8'));
      if (!verifyInspectReceipt(savedInspect, inspected)) {
        const result = { verdict: 'INCOMPLETE', phase: 'replay', rootSha256: inspected.rootSha256, message: 'The supplied inspect receipt is missing, untrusted, or bound to another root digest.', exitCode: PROOF_BUNDLE_EXIT.INCOMPLETE };
        output(result, options.json);
        process.exitCode = PROOF_BUNDLE_EXIT.INCOMPLETE;
        return;
      }
    }
    const replayed = await runReplay(files, inspected);
    const result = { verdict: 'VERIFIED', phase: options.phase, ...inspected, ...replayed, exitCode: PROOF_BUNDLE_EXIT.VERIFIED };
    output(result, options.json);
    process.exitCode = PROOF_BUNDLE_EXIT.VERIFIED;
  } catch (error) {
    const verdict = error.verdict ?? (String(error.code ?? '').includes('EVALUATOR') ? 'UNTRUSTED_EVALUATOR' : 'INVALID');
    const exitCode = PROOF_BUNDLE_EXIT[verdict] ?? PROOF_BUNDLE_EXIT.INVALID;
    output({ verdict, code: error.code ?? error.message ?? 'PROOF_VERIFY_FAILED', message: error.message, exitCode }, options?.json ?? false);
    process.exitCode = exitCode;
  }
}

main();
