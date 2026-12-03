import { createHash, verify as verifySignature } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { canonicalJson } from '../core/journal.mjs';
import { verifyChangeCapsule } from '../repair/change-capsule.mjs';
import { readSafeZip } from './zip-reader.mjs';
import { verifyAdapterConformanceReceipt } from '../core/adapter-conformance.mjs';

export const PROOF_BUNDLE_SCHEMA = 'nyaninja/proof-bundle/v1';
export const PROOF_BUNDLE_EXIT = Object.freeze({ VERIFIED: 0, INVALID: 2, UNTRUSTED_EVALUATOR: 3, INCOMPLETE: 4, FAILED: 5, UNTRUSTED_SIGNATURE: 6, UNSUPPORTED: 7, UNTRUSTED_VERIFIER: 8 });
const digestPattern = /^[a-f0-9]{64}$/;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = (code, status = 'INVALID') => { const error = new Error(code); error.code = code; error.verdict = status; throw error; };

function parseJson(bytes, code) {
  try { return JSON.parse(bytes.toString('utf8')); } catch { fail(code); }
}
function verifyJournal(entries, runId) {
  if (!Array.isArray(entries) || entries.length > 2000) fail('PROOF_JOURNAL_SHAPE_INVALID');
  let previousHash = 'GENESIS';
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (!entry || entry.seq !== index + 1 || entry.id !== 'r' + (index + 1) || entry.runId !== runId || entry.previousHash !== previousHash || !digestPattern.test(entry.hash ?? '')) fail('PROOF_JOURNAL_SEQUENCE_INVALID');
    const { hash, ...body } = entry;
    if (sha256(previousHash + ':' + canonicalJson(body)) !== hash) fail('PROOF_JOURNAL_HASH_INVALID');
    previousHash = hash;
  }
  return previousHash;
}
function verifyEpisode(episode) {
  if (!episode || episode.schema !== 'nyaninja/repair-episode/v1' || !digestPattern.test(episode.episodeSha256 ?? '')) fail('PROOF_REPAIR_EPISODE_INVALID');
  const { episodeSha256, ...body } = episode;
  if (sha256(canonicalJson(body)) !== episodeSha256) fail('PROOF_REPAIR_EPISODE_DIGEST_INVALID');
}

export function inspectProofBundle(input, trust = {}) {
  const files = readSafeZip(input);
  const manifestBytes = files.get('bundle.manifest.json');
  const signatureBytes = files.get('bundle.signature');
  if (!manifestBytes) fail('PROOF_BUNDLE_MANIFEST_MISSING');
  if (!signatureBytes) fail('PROOF_BUNDLE_SIGNATURE_MISSING', 'UNTRUSTED_SIGNATURE');
  const manifest = parseJson(manifestBytes, 'PROOF_BUNDLE_MANIFEST_JSON_INVALID');
  if (manifest.schema !== PROOF_BUNDLE_SCHEMA || typeof manifest.bundleId !== 'string' || !manifest.bundleId ||
      !/^[a-f0-9]{40}$/.test(manifest.sourceCommitSha ?? '') || !Array.isArray(manifest.entries) ||
      !digestPattern.test(manifest.rootSha256 ?? '')) fail('PROOF_BUNDLE_MANIFEST_INVALID');
  const { rootSha256, ...manifestBody } = manifest;
  const calculatedRoot = sha256(canonicalJson(manifestBody));
  if (calculatedRoot !== rootSha256) fail('PROOF_BUNDLE_ROOT_DIGEST_INVALID');

  const entries = [...manifest.entries];
  if (entries.length > 62) fail('PROOF_BUNDLE_ENTRY_COUNT_INVALID');
  const sorted = [...entries].sort((a, b) => String(a?.path) < String(b?.path) ? -1 : String(a?.path) > String(b?.path) ? 1 : 0);
  if (canonicalJson(entries) !== canonicalJson(sorted)) fail('PROOF_BUNDLE_ENTRIES_NOT_SORTED');
  const listed = new Set();
  for (const entry of entries) {
    if (!entry || typeof entry.path !== 'string' || listed.has(entry.path) || !Number.isSafeInteger(entry.size) || entry.size < 0 || !digestPattern.test(entry.sha256 ?? '')) fail('PROOF_BUNDLE_ENTRY_INVALID');
    if (entry.path === 'bundle.manifest.json' || entry.path === 'bundle.signature' || entry.path.startsWith('/') || entry.path.split('/').some(part => !part || part === '.' || part === '..') || entry.path.includes('\\')) fail('PROOF_BUNDLE_ENTRY_PATH_INVALID');
    listed.add(entry.path);
    const content = files.get(entry.path);
    if (!content || content.length !== entry.size || sha256(content) !== entry.sha256) fail('PROOF_BUNDLE_PAYLOAD_DIGEST_INVALID');
  }
  const actualPayloads = [...files.keys()].filter(name => name !== 'bundle.manifest.json' && name !== 'bundle.signature').sort();
  if (canonicalJson(actualPayloads) !== canonicalJson([...listed].sort())) fail('PROOF_BUNDLE_UNLISTED_OR_MISSING_PAYLOAD');

  const signature = manifest.signature;
  if (signature?.algorithm !== 'Ed25519' || typeof signature.keyId !== 'string' || !signature.keyId) fail('PROOF_BUNDLE_SIGNATURE_DECLARATION_INVALID', 'UNTRUSTED_SIGNATURE');
  const publicKeyPem = trust.signatureKeys?.[signature.keyId];
  if (typeof publicKeyPem !== 'string') fail('PROOF_BUNDLE_SIGNATURE_KEY_UNTRUSTED', 'UNTRUSTED_SIGNATURE');
  let signatureValid = false;
  try {
    const encodedSignature = signatureBytes.toString('utf8').trim();
    const signatureBytesDecoded = Buffer.from(encodedSignature, 'base64');
    signatureValid = signatureBytesDecoded.length === 64 && signatureBytesDecoded.toString('base64') === encodedSignature &&
      verifySignature(null, Buffer.from(rootSha256, 'hex'), publicKeyPem, signatureBytesDecoded);
  } catch { signatureValid = false; }
  if (!signatureValid) fail('PROOF_BUNDLE_SIGNATURE_INVALID', 'UNTRUSTED_SIGNATURE');

  const candidate = parseJson(files.get('self-repair-candidate.json') ?? Buffer.alloc(0), 'PROOF_CANDIDATE_JSON_INVALID');
  const verification = parseJson(files.get('self-repair-verification.json') ?? Buffer.alloc(0), 'PROOF_VERIFICATION_JSON_INVALID');
  const rollback = parseJson(files.get('self-repair-promotion-rollback.json') ?? Buffer.alloc(0), 'PROOF_ROLLBACK_JSON_INVALID');
  const episodesFile = parseJson(files.get('repair-episodes.json') ?? Buffer.alloc(0), 'PROOF_EPISODES_JSON_INVALID');
  const journalFile = parseJson(files.get('run-journal.json') ?? Buffer.alloc(0), 'PROOF_JOURNAL_JSON_INVALID');
  const verifierManifest = parseJson(files.get('verifier-manifest.json') ?? Buffer.alloc(0), 'PROOF_VERIFIER_MANIFEST_INVALID');
  const adapterDescriptor = manifest.adapterConformance ?? { status: 'not_run' };
  let adapterConformanceStatus = 'not_run';
  if (adapterDescriptor.status === 'attached') {
    const receiptBytes = files.get('adapter-conformance-receipt.json');
    if (adapterDescriptor.path !== 'adapter-conformance-receipt.json' || !receiptBytes) fail('PROOF_ADAPTER_CONFORMANCE_PAYLOAD_MISSING');
    const receipt = parseJson(receiptBytes, 'PROOF_ADAPTER_CONFORMANCE_JSON_INVALID');
    const pins = trust.adapterConformance?.[receipt.adapter?.id];
    if (!pins || ['adapterId','adapterVersion','adapterSourceId','adapterSourceSha256','runnerId','runnerSha256','evaluatorId','evaluatorSha256','probeSuiteId','probeSuiteSha256','environmentId','environmentDigest'].some(key => typeof pins[key] !== 'string') ||
        adapterDescriptor.adapterId !== receipt.adapter?.id || adapterDescriptor.adapterVersion !== receipt.adapter?.version ||
        adapterDescriptor.adapterSourceId !== receipt.adapterSource?.id || adapterDescriptor.adapterSourceSha256 !== receipt.adapterSource?.sha256 ||
        adapterDescriptor.runnerId !== receipt.runner?.id || adapterDescriptor.runnerSha256 !== receipt.runner?.sha256 ||
        adapterDescriptor.evaluatorId !== receipt.evaluator?.id || adapterDescriptor.evaluatorSha256 !== receipt.evaluator?.sha256 ||
        adapterDescriptor.probeSuiteId !== receipt.probeSuite?.id || adapterDescriptor.probeSuiteSha256 !== receipt.probeSuite?.sha256 ||
        adapterDescriptor.environmentId !== receipt.environment?.id || adapterDescriptor.environmentSha256 !== receipt.environment?.sha256 ||
        adapterDescriptor.receiptSha256 !== receipt.receiptSha256 ||
        adapterDescriptor.runId !== candidate.runId || adapterDescriptor.sourceCommitSha !== candidate.sourceCommitSha ||
        receipt.runBinding?.runId !== candidate.runId || receipt.runBinding?.sourceCommitSha !== candidate.sourceCommitSha) fail('PROOF_ADAPTER_CONFORMANCE_MANIFEST_BINDING_INVALID');
    if (!verifyAdapterConformanceReceipt(receipt, pins)) fail('PROOF_ADAPTER_CONFORMANCE_TRUST_PIN_MISMATCH', 'UNTRUSTED_VERIFIER');
    const required = receipt.capabilities.filter(item => item.declaredStatus !== 'unsupported');
    if (!required.length || required.some(item => item.status !== 'conformance_verified')) {
      const failed = required.some(item => item.status === 'conformance_failed');
      fail('PROOF_ADAPTER_CONFORMANCE_' + (failed ? 'FAILED' : 'INCOMPLETE'), failed ? 'FAILED' : 'INCOMPLETE');
    }
    adapterConformanceStatus = 'verified';
  } else if (adapterDescriptor.status !== 'not_run') fail('PROOF_ADAPTER_CONFORMANCE_STATUS_INVALID');

  if (candidate.schema !== 'nyaninja/self-repair-proof-candidate/v2' || !digestPattern.test(candidate.proofSha256 ?? '') ||
      candidate.sourceCommitSha !== manifest.sourceCommitSha || !candidate.baseline || !candidate.candidate) fail('PROOF_CANDIDATE_SCHEMA_INVALID');
  const { proofSha256, ...candidateBody } = candidate;
  if (sha256(canonicalJson(candidateBody)) !== proofSha256 || !verifyChangeCapsule(candidate.capsule) ||
      typeof candidate.baseline.content !== 'string' || sha256(candidate.baseline.content) !== candidate.baseline.sha256 ||
      typeof candidate.candidate.content !== 'string' || sha256(candidate.candidate.content) !== candidate.candidate.sha256 ||
      !files.get('source/baseline.txt')?.equals(Buffer.from(candidate.baseline.content)) ||
      !files.get('source/candidate.txt')?.equals(Buffer.from(candidate.candidate.content))) fail('PROOF_CANDIDATE_DIGEST_INVALID');
  const attempts = candidate.repairLoop?.attempts;
  if (!Array.isArray(attempts) || attempts.length === 0 || attempts.some(attempt =>
      typeof attempt?.repairEpisodeId !== 'string' ||
      !digestPattern.test(attempt.repairEpisodeSha256 ?? '') ||
      attempt.episodeJournalStatus !== 'recorded')) {
    fail('PROOF_REPAIR_EPISODE_BINDING_REQUIRED');
  }
  const lastAttempt = attempts.at(-1);
  const baseCapsuleSha256 = candidate.repairLoop?.baseCapsuleSha256;
  const finalCapsuleSha256 = candidate.capsule?.capsuleSha256;
  const embeddedLoop = candidate.capsule.environment?.repairLoop;
  if (!lastAttempt || !digestPattern.test(baseCapsuleSha256 ?? '') || !digestPattern.test(finalCapsuleSha256 ?? '') ||
      candidate.repairLoop.baseCapsuleSha256 !== baseCapsuleSha256 ||
      lastAttempt.capsuleSha256 !== baseCapsuleSha256 || lastAttempt.capsule?.capsuleSha256 !== baseCapsuleSha256 ||
      embeddedLoop?.baseCapsuleSha256 !== baseCapsuleSha256 || embeddedLoop?.attempts?.length !== attempts.length ||
      embeddedLoop?.attempts?.at(-1)?.repairEpisodeSha256 !== lastAttempt.repairEpisodeSha256 ||
      manifest.lineage?.baseCapsuleSha256 !== baseCapsuleSha256 ||
      manifest.lineage?.finalCapsuleSha256 !== finalCapsuleSha256 ||
      canonicalJson(manifest.lineage?.repairEpisodeSha256s) !== canonicalJson(attempts.map(attempt => attempt.repairEpisodeSha256 ?? null))) fail('PROOF_CAPSULE_LINEAGE_INVALID');
  const reconstructedBaseBody = structuredClone(candidate.capsule);
  delete reconstructedBaseBody.capsuleSha256;
  const reconstructedEnvironment = { ...(reconstructedBaseBody.environment ?? {}) };
  delete reconstructedEnvironment.repairLoop;
  reconstructedBaseBody.environment = reconstructedEnvironment;
  const reconstructedBaseSha256 = sha256(canonicalJson(reconstructedBaseBody));
  const reconstructedBase = { ...reconstructedBaseBody, capsuleSha256: reconstructedBaseSha256 };
  if (reconstructedBaseSha256 !== baseCapsuleSha256 || canonicalJson(reconstructedBase) !== canonicalJson(lastAttempt.capsule)) fail('PROOF_BASE_CAPSULE_RECONSTRUCTION_INVALID');
  for (let index = 0; index < attempts.length; index++) {
    const attempt = attempts[index];
    const projected = embeddedLoop.attempts[index];
    if (projected?.attempt !== attempt.attempt || projected?.capsuleSha256 !== attempt.capsuleSha256 ||
        projected?.repairEpisodeId !== (attempt.repairEpisodeId ?? null) ||
        projected?.repairEpisodeSha256 !== (attempt.repairEpisodeSha256 ?? null) ||
        projected?.episodeJournalStatus !== (attempt.episodeJournalStatus ?? 'not_connected')) fail('PROOF_REPAIR_LOOP_PROJECTION_INVALID');
  }

  if (episodesFile.schema !== 'nyaninja/repair-episodes/v1' || !Array.isArray(episodesFile.episodes)) fail('PROOF_EPISODES_SCHEMA_INVALID');
  const episodes = new Map();
  for (const episode of episodesFile.episodes) {
    verifyEpisode(episode);
    if (episodes.has(episode.episodeId)) fail('PROOF_REPAIR_EPISODE_DUPLICATE');
    episodes.set(episode.episodeId, episode);
  }
  const referencedEpisodes = new Set();
  for (const attempt of attempts) {
    if (!attempt.repairEpisodeId && !attempt.repairEpisodeSha256) continue;
    const episode = episodes.get(attempt.repairEpisodeId);
    if (!episode || episode.episodeSha256 !== attempt.repairEpisodeSha256 || episode.capsuleSha256 !== attempt.capsuleSha256 || attempt.episodeJournalStatus !== 'recorded') fail('PROOF_REPAIR_EPISODE_LINK_INVALID');
    referencedEpisodes.add(attempt.repairEpisodeId);
  }
  if (referencedEpisodes.size !== episodes.size) fail('PROOF_REPAIR_EPISODE_UNREFERENCED');

  if (journalFile.schema !== 'nyaninja/run-journal-export/v1' || journalFile.runId !== candidate.runId) fail('PROOF_JOURNAL_SCHEMA_INVALID');
  const journalTip = verifyJournal(journalFile.entries, candidate.runId);
  if (journalFile.tip !== journalTip || journalFile.entryCount !== journalFile.entries.length) fail('PROOF_JOURNAL_TIP_BINDING_INVALID');
  const episodeReceipts = journalFile.entries.filter(entry => entry.kind === 'repair_episode');
  for (const episode of episodes.values()) {
    const receipt = episodeReceipts.find(entry => entry.input?.episode?.episodeId === episode.episodeId);
    if (!receipt || receipt.input.episode.episodeSha256 !== episode.episodeSha256 || receipt.output?.episodeSha256 !== episode.episodeSha256 || receipt.output?.capsuleSha256 !== episode.capsuleSha256) fail('PROOF_EPISODE_JOURNAL_LINK_INVALID');
  }
  const loopReceipt = journalFile.entries.find(entry => entry.kind === 'repair_loop' && entry.name === 'repair_loop_completed');
  if (!loopReceipt || loopReceipt.input?.finalCapsuleSha256 !== finalCapsuleSha256 ||
      loopReceipt.input?.attempts?.at(-1)?.capsuleSha256 !== baseCapsuleSha256 ||
      loopReceipt.input?.attempts?.at(-1)?.repairEpisodeSha256 !== lastAttempt.repairEpisodeSha256 ||
      loopReceipt.output?.finalCapsuleSha256 !== finalCapsuleSha256 ||
      candidate.repairLoopJournal?.status !== 'recorded' || candidate.repairLoopJournal.receipt?.id !== loopReceipt.id ||
      candidate.repairLoopJournal.receipt?.seq !== loopReceipt.seq || candidate.repairLoopJournal.receipt?.hash !== loopReceipt.hash) fail('PROOF_FINAL_CAPSULE_JOURNAL_LINK_INVALID');

  const candidateRuns = verification.replay?.candidateRuns;
  const replayRunPassed = run => run?.status === 'completed' && run.exitCode === 0 &&
    run.testsPassed === true && run.evaluatorSha256 === candidate.evaluator?.sha256 &&
    run.testSuite?.passed === true && run.testSuite.exitCode === 0 &&
    Array.isArray(run.testSuite.files) && run.testSuite.files.includes('route-segment.test.mjs') &&
    Number.isInteger(run.holdoutPassed) && run.holdoutPassed > 0 && run.holdoutPassed === run.holdoutTotal &&
    run.boundaryProbe?.networkBlocked === true && run.boundaryProbe?.workspaceReadOnly === true &&
    run.boundaryProbe?.hostHidden === true;
  const rejectedReplay = replay => replay?.status === 'failed' && replay.exitCode === 1 &&
    replay.testsPassed === false && replay.testSuite?.passed === false &&
    Number.isInteger(replay.testSuite.exitCode) && replay.testSuite.exitCode !== 0 &&
    Array.isArray(replay.testSuite.files) && replay.testSuite.files.includes('route-segment.test.mjs') &&
    replay.evaluatorSha256 === candidate.evaluator?.sha256 &&
    replay.boundaryProbe?.networkBlocked === true && replay.boundaryProbe?.workspaceReadOnly === true &&
    replay.boundaryProbe?.hostHidden === true;
  if (verification.schema !== 'nyaninja/self-repair-independent-verification/v1' || verification.status !== 'passed' ||
      verification.proofSha256 !== proofSha256 || verification.capsuleSha256 !== finalCapsuleSha256 ||
      verification.sourceCommitSha !== candidate.sourceCommitSha || verification.evaluatorSha256 !== candidate.evaluator?.sha256 ||
      verification.candidateSha256 !== candidate.candidate.sha256 || verification.baselineSha256 !== candidate.baseline.sha256 ||
      verification.replay?.exploit?.reproduced !== true ||
      verification.replay.exploit.baselineSha256 !== candidate.baseline.sha256 ||
      !rejectedReplay(verification.replay.exploit.evaluation) ||
      !Array.isArray(candidateRuns) || candidateRuns.length !== 2 ||
      !candidateRuns.every(replayRunPassed) || canonicalJson(candidateRuns[0]) !== canonicalJson(candidateRuns[1]) ||
      verification.replay.regressionMutant?.rejected !== true ||
      !digestPattern.test(verification.replay.regressionMutant.sourceSha256 ?? '') ||
      verification.replay.regressionMutant.sourceSha256 !== candidate.baseline.sha256 ||
      !rejectedReplay(verification.replay.regressionMutant.evaluation) ||
      !digestPattern.test(verification.receiptSha256 ?? '')) fail('PROOF_INDEPENDENT_VERIFICATION_BINDING_INVALID');
  const { receiptSha256, ...verificationBody } = verification;
  if (sha256(canonicalJson(verificationBody)) !== receiptSha256) fail('PROOF_VERIFICATION_RECEIPT_DIGEST_INVALID');
  if (rollback.schema !== 'nyaninja/self-repair-git-cas-proof/v1' || rollback.sourceCommitSha !== candidate.sourceCommitSha ||
      rollback.candidateSha256 !== candidate.candidate.sha256 || rollback.verificationReceiptSha256 !== verification.receiptSha256 ||
      rollback.promotion !== 'compare_and_swap_promoted' || rollback.rollback !== 'compare_and_swap_rolled_back' ||
      rollback.finalHeadSha !== candidate.sourceCommitSha || rollback.finalWorktreeClean !== true ||
      rollback.remoteMainChanged !== false || !digestPattern.test(rollback.receiptSha256 ?? '')) fail('PROOF_ROLLBACK_RECEIPT_INVALID');
  const { receiptSha256: rollbackDigest, ...rollbackBody } = rollback;
  if (sha256(canonicalJson(rollbackBody)) !== rollbackDigest) fail('PROOF_ROLLBACK_RECEIPT_DIGEST_INVALID');

  if (verifierManifest.schema !== 'nyaninja/verifier-manifest/v1' || verifierManifest.evaluatorId !== candidate.evaluator?.id ||
      verifierManifest.evaluatorSha256 !== candidate.evaluator?.sha256 || !digestPattern.test(verifierManifest.verifierSha256 ?? '') ||
      verifierManifest.verifierId !== 'nyaninja-independent-repair-verifier/v1') fail('PROOF_VERIFIER_MANIFEST_BINDING_INVALID');
  const trustedEvaluator = trust.evaluators?.[verifierManifest.evaluatorId];
  if (trustedEvaluator !== verifierManifest.evaluatorSha256) fail('PROOF_EVALUATOR_UNTRUSTED', 'UNTRUSTED_EVALUATOR');
  const trustedVerifier = trust.verifiers?.[verifierManifest.verifierId];
  if (trustedVerifier !== verifierManifest.verifierSha256) fail('PROOF_VERIFIER_UNTRUSTED', 'UNTRUSTED_VERIFIER');

  return {
    status: 'INSPECTED',
    integrity: 'verified',
    signatureTrust: 'verified',
    evaluatorTrust: 'verified',
    verifierTrust: 'verified',
    linkage: 'verified',
    rootSha256,
    sourceCommitSha: candidate.sourceCommitSha,
    proofSha256,
    baseCapsuleSha256,
    finalCapsuleSha256,
    repairEpisodeCount: episodes.size,
    journalEntries: journalFile.entries.length,
    journalTip,
    payloadCount: entries.length,
    adapterConformance: adapterConformanceStatus
  };
}

export async function readTrustConfig(path) {
  if (!path) fail('PROOF_TRUST_CONFIG_REQUIRED', 'UNTRUSTED_SIGNATURE');
  let bytes;
  try { bytes = await readFile(path); } catch { fail('PROOF_TRUST_CONFIG_UNAVAILABLE', 'UNTRUSTED_SIGNATURE'); }
  let config;
  try { config = JSON.parse(bytes.toString('utf8')); } catch { fail('PROOF_TRUST_CONFIG_INVALID', 'UNTRUSTED_SIGNATURE'); }
  if (config.schema !== 'nyaninja/trust-config/v1' || !config.signatureKeys || typeof config.signatureKeys !== 'object' ||
      !config.evaluators || typeof config.evaluators !== 'object' || !config.verifiers || typeof config.verifiers !== 'object' ||
      (config.adapterConformance != null && (typeof config.adapterConformance !== 'object' || Array.isArray(config.adapterConformance)))) fail('PROOF_TRUST_CONFIG_INVALID', 'UNTRUSTED_SIGNATURE');
  return config;
}
