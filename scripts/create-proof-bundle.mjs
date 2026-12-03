import { createHash, sign } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { canonicalJson } from '../src/core/journal.mjs';
import { writeProofZip } from '../src/proof/zip-writer.mjs';
import { PROOF_BUNDLE_SCHEMA } from '../src/proof/inspect-bundle.mjs';
import { verifyAdapterConformanceReceipt } from '../src/core/adapter-conformance.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index < 0 ? fallback : process.argv[index + 1];
}

async function main() {
  const proofPath = resolve(option('--proof', 'artifacts/self-repair-candidate.json'));
  const verificationPath = resolve(option('--verification', 'artifacts/self-repair-verification.json'));
  const rollbackPath = resolve(option('--rollback', 'artifacts/self-repair-promotion-rollback.json'));
  const adapterConformancePath = option('--adapter-conformance', null);
  const privateKeyPem = process.env.NYANINJA_PROOF_SIGNING_PRIVATE_KEY;
  // --unsigned is an explicit fail-closed override, even when only one signing
  // variable is configured. This keeps workflow fallback behavior predictable.
  const unsigned = process.argv.includes('--unsigned');
  const outputPath = resolve(option('--out', unsigned ? 'artifacts/self-repair-proof-bundle.unsigned.zip' : 'artifacts/self-repair-proof-bundle.zip'));
  const configuredKeyId = process.env.NYANINJA_PROOF_SIGNING_KEY_ID?.trim();
  const keyId = unsigned ? 'unsigned-pending-key' : (configuredKeyId || (privateKeyPem ? 'nyaninja-proof-key-v1' : null));
  if (!keyId || (!privateKeyPem && !unsigned)) throw new Error('PROOF_SIGNING_KEY_REQUIRED');

  const proof = JSON.parse(await readFile(proofPath, 'utf8'));
  const verification = JSON.parse(await readFile(verificationPath, 'utf8'));
  const rollback = JSON.parse(await readFile(rollbackPath, 'utf8'));
  const adapterConformance = adapterConformancePath
    ? JSON.parse(await readFile(resolve(adapterConformancePath), 'utf8')) : null;
  if (adapterConformance && (!verifyAdapterConformanceReceipt(adapterConformance) ||
      adapterConformance.runBinding?.runId !== proof.runId ||
      adapterConformance.runBinding?.sourceCommitSha !== proof.sourceCommitSha)) {
    throw new Error('PROOF_ADAPTER_CONFORMANCE_RECEIPT_INVALID');
  }
  const attempts = proof.repairLoop?.attempts;
  const episodes = proof.repairEpisodes;
  const episodeById = new Map(Array.isArray(episodes) ? episodes.map(episode => [episode?.episodeId, episode]) : []);
  const episodeLineageComplete = Array.isArray(attempts) && attempts.length > 0 &&
    Array.isArray(episodes) && episodes.length === attempts.length &&
    episodeById.size === episodes.length &&
    proof.repairLoopJournal?.status === 'recorded' &&
    attempts.every(attempt => {
      const episode = episodeById.get(attempt?.repairEpisodeId);
      if (!episode || typeof attempt.repairEpisodeId !== 'string' ||
          !/^[a-f0-9]{64}$/.test(attempt.repairEpisodeSha256 ?? '') ||
          attempt.episodeJournalStatus !== 'recorded' ||
          episode.episodeSha256 !== attempt.repairEpisodeSha256 ||
          episode.capsuleSha256 !== attempt.capsuleSha256) return false;
      const { episodeSha256, ...episodeBody } = episode;
      if (sha256(canonicalJson(episodeBody)) !== episodeSha256) return false;
      return proof.runJournal?.entries?.some(entry =>
        entry.kind === 'repair_episode' &&
        entry.input?.episode?.episodeId === episode.episodeId &&
        entry.input?.episode?.episodeSha256 === episodeSha256 &&
        entry.output?.episodeSha256 === episodeSha256 &&
        entry.output?.capsuleSha256 === episode.capsuleSha256
      ) === true;
    });
  const loopReceipt = proof.runJournal?.entries?.find(entry =>
    entry.kind === 'repair_loop' && entry.name === 'repair_loop_completed');
  const lastAttempt = Array.isArray(attempts) ? attempts.at(-1) : null;
  if (!Array.isArray(episodes) || !proof.runJournal || !proof.verifierManifest ||
      typeof proof.baseline?.content !== 'string' || typeof proof.candidate?.content !== 'string' ||
      !/^[a-f0-9]{64}$/.test(proof.repairLoop?.baseCapsuleSha256 ?? '') ||
      !/^[a-f0-9]{64}$/.test(proof.capsule?.capsuleSha256 ?? '') ||
      !episodeLineageComplete ||
      !loopReceipt ||
      loopReceipt.input?.finalCapsuleSha256 !== proof.capsule.capsuleSha256 ||
      loopReceipt.input?.attempts?.at(-1)?.capsuleSha256 !== lastAttempt?.capsuleSha256 ||
      loopReceipt.input?.attempts?.at(-1)?.repairEpisodeSha256 !== lastAttempt?.repairEpisodeSha256 ||
      loopReceipt.output?.finalCapsuleSha256 !== proof.capsule.capsuleSha256 ||
      proof.repairLoopJournal?.receipt?.id !== loopReceipt.id ||
      proof.repairLoopJournal?.receipt?.seq !== loopReceipt.seq ||
      proof.repairLoopJournal?.receipt?.hash !== loopReceipt.hash) {
    throw new Error('PROOF_REPAIR_EPISODE_LINEAGE_REQUIRED');
  }
  const payloads = new Map([
    ['self-repair-candidate.json', Buffer.from(JSON.stringify(proof))],
    ['self-repair-verification.json', Buffer.from(JSON.stringify(verification))],
    ['self-repair-promotion-rollback.json', Buffer.from(JSON.stringify(rollback))],
    ['repair-episodes.json', Buffer.from(JSON.stringify({ schema: 'nyaninja/repair-episodes/v1', episodes: proof.repairEpisodes }))],
    ['run-journal.json', Buffer.from(JSON.stringify(proof.runJournal))],
    ['verifier-manifest.json', Buffer.from(JSON.stringify(proof.verifierManifest))],
    ['source/baseline.txt', Buffer.from(proof.baseline.content)],
    ['source/candidate.txt', Buffer.from(proof.candidate.content)],
    ...(adapterConformance ? [['adapter-conformance-receipt.json', Buffer.from(JSON.stringify(adapterConformance))]] : [])
  ]);
  const entries = [...payloads].map(([path, bytes]) => ({ path, size: bytes.length, sha256: sha256(bytes) }))
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const manifestBody = {
    schema: PROOF_BUNDLE_SCHEMA,
    bundleId: proof.runId,
    createdAt: new Date().toISOString(),
    sourceCommitSha: proof.sourceCommitSha,
    lineage: {
      baseCapsuleSha256: proof.repairLoop?.baseCapsuleSha256 ?? null,
      finalCapsuleSha256: proof.capsule?.capsuleSha256 ?? null,
      repairEpisodeSha256s: (proof.repairLoop?.attempts ?? []).map(attempt => attempt.repairEpisodeSha256 ?? null)
    },
    adapterConformance: adapterConformance ? {
      status: 'attached', path: 'adapter-conformance-receipt.json', receiptSha256: adapterConformance.receiptSha256,
      runId: adapterConformance.runBinding.runId, sourceCommitSha: adapterConformance.runBinding.sourceCommitSha,
      adapterId: adapterConformance.adapter?.id, adapterVersion: adapterConformance.adapter?.version,
      adapterSourceId: adapterConformance.adapterSource?.id, adapterSourceSha256: adapterConformance.adapterSource?.sha256,
      runnerId: adapterConformance.runner?.id, runnerSha256: adapterConformance.runner?.sha256,
      evaluatorId: adapterConformance.evaluator?.id, evaluatorSha256: adapterConformance.evaluator?.sha256,
      probeSuiteId: adapterConformance.probeSuite?.id, probeSuiteSha256: adapterConformance.probeSuite?.sha256,
      environmentId: adapterConformance.environment?.id, environmentSha256: adapterConformance.environment?.sha256
    } : { status: 'not_run' },
    signature: { algorithm: 'Ed25519', keyId },
    entries
  };
  const rootSha256 = sha256(canonicalJson(manifestBody));
  const signature = !unsigned && privateKeyPem
    ? sign(null, Buffer.from(rootSha256, 'hex'), privateKeyPem).toString('base64') + '\n'
    : '';
  const manifest = { ...manifestBody, rootSha256 };
  const archive = writeProofZip([
    { name: 'bundle.manifest.json', data: JSON.stringify(manifest, null, 2) + '\n' },
    { name: 'bundle.signature', data: signature },
    ...[...payloads].map(([name, data]) => ({ name, data }))
  ]);
  await writeFile(outputPath, archive, { flag: 'wx' });
  process.stdout.write(JSON.stringify({ status: unsigned ? 'unsigned_bundle_created' : 'signed_bundle_created', output: outputPath, rootSha256, payloadCount: entries.length, signatureKeyId: keyId }) + '\n');
}

main().catch(error => {
  process.stderr.write('PROOF_BUNDLE_CREATE_FAILED: ' + String(error?.code ?? error?.message ?? error) + '\n');
  process.exitCode = error?.message === 'PROOF_SIGNING_KEY_REQUIRED' ? 6 : 2;
});
