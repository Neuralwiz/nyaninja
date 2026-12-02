import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { runRepairAgent } from '../src/repair/repair-agent.mjs';
import { verifyChangeCapsule } from '../src/repair/change-capsule.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');

test('repair agent turns model hypotheses into scoped patches and selects only independently verified candidate', async () => {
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
        candidates: [
          { id: 'candidate-fix', hypothesis: 'Reject separators and dot segments', edits: [{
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
      }) }
    });
    assert.equal(result.status, 'candidate_selected_pending_review');
    assert.equal(result.selectedCandidateId, 'candidate-fix');
    assert.equal(result.candidates.find(c => c.id === 'candidate-weak').eligible, false);
    assert.equal(verifyChangeCapsule(result.capsule), true);
    assert.equal(result.capsule.promotion.status, 'not_run');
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
