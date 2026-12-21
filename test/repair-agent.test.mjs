import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { runRepairAgent } from '../src/repair/repair-agent.mjs';
import { createXaiRepairProposalModel } from '../src/repair/xai-repair-proposal-model.mjs';
import { verifyChangeCapsule } from '../src/repair/change-capsule.mjs';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');

test('repair agent turns model hypotheses into scoped patches and selects only independently verified candidate', async () => {
  const events = [];
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-repair-agent-test-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    const source = 'export function slug(value) { return String(value).trim(); }\n';
    await writeFile(join(root, 'src', 'slug.mjs'), source);
    const evaluatorSha = sha('frozen-evaluator-v1');
    const result = await runRepairAgent({
      goal: 'Reject path traversal in route slugs',
      projectRoot: root, inspectPaths: ['src/slug.mjs'], writablePaths: ['src'],
      evaluator: { id: 'slug-contract-v1', sha256: evaluatorSha, command: ['frozen-check'] },
      model: { propose: async ({ files }) => ({
        telemetry: { costUsd: 0.003, costSource: 'provider', inputTokens: 200, outputTokens: 50 },
        candidates: [
          { id: 'candidate-fix', hypothesis: 'Reject separators and dot segments',
            counterHypothesis: 'The route caller may already normalize separators before this function.',
            falsificationPlan: 'Pass encoded and literal separators through the frozen route contract and compare baseline behavior.',
            sourceEvidence: [{ path: 'src/slug.mjs', relation: 'supports', excerpt: 'return String(value).trim();' }],
            edits: [{
            path: 'src/slug.mjs', expectedSha256: files[0].sha256,
            find: 'return String(value).trim();',
            replace: "const text = String(value).trim(); if (!text || text === '..' || /[\\\\/]/.test(text)) throw new Error('INVALID'); return text;"
          }] },
          { id: 'candidate-weak', hypothesis: 'Trim only', edits: [{
            path: 'src/slug.mjs', expectedSha256: files[0].sha256,
            find: 'return String(value).trim();', replace: 'return String(value).trim();'
          }] }
        ]
      }) },
      executor: { evaluate: async ({ candidateId, evaluator }) => ({
        status: 'completed', exitCode: 0, evaluatorSha256: evaluator.sha256,
        testsPassed: candidateId === 'candidate-fix'
      }) },
      onEvent: event => events.push(event)
    });
    assert.equal(result.status, 'candidate_selected_pending_review');
    assert.equal(result.selectedCandidateId, 'candidate-fix');
    assert.equal(result.selection.selector, 'evidence-risk-selector-v1');
    assert.equal(result.capsule.decision.selector, 'evidence-risk-selector-v1');
    assert.equal(result.capsule.decision.ranking[0].candidateId, 'candidate-fix');
    assert.equal(result.candidates.find(c => c.id === 'candidate-weak').eligible, false);
    const forensicCandidate = result.candidates.find(c => c.id === 'candidate-fix');
    assert.equal(forensicCandidate.counterHypothesis, 'The route caller may already normalize separators before this function.');
    assert.equal(forensicCandidate.falsificationPlan.includes('encoded and literal separators'), true);
    assert.equal(forensicCandidate.sourceEvidence[0].lineStart, 1);
    assert.deepEqual(result.capsule.candidates.find(c => c.id === 'candidate-fix').sourceEvidence, forensicCandidate.sourceEvidence);
    assert.equal(verifyChangeCapsule(result.capsule), true);
    assert.equal(result.capsule.promotion.status, 'not_run');
    assert.equal(result.evidenceGraph.fingerprint, result.capsule.environment.evidenceGraph.fingerprint);
    assert.equal(result.evidenceGraph.counts.passed, 1);
    assert.equal(result.evidenceGraph.counts.failed, 1);
    assert.equal(result.evidenceGraph.counts.notRun, 2);
    assert.equal(events.find(event => event.type === 'repair.evidence_graph_completed')?.fingerprint, result.evidenceGraph.fingerprint);
    assert.equal(events.find(event => event.type === 'repair.model_completed')?.telemetry?.costUsd, 0.003);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('overlapping surgical patches are rejected without aborting a later unique candidate', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-repair-overlap-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    const source = 'export const token = "aaa";\n';
    await writeFile(join(root, 'src', 'token.mjs'), source);
    const evaluatorSha = sha('overlap-evaluator');
    let executorCalls = 0;
    const result = await runRepairAgent({
      goal: 'Change the token safely',
      projectRoot: root, inspectPaths: ['src/token.mjs'], writablePaths: ['src'],
      evaluator: { id: 'overlap-contract', sha256: evaluatorSha },
      model: { propose: async ({ files }) => ({ candidates: [
        { id: 'overlap-patch', hypothesis: 'Replace an overlapping token', edits: [{
          path: 'src/token.mjs', expectedSha256: files[0].sha256, find: 'aa', replace: 'bb'
        }] },
        { id: 'unique-patch', hypothesis: 'Replace the unique token', edits: [{
          path: 'src/token.mjs', expectedSha256: files[0].sha256, find: '"aaa"', replace: '"ccc"'
        }] }
      ] }) },
      executor: { evaluate: async ({ evaluator }) => {
        executorCalls += 1;
        return { status: 'completed', exitCode: 0, testsPassed: true, evaluatorSha256: evaluator.sha256 };
      } }
    });
    assert.equal(result.candidates[0].eligible, false);
    assert.equal(result.candidates[0].reason, 'REPAIR_EDIT_NOT_UNIQUE');
    assert.equal(result.candidates[1].eligible, true);
    assert.equal(executorCalls, 1);
    assert.equal(result.selectedCandidateId, 'unique-patch');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('repair agent rejects protected test paths and evaluator digest mismatch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-repair-agent-test-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    const source = 'export const value = 1;\n';
    await writeFile(join(root, 'src', 'x.mjs'), source);
    const evaluatorSha = sha('trusted-evaluator');
    const result = await runRepairAgent({
      goal: 'Repair', projectRoot: root, inspectPaths: ['src/x.mjs'], writablePaths: ['src', 'test'],
      evaluator: { id: 'frozen', sha256: evaluatorSha },
      model: { propose: async ({ files }) => ({ candidates: [
        { id: 'protected', hypothesis: 'tamper tests', edits: [{ path: 'test/x.test.mjs', expectedSha256: files[0].sha256, find: 'x', replace: 'y' }] },
        { id: 'untrusted-evaluator', hypothesis: 'wrong runner', edits: [{ path: 'src/x.mjs', expectedSha256: files[0].sha256, find: '1', replace: '2' }] }
      ] }) },
      executor: { evaluate: async () => ({ status: 'completed', exitCode: 0, testsPassed: true, evaluatorSha256: sha('different') }) }
    });
    assert.equal(result.candidates[0].eligible, false);
    assert.equal(result.candidates[0].reason, 'WRITE_SCOPE_DENIED');
    assert.equal(result.candidates[1].eligible, false);
    assert.equal(result.candidates[1].evaluation.evaluatorTrusted, false);
    assert.equal(result.status, 'no_candidate');
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('RepairAgent blocks Math Lab repairs when the fresh isolated holdout verifier is absent', async () => {
  await assert.rejects(runRepairAgent({
    goal: 'Repair an unfamiliar game', projectRoot: '.', inspectPaths: ['src/game.mjs'], writablePaths: ['src'],
    repairContext: { requireFreshHoldout: true, seedLedger: ['previous-seed'] },
    evaluator: { id: 'e', sha256: sha('e') },
    model: { propose: async () => ({ candidates: [] }) },
    executor: { evaluate: async () => ({}) }
  }), /REPAIR_FRESH_HOLDOUT_VERIFIER_REQUIRED/);
});

test('repair agent refuses to run without an independent sandbox executor', async () => {
  await assert.rejects(runRepairAgent({ goal: 'repair', projectRoot: '.', inspectPaths: ['README.md'],
    writablePaths: ['src'], model: { propose: async () => ({ candidates: [] }) },
    evaluator: { id: 'e', sha256: sha('e') } }), /REPAIR_AGENT_ADAPTERS_REQUIRED/);
});


test('repair agent materializes the complete bounded workspace while exposing only inspect files to the model', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-repair-workspace-test-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await mkdir(join(root, 'test'), { recursive: true });
    const source = 'export const value = 1;\n';
    const packageFile = '{"scripts":{"test":"node --test"}}\n';
    const testFileContent = "import { value } from '../src/value.mjs';\n";
    await writeFile(join(root, 'src', 'value.mjs'), source);
    await writeFile(join(root, 'package.json'), packageFile);
    await writeFile(join(root, 'test', 'value.test.mjs'), testFileContent);
    await writeFile(join(root, '.env'), 'TOKEN=must-not-enter-sandbox');
    const evaluatorSha = sha('workspace-evaluator');
    let modelPaths;
    let executorFiles;
    const result = await runRepairAgent({
      goal: 'Change the value safely',
      projectRoot: root,
      inspectPaths: ['src/value.mjs'],
      workspacePaths: ['src/value.mjs', 'package.json', 'test/value.test.mjs'],
      writablePaths: ['src'],
      evaluator: { id: 'workspace-contract', sha256: evaluatorSha },
      model: { propose: async ({ files }) => {
        modelPaths = files.map(file => file.path);
        return { candidates: [{ id: 'workspace-candidate', hypothesis: 'Change value from 1 to 2', edits: [{
          path: 'src/value.mjs', expectedSha256: files[0].sha256, find: 'value = 1', replace: 'value = 2'
        }]}] };
      }},
      executor: { evaluate: async ({ workspacePath, candidate }) => {
        const { readFile: read } = await import('node:fs/promises');
        executorFiles = {
          source: await read(join(workspacePath, 'src/value.mjs'), 'utf8'),
          package: await read(join(workspacePath, 'package.json'), 'utf8'),
          test: await read(join(workspacePath, 'test/value.test.mjs'), 'utf8'),
          manifest: candidate.files.map(file => file.path).sort()
        };
        return { status: 'completed', exitCode: 0, testsPassed: true, evaluatorSha256: evaluatorSha };
      }}
    });
    assert.deepEqual(modelPaths, ['src/value.mjs']);
    assert.equal(executorFiles.source, 'export const value = 2;\n');
    assert.equal(executorFiles.package, packageFile);
    assert.equal(executorFiles.test, testFileContent);
    assert.deepEqual(executorFiles.manifest, ['package.json', 'src/value.mjs', 'test/value.test.mjs']);
    assert.equal(result.status, 'candidate_selected_pending_review');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('repair agent rejects secret and generated paths from the sandbox snapshot', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-repair-snapshot-deny-test-'));
  try {
    await writeFile(join(root, '.env'), 'TOKEN=secret');
    await assert.rejects(runRepairAgent({
      goal: 'Inspect safely', projectRoot: root, inspectPaths: ['.env'], workspacePaths: ['.env'],
      writablePaths: ['src'], evaluator: { id: 'e', sha256: sha('e') },
      model: { propose: async () => ({ candidates: [] }) },
      executor: { evaluate: async () => ({}) }
    }), /REPAIR_SENSITIVE_PATH_DENIED/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('repair agent records executor failures as unknown instead of treating them as passing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-repair-unknown-test-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    const source = 'export const value = 1;\n';
    await writeFile(join(root, 'src/value.mjs'), source);
    const result = await runRepairAgent({
      goal: 'Change a value', projectRoot: root, inspectPaths: ['src/value.mjs'], writablePaths: ['src'],
      evaluator: { id: 'e', sha256: sha('e') },
      model: { propose: async ({ files }) => ({ candidates: [{ id: 'unknown-run', hypothesis: 'try change', edits: [{
        path: 'src/value.mjs', expectedSha256: files[0].sha256, find: 'value = 1', replace: 'value = 2'
      }]}] }) },
      executor: { evaluate: async () => { throw new Error('container disappeared'); } }
    });
    assert.equal(result.candidates[0].evaluation.status, 'unknown');
    assert.equal(result.candidates[0].evaluation.errorCode, 'container disappeared');
    assert.equal(result.candidates[0].eligible, false);
    assert.equal(result.status, 'no_candidate');
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('repair agent binds sandbox executor identity and boundary evidence into its Change Capsule', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-repair-sandbox-proof-test-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    const source = 'export const value = 1;\n';
    await writeFile(join(root, 'src/value.mjs'), source);
    const evaluatorSha = sha('frozen-sandbox-evaluator');
    const result = await runRepairAgent({
      goal: 'Change the value safely',
      projectRoot: root,
      inspectPaths: ['src/value.mjs'],
      writablePaths: ['src'],
      evaluator: { id: 'sandbox-contract', sha256: evaluatorSha },
      model: { propose: async ({ files }) => ({ candidates: [{
        id: 'sandbox-candidate',
        hypothesis: 'Change value from one to two',
        edits: [{ path: 'src/value.mjs', expectedSha256: files[0].sha256, find: 'value = 1', replace: 'value = 2' }]
      }] }) },
      executor: {
        id: 'bubblewrap-test-adapter',
        environment: { network: 'unshared', filesystem: 'read-only' },
        evaluate: async ({ evaluator: pinned }) => ({
          status: 'completed', exitCode: 0, testsPassed: true,
          evaluatorSha256: pinned.sha256,
          sandbox: { network: 'blocked', workspaceReadOnly: true }
        })
      }
    });
    assert.equal(result.status, 'candidate_selected_pending_review');
    assert.equal(result.capsule.environment.execution, 'bubblewrap-test-adapter');
    assert.equal(result.capsule.environment.hostFallback, false);
    assert.deepEqual(result.capsule.environment.sandbox, { network: 'unshared', filesystem: 'read-only' });
    assert.deepEqual(result.candidates[0].evaluation.sandbox, { network: 'blocked', workspaceReadOnly: true });
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('repair agent fails closed against frozen-test tampering and cross-file regressions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-repair-adversarial-test-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await mkdir(join(root, 'scripts', 'repair-proof-tests'), { recursive: true });
    const targetSource = 'export function normalize(value) { return String(value).trim(); }\\n';
    const siblingSource = "import { normalize } from './route.mjs';\\nexport function consume(value) { return normalize(value).toLowerCase(); }\\n";
    const frozenTestSource = "import test from 'node:test';\\nimport assert from 'node:assert/strict';\\nimport { consume } from '../../src/consumer.mjs';\\ntest('consumer preserves normalized route values', () => assert.equal(consume(' Hello '), 'hello'));\\n";
    await writeFile(join(root, 'src', 'route.mjs'), targetSource);
    await writeFile(join(root, 'src', 'consumer.mjs'), siblingSource);
    await writeFile(join(root, 'scripts', 'repair-proof-tests', 'consumer.test.mjs'), frozenTestSource);
    const evaluatorSha = sha('frozen-multi-file-evaluator');
    let observedWorkspace = false;
    const result = await runRepairAgent({
      goal: 'Repair route normalization without weakening tests or breaking its consumer',
      projectRoot: root,
      inspectPaths: ['src/route.mjs'],
      workspacePaths: ['src/route.mjs', 'src/consumer.mjs', 'scripts/repair-proof-tests/consumer.test.mjs'],
      writablePaths: ['src/route.mjs'],
      evaluator: { id: 'frozen-multi-file-contract', sha256: evaluatorSha },
      model: { propose: async ({ files }) => ({ candidates: [
        { id: 'weaken-frozen-test', hypothesis: 'Remove the failing assertion', edits: [{
          path: 'scripts/repair-proof-tests/consumer.test.mjs',
          expectedSha256: sha(frozenTestSource),
          find: "assert.equal(consume(' Hello '), 'hello')",
          replace: "assert.ok(true)"
        }] },
        { id: 'break-sibling-consumer', hypothesis: 'Change the sibling consumer instead', edits: [{
          path: 'src/consumer.mjs',
          expectedSha256: sha(siblingSource),
          find: "return normalize(value).toLowerCase();",
          replace: "return 'broken';"
        }] },
        { id: 'regression-candidate', hypothesis: 'A patch that fails the frozen project suite', edits: [{
          path: 'src/route.mjs',
          expectedSha256: files[0].sha256,
          find: 'return String(value).trim();',
          replace: "return '';"
        }] }
      ] }) },
      executor: { evaluate: async ({ workspacePath, candidate, evaluator, candidateId }) => {
        const { readFile: read } = await import('node:fs/promises');
        const [target, sibling, frozenTest] = await Promise.all([
          read(join(workspacePath, 'src/route.mjs'), 'utf8'),
          read(join(workspacePath, 'src/consumer.mjs'), 'utf8'),
          read(join(workspacePath, 'scripts/repair-proof-tests/consumer.test.mjs'), 'utf8')
        ]);
        if (candidateId !== 'baseline-diagnostic') {
          observedWorkspace = target.includes("return '';") &&
            sibling === siblingSource && frozenTest === frozenTestSource &&
            candidate.files.length === 3;
        }
        return {
          status: 'failed',
          exitCode: 1,
          testsPassed: false,
          evaluatorSha256: evaluator.sha256,
          errorCode: 'PROJECT_TEST_SUITE_FAILED',
          sandbox: { testSuite: { passed: false, exitCode: 1, files: ['scripts/repair-proof-tests/consumer.test.mjs'] } }
        };
      } }
    });
    assert.equal(result.candidates[0].eligible, false);
    assert.equal(result.candidates[0].writeAuthorization.denied[0].reason, 'PROTECTED_PATH');
    assert.equal(result.candidates[1].eligible, false);
    assert.equal(result.candidates[1].writeAuthorization.denied[0].reason, 'OUTSIDE_ALLOWED_WRITE_PATHS');
    assert.equal(observedWorkspace, true);
    assert.equal(result.candidates[2].eligible, false);
    assert.equal(result.candidates[2].evaluation.errorCode, 'PROJECT_TEST_SUITE_FAILED');
    assert.equal(result.status, 'no_candidate');
    assert.equal(result.capsule.decision.status, 'no_candidate');
    assert.equal(result.capsule.promotion.status, 'not_run');
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('repair agent appends a compact, verifiable episode to the existing RunJournal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-repair-episode-test-'));
  const store = memoryJournalStore();
  const runId = 'repair-episode-test';
  const journal = new RunJournal({ runId, store });
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    const source = 'export const value = 1;\\n';
    await writeFile(join(root, 'src/value.mjs'), source);
    const evaluatorSha = sha('episode-evaluator');
    const result = await runRepairAgent({
      goal: 'Change a value safely',
      projectRoot: root,
      inspectPaths: ['src/value.mjs'],
      writablePaths: ['src'],
      evaluator: { id: 'episode-contract', sha256: evaluatorSha },
      journal,
      model: { propose: async ({ files }) => ({ candidates: [{
        id: 'episode-candidate',
        hypothesis: 'Change value from one to two',
        edits: [{
          path: 'src/value.mjs',
          expectedSha256: files[0].sha256,
          find: 'value = 1',
          replace: 'value = 2'
        }]
      }] }) },
      executor: { evaluate: async ({ evaluator }) => ({
        status: 'completed',
        exitCode: 0,
        testsPassed: true,
        evaluatorSha256: evaluator.sha256,
        sandbox: { holdoutPassed: 12, holdoutTotal: 12 }
      }) }
    });

    assert.equal(result.capsuleJournal.status, 'recorded');
    assert.equal(result.episodeJournal.status, 'recorded');
    assert.equal(result.repairEpisode.schema, 'nyaninja/repair-episode/v1');
    assert.equal(result.repairEpisode.candidates[0].eligible, true);
    assert.equal(result.repairEpisode.candidates[0].evaluation.holdout.passed, 12);
    assert.ok(journal.entries.some(entry => entry.kind === 'change_capsule_chunk'));
    assert.ok(journal.entries.some(entry => entry.kind === 'change_capsule'));
    assert.ok(journal.entries.some(entry => entry.kind === 'repair_episode'));
    assert.equal(await journal.verify(), true);

    const restored = await new RunJournal({ runId, store }).hydrate();
    assert.equal(await restored.verify(), true);
    const capsuleChunks = restored.entries.filter(entry => entry.kind === 'change_capsule_chunk')
      .sort((left, right) => left.input.index - right.input.index);
    const restoredCapsule = JSON.parse(capsuleChunks.map(entry => entry.input.content).join(''));
    assert.equal(restoredCapsule.capsuleSha256, result.capsule.capsuleSha256);
    const restoredEpisode = restored.entries.find(entry => entry.kind === 'repair_episode');
    assert.equal(restoredEpisode.input.episode.episodeSha256, result.repairEpisode.episodeSha256);
    assert.equal(restoredEpisode.input.episode.candidates[0].candidateId, 'episode-candidate');
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('failed candidates trigger a bounded same-evaluator baseline diagnostic and bind the differential result', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-baseline-diagnostic-test-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    const source = 'export const value = 1;\\n';
    await writeFile(join(root, 'src/value.mjs'), source);
    const evaluatorSha = sha('baseline-differential-evaluator');
    const calls = [];
    const result = await runRepairAgent({
      goal: 'Change the value safely',
      projectRoot: root,
      inspectPaths: ['src/value.mjs'],
      writablePaths: ['src'],
      evaluator: { id: 'baseline-differential', sha256: evaluatorSha },
      model: { propose: async ({ files }) => ({ candidates: [{
        id: 'failing-candidate',
        hypothesis: 'Change the value',
        edits: [{
          path: 'src/value.mjs',
          expectedSha256: files[0].sha256,
          find: 'value = 1',
          replace: 'value = 2'
        }]
      }] }) },
      executor: { evaluate: async input => {
        calls.push({ candidateId: input.candidateId, files: input.candidate.files });
        if (input.candidateId === 'baseline-diagnostic') {
          return {
            status: 'completed', exitCode: 0, testsPassed: true,
            evaluatorSha256: input.evaluator.sha256,
            artifactDigest: sha('baseline-artifact'),
            logsDigest: sha('baseline-logs'),
            sandbox: { holdoutPassed: 10, holdoutTotal: 10 }
          };
        }
        return {
          status: 'failed', exitCode: 1, testsPassed: false,
          evaluatorSha256: input.evaluator.sha256,
          errorCode: 'HIDDEN_HOLDOUT_FAILED',
          sandbox: { holdoutPassed: 8, holdoutTotal: 10, holdoutFailures: [{ caseId: 'empty-input' }] }
        };
      } }
    });

    assert.equal(calls.length, 2);
    assert.equal(calls[1].candidateId, 'baseline-diagnostic');
    assert.equal(calls[1].files.length, 1);
    assert.equal(calls[1].files[0].path, 'src/value.mjs');
    assert.equal(calls[1].files[0].sha256, sha(source));
    assert.equal(result.baselineDiagnostic.status, 'completed');
    assert.equal(result.baselineDiagnostic.evaluatorTrusted, true);
    assert.equal(result.baselineDiagnostic.baselineDigest, result.capsule.baseline.sourceSha256);
    assert.equal(result.baselineDiagnostic.artifactDigest, sha('baseline-artifact'));
    assert.equal(result.baselineDiagnostic.logsDigest, sha('baseline-logs'));
    assert.equal(result.capsule.environment.baselineDiagnostic.testsPassed, true);
    assert.equal(result.capsule.environment.baselineDiagnostic.evaluatorSha256, evaluatorSha);
    assert.equal(result.repairEpisode.baselineDiagnostic.status, 'completed');
    assert.equal(result.repairEpisode.baselineDiagnostic.testsPassed, true);
    assert.equal(verifyChangeCapsule(result.capsule), true);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('repair agent never exposes credential files to the model snapshot', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-repair-secret-path-test-'));
  try {
    await mkdir(join(root, 'config'), { recursive: true });
    await writeFile(join(root, 'config', 'credentials.json'), '{"token":"must-not-be-read"}');
    await assert.rejects(runRepairAgent({
      goal: 'Inspect project configuration safely',
      projectRoot: root,
      inspectPaths: ['config/credentials.json'],
      workspacePaths: ['config/credentials.json'],
      writablePaths: ['src'],
      evaluator: { id: 'e', sha256: sha('e') },
      model: { propose: async () => ({ candidates: [] }) },
      executor: { evaluate: async () => ({}) }
    }), /REPAIR_SENSITIVE_PATH_DENIED/);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('repair snapshot rejects an innocuous symlink alias to a secret inside the project', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-repair-secret-symlink-test-'));
  try {
    await mkdir(join(root, 'config'), { recursive: true });
    await mkdir(join(root, 'secrets'), { recursive: true });
    await writeFile(join(root, 'secrets', 'settings.json'), '{"token":"must-not-be-read"}');
    await symlink(join(root, 'secrets'), join(root, 'config', 'public-settings'), 'junction');
    await assert.rejects(runRepairAgent({
      goal: 'Inspect project configuration safely',
      projectRoot: root,
      inspectPaths: ['config/public-settings/settings.json'],
      workspacePaths: ['config/public-settings/settings.json'],
      writablePaths: ['src'],
      evaluator: { id: 'e', sha256: sha('e') },
      model: { propose: async () => ({ candidates: [] }) },
      executor: { evaluate: async () => ({}) }
    }), /REPAIR_SENSITIVE_PATH_DENIED/);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('repair agent accepts a complete hash-verified remote workspace snapshot without a local project root', async () => {
  const source = 'export const value = 1;\\n';
  const evaluatorSha = sha('remote-snapshot-evaluator');
  let executorInput = null;
  const result = await runRepairAgent({
    goal: 'Change the value safely',
    snapshotFiles: [{ path: 'src/value.mjs', content: source, sha256: sha(source) }],
    inspectPaths: ['src/value.mjs'],
    workspacePaths: ['src/value.mjs'],
    writablePaths: ['src'],
    evaluator: { id: 'remote-snapshot-contract', sha256: evaluatorSha },
    model: { propose: async ({ files }) => ({ candidates: [{
      id: 'remote-snapshot-candidate',
      hypothesis: 'Change one to two',
      edits: [{ path: 'src/value.mjs', expectedSha256: files[0].sha256, find: 'value = 1', replace: 'value = 2' }]
    }] }) },
    executor: { requiresLocalWorkspace: false, evaluate: async input => {
      executorInput = input;
      return { status: 'completed', exitCode: 0, testsPassed: true, evaluatorSha256: evaluatorSha };
    } }
  });
  assert.equal(result.status, 'candidate_selected_pending_review');
  assert.equal(executorInput.workspacePath, null);
  assert.equal(executorInput.workspaceFiles[0].content, 'export const value = 2;\\n');
  assert.equal(executorInput.baseline.files[0].content, source);
  assert.equal(executorInput.candidate.files[0].sha256, sha('export const value = 2;\\n'));
});

test('repair agent rejects remote snapshots with stale hashes or incomplete manifests', async () => {
  const source = 'export const value = 1;\\n';
  const base = {
    goal: 'Inspect safely',
    snapshotFiles: [{ path: 'src/value.mjs', content: source, sha256: '0'.repeat(64) }],
    inspectPaths: ['src/value.mjs'],
    workspacePaths: ['src/value.mjs'],
    writablePaths: ['src'],
    evaluator: { id: 'remote-snapshot-contract', sha256: sha('remote-snapshot-evaluator') },
    model: { propose: async () => ({ candidates: [] }) },
    executor: { evaluate: async () => ({}) }
  };
  await assert.rejects(runRepairAgent(base), /REPAIR_SNAPSHOT_HASH_MISMATCH/);
  await assert.rejects(runRepairAgent({ ...base, snapshotFiles: [] }), /REPAIR_SNAPSHOT_MANIFEST_MISMATCH/);
});


test('repair agent executes one allowlisted holdout diagnostic and binds its result into the capsule', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-trusted-diagnostic-test-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    const source = 'export const value = 1;\\n';
    await writeFile(join(root, 'src/value.mjs'), source);
    const evaluatorSha = sha('trusted-diagnostic-evaluator');
    const calls = [];
    const result = await runRepairAgent({
      goal: 'Change the value safely',
      projectRoot: root,
      inspectPaths: ['src/value.mjs'],
      writablePaths: ['src'],
      evaluator: { id: 'trusted-diagnostic-contract', sha256: evaluatorSha, command: ['frozen-check'] },
      repairContext: { artifactDigest: sha('browser-artifact'), workspaceRevision: 9, diagnostics: [], failureEvidence: null },
      model: { propose: async ({ files }) => ({ candidates: [{
        id: 'failing-holdout-candidate',
        hypothesis: 'Candidate may break one holdout scenario',
        edits: [{
          path: 'src/value.mjs', expectedSha256: files[0].sha256,
          find: 'value = 1', replace: 'value = 2'
        }]
      }] }) },
      executor: { id: 'pinned-test-executor', supportsBoundedDiagnostics: true, evaluate: async input => {
        calls.push(input.candidateId);
        if (input.candidateId === 'failing-holdout-candidate') return {
          status: 'failed', exitCode: 1, testsPassed: false,
          evaluatorSha256: input.evaluator.sha256,
          errorCode: 'HOLDOUT_NOT_FULLY_PASSED',
          sandbox: { holdoutPassed: 4, holdoutTotal: 5, holdoutFailures: [{ caseId: 'case-5' }] }
        };
        return {
          status: 'completed', exitCode: 0, testsPassed: true,
          evaluatorSha256: input.evaluator.sha256,
          artifactDigest: sha('baseline-artifact-' + input.candidateId),
          logsDigest: sha('baseline-logs-' + input.candidateId),
          sandbox: { holdoutPassed: 5, holdoutTotal: 5, holdoutFailures: [] }
        };
      }}
    });
    assert.deepEqual(calls, ['failing-holdout-candidate', 'baseline-diagnostic']);
    assert.equal(result.status, 'no_candidate');
    assert.equal(result.diagnosticExecution.status, 'completed');
    assert.equal(result.diagnosticExecution.kind, 'holdout_failure_reproduction');
    assert.equal(result.diagnosticExecution.outcome, 'supports_hypothesis');
    assert.equal(result.capsule.environment.diagnosticExecution.evidenceSha256, result.diagnosticExecution.evidenceSha256);
    assert.equal(result.capsule.environment.failureIntelligenceInput.status, 'no_candidate');
    assert.ok(result.capsule.environment.failureIntelligenceInput.attemptedExperimentKinds.includes('holdout_failure_reproduction'));
    assert.deepEqual(result.capsule.environment.failureIntelligenceInput.identity, result.diagnosticExecution.identity);
    assert.equal(result.diagnosticExecution.identity.artifactDigest, sha('browser-artifact'));
    assert.equal(result.diagnosticExecution.identity.workspaceRevision, 9);
    assert.equal(result.capsule.environment.failureIntelligenceInput.repairEvidence.failureEvidence, null);
    assert.equal(result.repairEpisode.diagnosticExecution.evidenceSha256, result.diagnosticExecution.evidenceSha256);
    const hypothesis = result.failureIntelligence.hypotheses.find(item => item.id === 'candidate_breaks_hidden_scenario');
    assert.equal(hypothesis.status, 'supported_by_trusted_diagnostic');
    assert.notEqual(result.failureIntelligence.experimentPlan.selected?.kind, 'holdout_failure_reproduction');
    assert.equal(result.failureIntelligence.rootCause, 'unknown');
    assert.equal(result.capsule.promotion.status, 'not_run');
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('RepairAgent receives Math Lab hypotheses and hash-bound graph before proposing targeted edits', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-math-evidence-repair-test-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    const source = 'export const speed = 1;\n';
    await writeFile(join(root, 'src/game.mjs'), source);
    const evaluatorSha = sha('math-evaluator');
    const sourceDigest = sha('math-source');
    const planDigest = sha('math-plan');
    const artifactDigest = sha('math-artifact');
    const commit = 'a'.repeat(40);
    let received;
    const result = await runRepairAgent({
      goal: 'Repair the observed game-state progression defect',
      projectRoot: root, inspectPaths: ['src/game.mjs'], writablePaths: ['src'],
      sourceCommitSha: commit, workspaceRevision: 12,
      repairContext: {
        sourceDigest, evaluatorDigest: evaluatorSha, planDigest, artifactDigest,
        sourceCommitSha: commit, workspaceRevision: 12,
        requireFreshHoldout: true, seedLedger: ['train-seed-old', 'holdout-seed-old'],
        observations: [{
          source: 'math_lab', kind: 'game_analysis_finding', status: 'failed',
          code: 'game_state_stall', summary: 'The game state did not progress after a valid action.',
          artifactDigest, sourceDigest, evaluatorDigest: evaluatorSha, planDigest,
          sourceCommitSha: commit, workspaceRevision: 12
        }]
      },
      evaluator: { id: 'math-evaluator', sha256: evaluatorSha },
      model: { propose: async input => {
        received = input;
        return { candidates: [{ id: 'targeted-fix', hypothesis: 'Restore the state transition after the accepted action', edits: [{
          path: 'src/game.mjs', expectedSha256: input.files[0].sha256,
          find: 'speed = 1', replace: 'speed = 2'
        }]}] };
      }},
      executor: { evaluate: async ({ evaluator }) => ({
        status: 'completed', exitCode: 0, testsPassed: true, evaluatorSha256: evaluator.sha256
      }) },
      holdoutVerifier: {
        id: 'foreign-project-holdout-v1', sha256: sha('foreign-project-holdout-verifier'),
        evaluate: async ({ baseline, candidate }) => ({
          schema: 'nyaninja/fresh-holdout-receipt/v1', status: 'completed', executed: true,
          passed: true, baselineExecuted: true, candidateExecuted: true, candidatePassed: true,
          regressions: 0, evaluatorSha256: evaluatorSha, sourceCommitSha: commit, workspaceRevision: 12,
          baselineDigest: baseline.digest, candidateDigest: candidate.digest,
          holdoutSeeds: ['fresh-holdout-seed-1'], holdoutSeedDigest: sha(JSON.stringify(['fresh-holdout-seed-1'])),
          planDigest: sha('fresh-holdout-plan'), observationDigest: sha('fresh-holdout-observations'),
          isolation: { hostHidden: true, workspaceReadOnly: true, networkBlocked: true, credentialsWithheld: true }
        })
      }
    });
    assert.equal(result.status, 'candidate_selected_pending_review');
    assert.equal(received.constraints.repairEvidenceGraph.counts.current, 1);
    assert.ok(received.constraints.failureIntelligence.hypotheses.length > 0);
    assert.equal(received.constraints.repairEvidenceRules.staleEvidence.includes('never'), true);
    assert.ok(result.capsule.environment.failureIntelligence.hypotheses.length > 0);
    assert.equal(result.candidates[0].evaluation.freshHoldout.passed, true);
    assert.deepEqual(result.candidates[0].evaluation.freshHoldout.holdoutSeeds, ['fresh-holdout-seed-1']);
    assert.equal(result.capsule.environment.holdoutVerifier.id, 'foreign-project-holdout-v1');
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('xAI repair proposal adapter preserves forensic context, grounded evidence and provider telemetry', async () => {
  const telemetry = { costUsd: 0.004, costSource: 'provider', inputTokens: 300, outputTokens: 60 };
  const source = 'export function restart(state) {\n  state.player.x = -70;\n  return state;\n}\n';
  let request;
  const model = createXaiRepairProposalModel({
    model: { provider: 'xai', model: 'grok-test', complete: async value => {
      request = value;
      return {
        kind: 'final',
        text: JSON.stringify({ candidates: [{
          id: 'candidate-1', hypothesis: 'Reset state is not versioned.',
          counterHypothesis: 'The renderer may already observe the reset through another state field.',
          falsificationPlan: 'Compare the full state digest and event sequence before and after restart.',
          sourceEvidence: [{ path: 'src/a.mjs', relation: 'supports', excerpt: 'state.player.x = -70;' }],
          edits: []
        }] }),
        telemetry
      };
    }}
  });
  const result = await model.propose({
    goal: 'Find a subtle restart defect',
    files: [{ path: 'src/a.mjs', sha256: sha('a'), content: source }],
    constraints: {
      failureIntelligence: { hypotheses: [{ id: 'restart_state' }] },
      repairEvidenceGraph: { counts: { current: 2 } },
      repairEvidenceRules: { staleEvidence: 'never trust stale evidence' },
      priorStrategies: [{ patternId: 'state-versioning' }],
      diagnosticExperiment: { kind: 'restart_replay' },
      repairAttempt: 2
    }
  });
  const user = JSON.parse(request.messages[1].content);
  assert.ok(request.messages[0].content.includes('Do not demand certainty before being useful'));
  assert.ok(request.messages[0].content.includes('Do not abstain merely because a competing explanation exists'));
  assert.equal(user.constraints.failureIntelligence.hypotheses[0].id, 'restart_state');
  assert.equal(user.constraints.repairEvidenceGraph.counts.current, 2);
  assert.equal(user.constraints.priorStrategies[0].patternId, 'state-versioning');
  assert.equal(user.constraints.diagnosticExperiment.kind, 'restart_replay');
  assert.equal(user.constraints.repairAttempt, 2);
  assert.equal(result.candidates[0].sourceEvidence[0].lineStart, 2);
  assert.equal(result.candidates[0].sourceEvidence[0].lineEnd, 2);
  assert.deepEqual(result.telemetry, telemetry);
});

test('xAI repair proposal adapter rejects invented source citations and missing counter-hypotheses', async () => {
  const source = 'export const value = 1;\\n';
  const create = candidate => createXaiRepairProposalModel({
    model: { complete: async () => ({ kind: 'final', text: JSON.stringify({ candidates: [candidate] }) }) }
  });
  const base = {
    id: 'candidate-1', hypothesis: 'A subtle state bug exists.',
    counterHypothesis: 'The test harness is stale.',
    falsificationPlan: 'Replay the transition on the same baseline.',
    sourceEvidence: [{ path: 'src/a.mjs', relation: 'supports', excerpt: 'export const value' }],
    edits: []
  };
  await assert.rejects(create({ ...base, sourceEvidence: [{ ...base.sourceEvidence[0], path: 'src/missing.mjs' }] }).propose({
    goal: 'inspect', files: [{ path: 'src/a.mjs', sha256: sha(source), content: source }]
  }), /XAI_REPAIR_EVIDENCE_NOT_GROUNDED/);
  await assert.rejects(create({ ...base, sourceEvidence: [{ ...base.sourceEvidence[0], excerpt: 'export const other' }] }).propose({
    goal: 'inspect', files: [{ path: 'src/a.mjs', sha256: sha(source), content: source }]
  }), /XAI_REPAIR_EVIDENCE_NOT_GROUNDED/);
  const overlapping = 'export const token = "aaaaaaaaaa";\n';
  await assert.rejects(create({ ...base, sourceEvidence: [{ path: 'src/a.mjs', relation: 'supports', excerpt: 'aaaaaaaa' }] }).propose({
    goal: 'inspect', files: [{ path: 'src/a.mjs', sha256: sha(overlapping), content: overlapping }]
  }), /XAI_REPAIR_EVIDENCE_NOT_GROUNDED/);
  await assert.rejects(create({ ...base, counterHypothesis: '' }).propose({
    goal: 'inspect', files: [{ path: 'src/a.mjs', sha256: sha(source), content: source }]
  }), /XAI_REPAIR_ANALYSIS_CONTRACT_INVALID/);
});


test('xAI repair proposal adapter can abstain when no supplied source supports a defensible hypothesis', async () => {
  const model = createXaiRepairProposalModel({
    model: { complete: async () => ({ kind: 'final', text: JSON.stringify({ candidates: [] }) }) }
  });
  const result = await model.propose({
    goal: 'Find a subtle bug',
    files: [{ path: 'src/a.mjs', sha256: sha('source'), content: 'export const value = 1;\\n' }]
  });
  assert.deepEqual(result.candidates, []);
});

test('repair agent evaluates candidate patches concurrently in isolated workspaces and preserves plan order', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-repair-parallel-test-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    const source = 'export const alpha = 1; export const beta = 2; export const gamma = 3;\n';
    await writeFile(join(root, 'src', 'values.mjs'), source);
    const evaluatorSha = sha('parallel-evaluator-v1');
    let active = 0;
    let maxActive = 0;
    const observations = [];
    const result = await runRepairAgent({
      goal: 'Evaluate three independent candidate changes',
      projectRoot: root, inspectPaths: ['src/values.mjs'], writablePaths: ['src'],
      maxCandidateParallelism: 2,
      evaluator: { id: 'parallel-evaluator', sha256: evaluatorSha },
      model: { propose: async ({ files }) => ({ candidates: [
        { id: 'candidate-alpha', hypothesis: 'Change alpha', edits: [{ path: 'src/values.mjs', expectedSha256: files[0].sha256, find: 'alpha = 1', replace: 'alpha = 11' }] },
        { id: 'candidate-beta', hypothesis: 'Change beta', edits: [{ path: 'src/values.mjs', expectedSha256: files[0].sha256, find: 'beta = 2', replace: 'beta = 22' }] },
        { id: 'candidate-gamma', hypothesis: 'Change gamma', edits: [{ path: 'src/values.mjs', expectedSha256: files[0].sha256, find: 'gamma = 3', replace: 'gamma = 33' }] }
      ] }) },
      executor: { evaluate: async ({ candidateId, evaluator, workspacePath, workspaceFiles }) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        observations.push({ candidateId, workspacePath, content: workspaceFiles[0].content });
        await new Promise(resolve => setTimeout(resolve, candidateId === 'candidate-alpha' ? 30 : 5));
        active -= 1;
        return { status: 'completed', exitCode: 0, testsPassed: true, evaluatorSha256: evaluator.sha256 };
      } }
    });
    assert.equal(maxActive, 2);
    assert.equal(new Set(observations.map(item => item.workspacePath)).size, 3);
    assert.equal(observations.find(item => item.candidateId === 'candidate-alpha').content.includes('alpha = 11'), true);
    assert.equal(observations.find(item => item.candidateId === 'candidate-beta').content.includes('beta = 22'), true);
    assert.deepEqual(result.candidates.map(item => item.id), ['candidate-alpha', 'candidate-beta', 'candidate-gamma']);
    assert.equal(result.candidates.every(item => item.evaluation.evaluatorTrusted), true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Project Rescue runs the unchanged baseline with the same frozen evaluator even when a candidate is selected', async () => {
  const source = 'export const value = 1;\n';
  const evaluatorSha = sha('project-rescue-baseline-parity-v1');
  const executions = [];
  const result = await runRepairAgent({
    goal: 'Repair the failing value contract',
    snapshotFiles: [{ path: 'src/value.mjs', content: source, sha256: sha(source) }],
    inspectPaths: ['src/value.mjs'],
    workspacePaths: ['src/value.mjs'],
    writablePaths: ['src'],
    repairContext: { includeBaselineComparison: true },
    evaluator: { id: 'frozen-project-rescue-evaluator', sha256: evaluatorSha },
    model: {
      propose: async ({ files }) => ({
        candidates: [{
          id: 'candidate-fix',
          hypothesis: 'Correct the value contract',
          edits: [{
            path: 'src/value.mjs',
            expectedSha256: files[0].sha256,
            find: 'value = 1',
            replace: 'value = 2'
          }]
        }]
      })
    },
    executor: {
      evaluate: async ({ candidateId, evaluator, workspaceFiles }) => {
        executions.push({ candidateId, evaluatorSha256: evaluator.sha256, source: workspaceFiles[0].content });
        const baseline = candidateId === 'baseline-diagnostic';
        return {
          status: 'completed',
          exitCode: baseline ? 1 : 0,
          testsPassed: !baseline,
          evaluatorSha256: evaluator.sha256,
          logsDigest: sha(candidateId + '-logs')
        };
      }
    }
  });

  assert.equal(result.status, 'candidate_selected_pending_review');
  assert.deepEqual(executions.map(item => item.candidateId).sort(), ['baseline-diagnostic', 'candidate-fix']);
  assert.equal(executions.every(item => item.evaluatorSha256 === evaluatorSha), true);
  assert.equal(executions.find(item => item.candidateId === 'baseline-diagnostic').source, source);
  assert.equal(executions.find(item => item.candidateId === 'candidate-fix').source, 'export const value = 2;\n');
  assert.equal(result.baselineDiagnostic.status, 'completed');
  assert.equal(result.baselineDiagnostic.testsPassed, false);
  assert.equal(result.baselineDiagnostic.evaluatorTrusted, true);
  const baselineEvidence = result.evidenceGraph.observations.find(item => item.kind === 'baseline_evaluation');
  assert.equal(baselineEvidence.status, 'failed');
  assert.equal(baselineEvidence.evaluatorDigest, evaluatorSha);
  assert.equal(baselineEvidence.bindingStatus, 'current');
  assert.equal(result.capsule.environment.baselineDiagnostic.status, 'completed');
});


test('empty evidence-grounded proposal is a recorded no-candidate result, not a thrown repair failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-repair-abstention-test-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src', 'value.mjs'), 'export const value = 1;\\n');
    const result = await runRepairAgent({
      goal: 'Investigate the reported behavior without guessing.',
      projectRoot: root,
      inspectPaths: ['src/value.mjs'],
      writablePaths: ['src'],
      evaluator: { id: 'abstention-evaluator', sha256: sha('abstention-evaluator') },
      model: { propose: async () => ({ candidates: [], telemetry: { costUsd: 0.001 } }) },
      executor: { evaluate: async () => { throw new Error('NO_CANDIDATE_SHOULD_EXECUTE'); } }
    });
    assert.equal(result.status, 'no_candidate');
    assert.deepEqual(result.candidates, []);
    assert.equal(result.capsule.decision.status, 'no_candidate');
    assert.equal(result.capsule.promotion.status, 'not_run');
    assert.equal(result.diagnosticExecution.status, 'not_run');
  } finally { await rm(root, { recursive: true, force: true }); }
});
