import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readSafeZip } from '../src/proof/zip-reader.mjs';
import { writeProofZip } from '../src/proof/zip-writer.mjs';
import { signProofBundleArchive } from '../src/proof/sign-bundle.mjs';
import { inspectProofBundle, PROOF_BUNDLE_SCHEMA } from '../src/proof/inspect-bundle.mjs';
import { canonicalJson } from '../src/core/journal.mjs';
import { createChangeCapsule } from '../src/repair/change-capsule.mjs';
import { createRepairEpisode } from '../src/repair/repair-episode.mjs';
import { evaluateAdapterConformance } from '../src/core/adapter-conformance.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  return c >>> 0;
});
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function zip(entries) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const data = Buffer.from(entry.data);
    const compressed = entry.method === 8 ? deflateRawSync(data) : data;
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(entry.method ?? 0, 8); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compressed.length, 18); lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    local.push(lh, name, compressed);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(entry.unix ? 0x0314 : 20, 4);
    ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0, 8); ch.writeUInt16LE(entry.method ?? 0, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(compressed.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(entry.externalAttributes ?? 0, 38); ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += lh.length + name.length + compressed.length;
  }
  const centralBytes = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBytes.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, centralBytes, eocd]);
}
function journalEntry(seq, runId, kind, name, input, output, previousHash) {
  const body = { id: 'r' + seq, seq, runId, kind, name, status: 'recorded', input, output, startedAt: '2026-12-03T00:00:00.000Z', finishedAt: '2026-12-03T00:00:00.000Z', previousHash };
  return { ...body, hash: sha256(previousHash + ':' + canonicalJson(body)) };
}
function makeBundle({ trustedEvaluator = true } = {}) {
  const runId = 'proof-test-run';
  const evaluatorId = 'test-evaluator-v1';
  const evaluatorSha256 = 'a'.repeat(64);
  const sourceCommitSha = 'b'.repeat(40);
  const baseCapsule = createChangeCapsule({
    runId,
    baseline: { sourceSha256: 'c'.repeat(64), status: 'captured', files: [] },
    evaluator: { id: evaluatorId, sha256: evaluatorSha256 },
    decision: { status: 'candidate_selected_pending_review', candidateId: 'candidate-1' }
  });
  const episode = createRepairEpisode({ capsule: baseCapsule, candidates: [] });
  const attempt = {
    attempt: 1,
    status: 'candidate_selected_pending_review',
    selectedCandidateId: 'candidate-1',
    capsuleSha256: baseCapsule.capsuleSha256,
    capsule: baseCapsule,
    repairEpisodeId: episode.episodeId,
    repairEpisodeSha256: episode.episodeSha256,
    episodeJournalStatus: 'recorded',
    candidates: []
  };
  const loop = { maxAttempts: 1, baseCapsuleSha256: baseCapsule.capsuleSha256, attempts: [attempt] };
  const finalCapsule = createChangeCapsule({
    ...baseCapsule,
    environment: { ...baseCapsule.environment, repairLoop: {
      maxAttempts: 1,
      baseCapsuleSha256: baseCapsule.capsuleSha256,
      attempts: [{ attempt: 1, capsuleSha256: baseCapsule.capsuleSha256, repairEpisodeId: episode.episodeId, repairEpisodeSha256: episode.episodeSha256, episodeJournalStatus: 'recorded' }]
    } }
  });
  const first = journalEntry(1, runId, 'repair_episode', 'repair_episode_recorded', { episode }, { episodeId: episode.episodeId, episodeSha256: episode.episodeSha256, capsuleSha256: episode.capsuleSha256 }, 'GENESIS');
  const second = journalEntry(2, runId, 'repair_loop', 'repair_loop_completed', { attempts: [{ capsuleSha256: baseCapsule.capsuleSha256, repairEpisodeSha256: episode.episodeSha256 }], finalCapsuleSha256: finalCapsule.capsuleSha256 }, { finalCapsuleSha256: finalCapsule.capsuleSha256 }, first.hash);
  const candidateBody = {
    schema: 'nyaninja/self-repair-proof-candidate/v2', runId, sourceCommitSha,
    baseline: { path: 'src/example.mjs', sha256: sha256('baseline source'), content: 'baseline source' },
    candidate: { id: 'candidate-1', sha256: sha256('export const ok = true;'), content: 'export const ok = true;', path: 'src/example.mjs', patch: [], files: [] },
    evaluator: { id: evaluatorId, sha256: evaluatorSha256 },
    repairLoop: loop,
    repairLoopJournal: { status: 'recorded', receipt: { id: second.id, seq: second.seq, hash: second.hash } },
    capsule: finalCapsule
  };
  const candidate = { ...candidateBody, proofSha256: sha256(canonicalJson(candidateBody)) };
  const passingReplay = {
    status: 'completed', exitCode: 0, testsPassed: true, evaluatorSha256,
    holdoutPassed: 15, holdoutTotal: 15, holdoutFailures: [],
    testSuite: { passed: true, exitCode: 0, files: ['route-segment.test.mjs'] },
    boundaryProbe: { networkBlocked: true, workspaceReadOnly: true, hostHidden: true }
  };
  const rejectedReplay = {
    status: 'failed', exitCode: 1, testsPassed: false, evaluatorSha256, candidateExitCode: 0, candidateTimedOut: false,
    testSuite: { passed: false, exitCode: 1, files: ['route-segment.test.mjs'] },
    boundaryProbe: { networkBlocked: true, workspaceReadOnly: true, hostHidden: true }
  };
  const verificationBody = {
    schema: 'nyaninja/self-repair-independent-verification/v1', status: 'passed',
    proofSha256: candidate.proofSha256, capsuleSha256: finalCapsule.capsuleSha256,
    sourceCommitSha, evaluatorSha256, candidateSha256: candidate.candidate.sha256,
    baselineSha256: candidate.baseline.sha256,
    replay: {
      exploit: { reproduced: true, baselineSha256: candidate.baseline.sha256, evaluation: rejectedReplay },
      candidateRuns: [passingReplay, passingReplay],
      regressionMutant: { rejected: true, sourceSha256: candidate.baseline.sha256, evaluation: rejectedReplay }
    }
  };
  const verification = { ...verificationBody, receiptSha256: sha256(canonicalJson(verificationBody)) };
  const rollbackBody = {
    schema: 'nyaninja/self-repair-git-cas-proof/v1', sourceCommitSha,
    candidateSha256: candidate.candidate.sha256, verificationReceiptSha256: verification.receiptSha256,
    promotion: 'compare_and_swap_promoted', rollback: 'compare_and_swap_rolled_back',
    finalHeadSha: sourceCommitSha, finalWorktreeClean: true, remoteMainChanged: false
  };
  const rollback = { ...rollbackBody, receiptSha256: sha256(canonicalJson(rollbackBody)) };
  const payloads = new Map([
    ['self-repair-candidate.json', Buffer.from(JSON.stringify(candidate))],
    ['self-repair-verification.json', Buffer.from(JSON.stringify(verification))],
    ['self-repair-promotion-rollback.json', Buffer.from(JSON.stringify(rollback))],
    ['repair-episodes.json', Buffer.from(JSON.stringify({ schema: 'nyaninja/repair-episodes/v1', episodes: [episode] }))],
    ['run-journal.json', Buffer.from(JSON.stringify({ schema: 'nyaninja/run-journal-export/v1', runId, entries: [first, second], tip: second.hash, entryCount: 2 }))],
    ['verifier-manifest.json', Buffer.from(JSON.stringify({ schema: 'nyaninja/verifier-manifest/v1', evaluatorId, evaluatorSha256, verifierId: 'nyaninja-independent-repair-verifier/v1', verifierSha256: '9'.repeat(64) }))],
    ['source/baseline.txt', Buffer.from('baseline source')],
    ['source/candidate.txt', Buffer.from('export const ok = true;')]
  ]);
  const entries = [...payloads].map(([path, bytes]) => ({ path, size: bytes.length, sha256: sha256(bytes) })).sort((a, b) => a.path < b.path ? -1 : 1);
  const manifestBody = { schema: PROOF_BUNDLE_SCHEMA, bundleId: 'test-bundle', sourceCommitSha, lineage: { baseCapsuleSha256: baseCapsule.capsuleSha256, finalCapsuleSha256: finalCapsule.capsuleSha256, repairEpisodeSha256s: [episode.episodeSha256] }, signature: { algorithm: 'Ed25519', keyId: 'test-key' }, entries };
  const rootSha256 = sha256(canonicalJson(manifestBody));
  const manifest = { ...manifestBody, rootSha256 };
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const signature = sign(null, Buffer.from(rootSha256, 'hex'), privateKey).toString('base64');
  const archiveEntries = [
    { name: 'bundle.manifest.json', data: JSON.stringify(manifest) },
    { name: 'bundle.signature', data: signature },
    ...[...payloads].map(([name, data]) => ({ name, data }))
  ];
  return { archive: zip(archiveEntries), privateKey, trust: { signatureKeys: { 'test-key': publicKey.export({ type: 'spki', format: 'pem' }) }, evaluators: { [evaluatorId]: trustedEvaluator ? evaluatorSha256 : 'f'.repeat(64) }, verifiers: { 'nyaninja-independent-repair-verifier/v1': '9'.repeat(64) } }, rootSha256 };
}

test('repair episode digest survives JSON serialization when optional fields are undefined', () => {
  const capsule = createChangeCapsule({
    runId: 'episode-json-portable',
    baseline: { sourceSha256: 'c'.repeat(64), status: 'captured', files: [] },
    evaluator: { id: 'test-evaluator-v1', sha256: 'a'.repeat(64) },
    decision: { status: 'candidate_selected_pending_review' }
  });
  const episode = createRepairEpisode({
    capsule,
    candidates: [{ id: 'candidate-1', eligible: true, reason: undefined, evaluation: { status: 'passed' } }],
    strategyContext: { cards: [{ patternId: 'pattern-1', maturity: undefined, evidence: [{ outcome: 'passed', scope: undefined }] }] }
  });
  const portable = JSON.parse(JSON.stringify(episode));
  const { episodeSha256, ...body } = portable;
  assert.equal(sha256(canonicalJson(body)), episodeSha256);
  assert.equal(Object.hasOwn(portable.strategyContext.cards[0], 'maturity'), false);
});

test('proof ZIP writer output round-trips through the fail-closed reader', () => {
  const archive = writeProofZip([{ name: 'nested/proof.json', data: '{\"verified\":true}' }, { name: 'receipt.txt', data: 'receipt' }]);
  const parsed = readSafeZip(archive);
  assert.equal(parsed.get('nested/proof.json').toString(), '{\"verified\":true}');
  assert.equal(parsed.get('receipt.txt').toString(), 'receipt');
});

test('safe ZIP reader accepts bounded stored and deflated files', () => {
  const parsed = readSafeZip(zip([{ name: 'a.json', data: '{"ok":true}' }, { name: 'b.txt', data: 'hello'.repeat(10), method: 8 }]));
  assert.equal(parsed.get('a.json').toString(), '{"ok":true}');
  assert.equal(parsed.get('b.txt').toString(), 'hello'.repeat(10));
});

test('safe ZIP reader rejects traversal, duplicate paths and symlinks before extraction', () => {
  assert.throws(() => readSafeZip(zip([{ name: '../escape', data: 'x' }])), /PROOF_ZIP_PATH_TRAVERSAL/);
  assert.throws(() => readSafeZip(zip([{ name: 'same', data: 'a' }, { name: 'same', data: 'b' }])), /PROOF_ZIP_DUPLICATE_ENTRY/);
  assert.throws(() => readSafeZip(zip([{ name: 'link', data: 'target', unix: true, externalAttributes: ((0o120777 << 16) >>> 0) }])), /PROOF_ZIP_SYMLINK_OR_SPECIAL_FILE/);
});

test('safe ZIP reader rejects cross-platform collisions, header mismatches, and zip bombs', () => {
  assert.throws(() => readSafeZip(zip([{ name: 'Proof.json', data: 'a' }, { name: 'proof.json', data: 'b' }])), /PROOF_ZIP_DUPLICATE_ENTRY/);
  const mismatch = zip([{ name: 'file.txt', data: 'abc' }]);
  mismatch.writeUInt32LE(0, 14);
  assert.throws(() => readSafeZip(mismatch), /PROOF_ZIP_LOCAL_CENTRAL_MISMATCH/);
  assert.throws(() => readSafeZip(zip([{ name: 'bomb.txt', data: 'x'.repeat(20_000), method: 8 }])), /PROOF_ZIP_COMPRESSION_RATIO_LIMIT/);
  assert.throws(() => readSafeZip(zip(Array.from({ length: 65 }, (_, i) => ({ name: 'f' + i + '.txt', data: 'x' })))), /PROOF_ZIP_DIRECTORY_BOUNDS_INVALID/);
});

test('proof bundle can be signed after export using an external Ed25519 key', () => {
  const bundle = makeBundle();
  const files = readSafeZip(bundle.archive);
  const manifest = JSON.parse(files.get('bundle.manifest.json').toString('utf8'));
  files.set('bundle.manifest.json', Buffer.from(JSON.stringify(manifest)));
  files.set('bundle.signature', Buffer.from(''));
  const unsigned = writeProofZip([...files].map(([name, data]) => ({ name, data })));
  const signed = signProofBundleArchive(unsigned, { keyId: 'test-key', privateKey: bundle.privateKey });
  assert.equal(inspectProofBundle(signed.archive, bundle.trust).status, 'INSPECTED');
});

test('proof inspector verifies external signature, evaluator pin and capsule/episode/journal chain', () => {
  const bundle = makeBundle();
  const result = inspectProofBundle(bundle.archive, bundle.trust);
  assert.equal(result.status, 'INSPECTED');
  assert.equal(result.rootSha256, bundle.rootSha256);
  assert.equal(result.linkage, 'verified');
  assert.equal(result.baseCapsuleSha256.length, 64);
  assert.equal(result.finalCapsuleSha256.length, 64);
});


test('portable proof manifest binds adapter receipt, runner, evaluator, environment and exact source run', async () => {
  const bundle = makeBundle();
  const files = readSafeZip(bundle.archive);
  const manifest = JSON.parse(files.get('bundle.manifest.json').toString('utf8'));
  const pins = {
    runner: { id: 'proof-test-runner-v1', sha256: 'd'.repeat(64) },
    evaluator: { id: 'core-adapter-evaluator-v1', sha256: 'a'.repeat(64) },
    probeSuite: { id: 'adapter-probe-suite-v1', sha256: 'e'.repeat(64) },
    environment: { id: 'linux-bwrap-ci-v1', sha256: 'f'.repeat(64) },
    runBinding: { runId: 'proof-test-run', sourceCommitSha: 'b'.repeat(40) },
    adapterSource: { id: 'arena-adapter-source-v1', sha256: '9'.repeat(64) }
  };
  const adapter = Object.freeze({
    contract: Object.freeze({
      schema: 'nyaninja/adapter-contract/v1', adapterId: 'fixture/proof-adapter', version: '1.0.0',
      operations: Object.freeze([Object.freeze({ id: 'proof.ping', method: 'ping' })]),
      capabilities: Object.freeze([Object.freeze({ id: 'proof.ping', status: 'supported' })]),
      limitations: Object.freeze(['In-memory proof fixture only.'])
    }),
    ping: () => Object.freeze({ ok: true })
  });
  const receipt = await evaluateAdapterConformance({
    adapter, ...pins,
    probes: [{
      id: 'proof/ping-v1', capabilityId: 'proof.ping',
      run: candidate => candidate.ping(),
      assert: evidence => evidence.ok === true
    }]
  });
  files.set('adapter-conformance-receipt.json', Buffer.from(JSON.stringify(receipt)));
  const payloadEntries = [...files]
    .filter(([name]) => name !== 'bundle.manifest.json' && name !== 'bundle.signature')
    .map(([path, bytes]) => ({ path, size: bytes.length, sha256: sha256(bytes) }))
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  manifest.adapterConformance = {
    status: 'attached', path: 'adapter-conformance-receipt.json',
    receiptSha256: receipt.receiptSha256, runId: receipt.runBinding.runId,
    sourceCommitSha: receipt.runBinding.sourceCommitSha,
    adapterId: receipt.adapter.id, adapterVersion: receipt.adapter.version,
    adapterSourceId: receipt.adapterSource.id, adapterSourceSha256: receipt.adapterSource.sha256,
    runnerId: receipt.runner.id, runnerSha256: receipt.runner.sha256,
    evaluatorId: receipt.evaluator.id, evaluatorSha256: receipt.evaluator.sha256,
    probeSuiteId: receipt.probeSuite.id, probeSuiteSha256: receipt.probeSuite.sha256,
    environmentId: receipt.environment.id, environmentSha256: receipt.environment.sha256
  };
  manifest.entries = payloadEntries;
  delete manifest.rootSha256;
  manifest.rootSha256 = sha256(canonicalJson(manifest));
  files.set('bundle.manifest.json', Buffer.from(JSON.stringify(manifest)));
  files.set('bundle.signature', Buffer.from(''));
  const unsigned = writeProofZip([...files].map(([name, data]) => ({ name, data })));
  const signed = signProofBundleArchive(unsigned, { keyId: 'test-key', privateKey: bundle.privateKey });
  const trust = {
    ...bundle.trust,
    adapterConformance: {
      [receipt.adapter.id]: {
        adapterId: receipt.adapter.id, adapterVersion: receipt.adapter.version,
        adapterSourceId: pins.adapterSource.id, adapterSourceSha256: pins.adapterSource.sha256,
        runnerId: pins.runner.id, runnerSha256: pins.runner.sha256,
        evaluatorId: pins.evaluator.id, evaluatorSha256: pins.evaluator.sha256,
        probeSuiteId: pins.probeSuite.id, probeSuiteSha256: pins.probeSuite.sha256,
        environmentId: pins.environment.id, environmentDigest: pins.environment.sha256,
        runId: pins.runBinding.runId, sourceCommitSha: pins.runBinding.sourceCommitSha
      }
    }
  };
  assert.equal(inspectProofBundle(signed.archive, trust).adapterConformance, 'verified');
  assert.throws(() => inspectProofBundle(signed.archive, {
    ...trust,
    adapterConformance: {
      ...trust.adapterConformance,
      [receipt.adapter.id]: { ...trust.adapterConformance[receipt.adapter.id], runnerSha256: '9'.repeat(64) }
    }
  }), /PROOF_ADAPTER_CONFORMANCE_TRUST_PIN_MISMATCH/);
});



test('proof inspector rejects a missing repairEpisodeSha256 even when bundle hashes are recomputed', () => {
  const bundle = makeBundle();
  const files = readSafeZip(bundle.archive);
  const candidate = JSON.parse(files.get('self-repair-candidate.json').toString('utf8'));
  candidate.repairLoop.attempts[0].repairEpisodeId = null;
  candidate.repairLoop.attempts[0].repairEpisodeSha256 = null;
  candidate.repairLoop.attempts[0].episodeJournalStatus = 'not_connected';
  const { proofSha256, ...candidateBody } = candidate;
  candidate.proofSha256 = sha256(canonicalJson(candidateBody));
  const candidateBytes = Buffer.from(JSON.stringify(candidate));
  files.set('self-repair-candidate.json', candidateBytes);

  const manifest = JSON.parse(files.get('bundle.manifest.json').toString('utf8'));
  const candidateEntry = manifest.entries.find(entry => entry.path === 'self-repair-candidate.json');
  candidateEntry.size = candidateBytes.length;
  candidateEntry.sha256 = sha256(candidateBytes);
  delete manifest.rootSha256;
  manifest.rootSha256 = sha256(canonicalJson(manifest));
  files.set('bundle.manifest.json', Buffer.from(JSON.stringify(manifest)));
  files.set('bundle.signature', Buffer.from(''));

  const unsigned = writeProofZip([...files].map(([name, data]) => ({ name, data })));
  const signed = signProofBundleArchive(unsigned, { keyId: 'test-key', privateKey: bundle.privateKey });
  assert.throws(() => inspectProofBundle(signed.archive, bundle.trust), /PROOF_REPAIR_EPISODE_BINDING_REQUIRED/);
});

test('proof inspector distinguishes an untrusted evaluator from invalid bytes', () => {
  const bundle = makeBundle({ trustedEvaluator: false });
  assert.throws(() => inspectProofBundle(bundle.archive, bundle.trust), error => error.verdict === 'UNTRUSTED_EVALUATOR');
});

test('proof inspector rejects a modified payload even when the archive remains valid', () => {
  const bundle = makeBundle();
  const parsed = readSafeZip(bundle.archive);
  parsed.set('self-repair-verification.json', Buffer.from('{}'));
  const mutated = zip([...parsed].map(([name, data]) => ({ name, data })));
  assert.throws(() => inspectProofBundle(mutated, bundle.trust), /PROOF_BUNDLE_PAYLOAD_DIGEST_INVALID/);
});


test('CLI inspection never reports VERIFIED and returns INCOMPLETE (4)', () => {
  const bundle = makeBundle();
  const directory = mkdtempSync(join(tmpdir(), 'nyaninja-proof-cli-'));
  try {
    const archivePath = join(directory, 'proof.zip');
    const trustPath = join(directory, 'trust.json');
    const inspectReceiptPath = join(directory, 'inspect-receipt.json');
    writeFileSync(archivePath, bundle.archive);
    writeFileSync(trustPath, JSON.stringify({ schema: 'nyaninja/trust-config/v1', ...bundle.trust }));
    const script = resolve(dirname(fileURLToPath(import.meta.url)), '../scripts/nyaninja-verify.mjs');
    const result = spawnSync(process.execPath, [script, archivePath, '--trust-config', trustPath, '--phase', 'inspect', '--write-inspect-receipt', inspectReceiptPath, '--json'], { encoding: 'utf8' });
    assert.equal(result.status, 4, result.stderr);
    assert.equal(JSON.parse(result.stdout).verdict, 'INCOMPLETE');
    assert.equal(JSON.parse(result.stdout).integrity, 'verified');
    assert.equal(JSON.parse(result.stdout).replay, 'not_run');
    assert.equal(JSON.parse(readFileSync(inspectReceiptPath, 'utf8')).verifierTrust, 'verified');
    const replayWithoutReceipt = spawnSync(process.execPath, [script, archivePath, '--trust-config', trustPath, '--phase', 'replay', '--json'], { encoding: 'utf8' });
    assert.equal(replayWithoutReceipt.status, 4, replayWithoutReceipt.stderr);
    assert.match(JSON.parse(replayWithoutReceipt.stdout).message, /--inspect-receipt/);
    const originalReceipt = readFileSync(inspectReceiptPath, 'utf8');
    const tamperedReceiptPath = join(directory, 'tampered-inspect-receipt.json');
    const tamperedReceipt = JSON.parse(originalReceipt);
    tamperedReceipt.adapterConformance = 'verified';
    writeFileSync(tamperedReceiptPath, JSON.stringify(tamperedReceipt));
    const replayWithTamperedReceipt = spawnSync(process.execPath, [script, archivePath, '--trust-config', trustPath, '--phase', 'replay', '--inspect-receipt', tamperedReceiptPath, '--json'], { encoding: 'utf8' });
    assert.equal(replayWithTamperedReceipt.status, 4, replayWithTamperedReceipt.stderr);
    assert.match(JSON.parse(replayWithTamperedReceipt.stdout).message, /untrusted, or bound to another root digest/);

    const replayWithReceipt = spawnSync(process.execPath, [script, archivePath, '--trust-config', trustPath, '--phase', 'replay', '--inspect-receipt', inspectReceiptPath, '--json'], { encoding: 'utf8' });
    assert.equal(replayWithReceipt.status, 4, replayWithReceipt.stderr);
    assert.ok(['PROOF_REPLAY_GIT_UNAVAILABLE', 'PROOF_REPLAY_SOURCE_COMMIT_MISMATCH'].includes(JSON.parse(replayWithReceipt.stdout).code));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});


test('explicit unsigned export ignores incomplete signing configuration', () => {
  const bundle = makeBundle();
  const files = readSafeZip(bundle.archive);
  const proof = JSON.parse(files.get('self-repair-candidate.json').toString('utf8'));
  proof.repairEpisodes = JSON.parse(files.get('repair-episodes.json').toString('utf8')).episodes;
  proof.runJournal = JSON.parse(files.get('run-journal.json').toString('utf8'));
  proof.verifierManifest = JSON.parse(files.get('verifier-manifest.json').toString('utf8'));
  const { proofSha256, ...proofBody } = proof;
  proof.proofSha256 = sha256(canonicalJson(proofBody));
  const directory = mkdtempSync(join(tmpdir(), 'nyaninja-proof-unsigned-env-'));
  try {
    const proofPath = join(directory, 'candidate.json');
    const verificationPath = join(directory, 'verification.json');
    const rollbackPath = join(directory, 'rollback.json');
    const bundlePath = join(directory, 'proof.unsigned.zip');
    writeFileSync(proofPath, JSON.stringify(proof));
    writeFileSync(verificationPath, files.get('self-repair-verification.json'));
    writeFileSync(rollbackPath, files.get('self-repair-promotion-rollback.json'));

    const script = resolve(dirname(fileURLToPath(import.meta.url)), '../scripts/create-proof-bundle.mjs');
    const result = spawnSync(process.execPath, [
      script,
      '--proof', proofPath,
      '--verification', verificationPath,
      '--rollback', rollbackPath,
      '--out', bundlePath,
      '--unsigned'
    ], {
      encoding: 'utf8',
      env: {
        ...process.env,
        // A partially configured secret must not override explicit --unsigned.
        NYANINJA_PROOF_SIGNING_PRIVATE_KEY: 'configured-but-key-id-missing',
        NYANINJA_PROOF_SIGNING_KEY_ID: ''
      }
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).status, 'unsigned_bundle_created');
    const archive = readSafeZip(readFileSync(bundlePath));
    const manifest = JSON.parse(archive.get('bundle.manifest.json').toString('utf8'));
    assert.equal(manifest.signature.keyId, 'unsigned-pending-key');
    assert.equal(archive.get('bundle.signature').length, 0);
    assert.throws(() => inspectProofBundle(readFileSync(bundlePath), bundle.trust),
      error => error.verdict === 'UNTRUSTED_SIGNATURE');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
