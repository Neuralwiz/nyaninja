import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createProductGenomeSnapshot, assertProductGenomeSnapshot, appendProductGenomeSnapshot } from '../src/core/product-genome.mjs';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';
import { validateRequirementContract } from '../src/core/requirement-contract.mjs';
import { validateGameRequirementContract } from '../src/core/game-requirement-contract.mjs';
import { createRuntimeTriggeredCaptureBuffer } from '../src/reality/runtime-capture.mjs';
import { appendRuntimeCaptureEvidence } from '../src/reality/runtime-capture-ledger.mjs';
import { createEvidenceLedger } from '../src/core/evidence-ledger.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const missionId = 'mission-genome-1';
const planDigest = 'a'.repeat(64);
const requirementContract = validateRequirementContract({
  objectives: [{
    id: 'responsive-ui', sourceText: 'premium responsive design',
    outcome: 'The application renders clearly on mobile and desktop.', importance: 0.9
  }]
}, 'Build a platform with premium responsive design and robust accounts.');

function profile(schema, fields) {
  const body = { schema, ...fields };
  return { ...body, profileDigest: sha(JSON.stringify(body)) };
}

test('composes requirement, source, experience and verified journal evidence without conflating proof', async () => {
  const projectProfile = profile('nyaninja/project-intelligence/v1', {
    status: 'inspected',
    inventory: { filesSeen: 12, filesAccepted: 12, manifestSha256: 'b'.repeat(64), metadataFilesInspected: 2, metadataBytesInspected: 900, truncated: false },
    manifests: [{ format: 'package-json', path: 'package.json', detail: 'Project manifest' }],
    lockfiles: [], toolchains: [{ kind: 'runtime-engine', value: 'node >=22', source: 'package.json', confidence: 'declared' }],
    dependencies: [{ name: 'framework-x', declaredVersion: '^1.0.0', source: 'package.json', section: 'dependencies' }],
    extensions: [{ extension: '.mjs', count: 4 }]
  });
  const experienceProfile = profile('nyaninja/product-experience-intelligence/v1', {
    status: 'inspected',
    productSurface: { pageCandidates: [{ path: 'index.html', sha256: 'c'.repeat(64), evidence: 'html-or-page-source' }], stylesheetCandidates: [], routeHints: [], visualAssets: [] },
    signals: { headings: 2, mediaQueries: 3, designTokens: 4 },
    interpretation: { sourceEvidenceOnly: true, aestheticQuality: 'not_assessed', runtimeResponsiveness: 'requires_browser_verification', interactionCompleteness: 'requires_browser_interaction_tests', accessibilityConformance: 'requires_semantic_and_keyboard_audit', frameworkAssumption: null, templateAssumption: null }
  });
  const journal = new RunJournal({ runId: 'run-genome-1', missionId, store: memoryJournalStore() });
  await journal.append({ kind: 'tool', name: 'browser.snapshot', status: 'ok', input: { missionId }, output: { url: 'https://example.test' } });
  await journal.append({ kind: 'evidence', name: 'evidence.recorded', status: 'not_run', input: { missionId } });
  const snapshot = await createProductGenomeSnapshot({
    missionId, planDigest, requirementContract, projectProfile, experienceProfile, journals: [journal]
  });
  assert.equal(snapshot.schema, 'nyaninja/product-genome/v1');
  assert.equal(snapshot.projectModel.profileDigest, projectProfile.profileDigest);
  assert.equal(snapshot.experienceModel.profileDigest, experienceProfile.profileDigest);
  assert.equal(snapshot.realityModel.chainIntegrity, 'verified');
  assert.equal(snapshot.realityModel.runtimeObservationCount, 1);
  assert.equal(snapshot.realityModel.evidenceReceiptCount, 1);
  assert.equal(snapshot.realityModel.outcomeVerification, 'not_asserted');
  assert.equal(snapshot.epistemicBoundary.visualQuality, 'not_assessed');
  assert.equal(assertProductGenomeSnapshot(snapshot, { missionId, planDigest }), true);
});

test('projects typed Runtime Capture evidence into Product Genome without promoting not_run to success', async () => {
  const journal = new RunJournal({ runId: 'run-genome-runtime', missionId, store: memoryJournalStore() });
  const buffer = createRuntimeTriggeredCaptureBuffer({
    capacity: 8, preRollMs: 0, postRollMs: 1, maxFrameBytes: 64, maxRetainedBytes: 4096
  });
  const push = (tick, timestampMs, value) => {
    const data = new Uint8ClampedArray(16);
    data.fill(value);
    return buffer.push({
      tick, timestampMs, frame: { width: 2, height: 2, data },
      telemetry: { tick, timestampMs, renderer: { fps: 60 } }
    });
  };
  push(0, 0, 10);
  buffer.trigger({
    id: 'capture-genome-1', code: 'RUNTIME_STUCK', source: 'RuntimeStateGate',
    tick: 0, timestampMs: 0, eventSeq: 1, stateDigest: 'a'.repeat(64)
  });
  const capture = push(1, 1, 20).completed[0];
  const ledger = createEvidenceLedger({ journal });
  const appended = await appendRuntimeCaptureEvidence({
    ledger, runId: journal.runId, projectId: 'project-genome-runtime', missionId, capture
  });
  assert.equal(appended.evidence.status, 'not_run');
  const snapshot = await createProductGenomeSnapshot({
    missionId, planDigest, requirementContract, journals: [journal]
  });
  assert.equal(snapshot.realityModel.runtimeObservationCount, 1);
  assert.equal(snapshot.realityModel.evidenceObservationCount, 1);
  assert.equal(snapshot.realityModel.evidenceObservations[0].subjectType, 'runtime_capture');
  assert.equal(snapshot.realityModel.evidenceObservations[0].artifactDigest, capture.evidenceSha256);
  assert.equal(snapshot.realityModel.evidenceObservations[0].status, 'not_run');
  assert.equal(snapshot.realityModel.passedEvidenceReceiptCount, 0);
  assert.equal(snapshot.epistemicBoundary.runtimeBehavior, 'observed_not_independently_concluded');
  assert.equal(snapshot.epistemicBoundary.unknownAndNotRunCountAsPass, false);
});

test('allows an open product model without assuming missing source or runtime facts', async () => {
  const snapshot = await createProductGenomeSnapshot({ missionId, planDigest, requirementContract });
  assert.equal(snapshot.projectModel.status, 'not_inspected');
  assert.equal(snapshot.experienceModel.status, 'not_inspected');
  assert.equal(snapshot.realityModel.chainIntegrity, 'not_available');
  assert.equal(snapshot.epistemicBoundary.runtimeBehavior, 'not_observed');
  assert.equal(snapshot.epistemicBoundary.requirementConformance, 'not_asserted');
});

test('rejects journals belonging to a different Mission and corrupted receipt chains', async () => {
  const wrong = new RunJournal({ runId: 'run-wrong', missionId: 'other-mission', store: memoryJournalStore() });
  await assert.rejects(() => createProductGenomeSnapshot({ missionId, planDigest, requirementContract, journals: [wrong] }),
    /PRODUCT_GENOME_JOURNAL_INVALID/);
  const corrupt = new RunJournal({ runId: 'run-corrupt', missionId, store: memoryJournalStore() });
  await corrupt.append({ kind: 'tool', name: 'browser.snapshot', status: 'ok' });
  corrupt.entries[0] = { ...corrupt.entries[0], status: 'passed' };
  await assert.rejects(() => createProductGenomeSnapshot({ missionId, planDigest, requirementContract, journals: [corrupt] }),
    /PRODUCT_GENOME_JOURNAL_INTEGRITY_FAILED/);
});

test('rejects tampered profiles, requirements and genome digests', async () => {
  const projectProfile = profile('nyaninja/project-intelligence/v1', { status: 'inspected', inventory: {}, manifests: [], lockfiles: [], toolchains: [], dependencies: [], extensions: [] });
  projectProfile.manifests.push({ path: 'tampered' });
  await assert.rejects(() => createProductGenomeSnapshot({ missionId, planDigest, requirementContract, projectProfile }),
    /PRODUCT_GENOME_PROJECT_PROFILE_INVALID_DIGEST_MISMATCH/);
  const snapshot = await createProductGenomeSnapshot({ missionId, planDigest, requirementContract });
  assert.throws(() => assertProductGenomeSnapshot({ ...snapshot, requirementModel: { changed: true } }, { missionId, planDigest }),
    /PRODUCT_GENOME_DIGEST_INVALID/);
});

test('rejects a genome bound to another Mission plan', async () => {
  const snapshot = await createProductGenomeSnapshot({ missionId, planDigest, requirementContract });
  assert.throws(() => assertProductGenomeSnapshot(snapshot, { missionId, planDigest: 'd'.repeat(64) }),
    /PRODUCT_GENOME_FENCE_MISMATCH/);
});


test('supports the existing open-vocabulary game requirement contract without genre templates', async () => {
  const goal = 'Build a playable game with an original core loop and visual direction.';
  const gameContract = validateGameRequirementContract({
    objectives: [{
      id: 'original-loop', sourceText: 'playable game',
      outcome: 'The core loop is playable and coherent.', importance: 1
    }],
    gameDesign: {
      genre: 'emergent', certainty: 'open',
      coreLoop: 'Explore, discover and adapt.',
      coreLoopEvidence: 'playable game',
      visualDirection: 'Distinctive restrained visual identity',
      constraints: [], forbiddenPatterns: [], readiness: 'ready'
    }
  }, goal);
  const snapshot = await createProductGenomeSnapshot({
    missionId, planDigest, requirementContract: gameContract
  });
  assert.equal(snapshot.requirementModel.schema, 'nyaninja/game-requirement-contract/v1');
  assert.equal(snapshot.requirementModel.gameDesign.genre, 'emergent');
  assert.equal(snapshot.requirementModel.gameDesign.certainty, 'open');
});


test('records only the Product Genome digest in the existing append-only Mission journal', async () => {
  const journal = new RunJournal({ runId: 'run-genome-append', missionId, store: memoryJournalStore() });
  const snapshot = await createProductGenomeSnapshot({ missionId, planDigest, requirementContract });
  const receipt = await appendProductGenomeSnapshot(journal, snapshot, {
    missionId, planDigest, runId: journal.runId
  });
  assert.equal(receipt.name, 'product.genome_snapshot');
  assert.equal(receipt.status, 'recorded');
  assert.equal(receipt.input.genomeDigest, snapshot.genomeDigest);
  assert.equal(receipt.input.projectProfileDigest, null);
  assert.equal(await journal.verify(), true);
});


test('keeps the Product Genome digest stable when its own snapshot and proposal receipts are appended', async () => {
  const journal = new RunJournal({ runId: 'run-genome-self-reference', missionId, store: memoryJournalStore() });
  const first = await createProductGenomeSnapshot({ missionId, planDigest, requirementContract, journals: [journal] });
  const snapshotReceipt = await appendProductGenomeSnapshot(journal, first, {
    missionId, planDigest, runId: journal.runId
  });
  assert.equal(snapshotReceipt.name, 'product.genome_snapshot');
  await journal.append({
    kind: 'event', name: 'adaptive_experiment.proposed', status: 'not_run',
    input: { contractDigest: 'b'.repeat(64), planDigest }
  });
  const second = await createProductGenomeSnapshot({ missionId, planDigest, requirementContract, journals: [journal] });
  assert.equal(second.genomeDigest, first.genomeDigest);
  assert.equal(second.realityModel.receiptCount, 0);
  assert.equal(second.realityModel.runtimeObservationCount, 0);
  assert.equal(second.epistemicBoundary.runtimeBehavior, 'not_observed');
});


test('includes Linux computer observations as product runtime receipts', async () => {
  const journal = new RunJournal({ runId: 'run-genome-linux', missionId, store: memoryJournalStore() });
  await journal.append({
    kind: 'tool', name: 'computer_observe', status: 'ok',
    input: { missionId }, output: { schema: 'nyaninja/linux-computer-observation/v1', digest: 'd'.repeat(64) }
  });
  await journal.append({
    kind: 'tool', name: 'terminal_exec', status: 'ok',
    input: { missionId }, output: { exitCode: 0 }
  });
  const snapshot = await createProductGenomeSnapshot({ missionId, planDigest, requirementContract, journals: [journal] });
  assert.equal(snapshot.realityModel.receiptCount, 2);
  assert.equal(snapshot.realityModel.runtimeObservationCount, 1);
});

test('excludes the proposal tool receipt from its own Product Genome digest', async () => {
  const journal = new RunJournal({ runId: 'run-genome-proposal-tool', missionId, store: memoryJournalStore() });
  const first = await createProductGenomeSnapshot({ missionId, planDigest, requirementContract, journals: [journal] });
  await appendProductGenomeSnapshot(journal, first, { missionId, planDigest, runId: journal.runId });
  await journal.append({
    kind: 'tool', name: 'mission_propose_adaptive_experiment', status: 'ok',
    input: { missionId }, output: { status: 'proposed', executionStatus: 'not_run' }
  });
  await journal.append({
    kind: 'model', name: 'ollama', status: 'completed',
    input: { purpose: 'adaptive experiment proposal' }, output: { textDigest: 'c'.repeat(64) }
  });
  await journal.append({
    kind: 'tool', name: 'subninja_review', status: 'completed',
    input: { missionId }, output: { advisory: true }
  });
  const second = await createProductGenomeSnapshot({ missionId, planDigest, requirementContract, journals: [journal] });
  assert.equal(second.genomeDigest, first.genomeDigest);
  assert.equal(second.realityModel.runtimeObservationCount, 0);
});
