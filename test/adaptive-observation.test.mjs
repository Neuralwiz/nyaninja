import test from 'node:test';
import assert from 'node:assert/strict';
import {
  composeObservationEfficiency,
  composeObservationFeedback,
  extractObservedImports,
  selectAdaptiveObservations
} from '../src/core/adaptive-observation.mjs';
import { P0_BASELINE_PROMPTS, projectObservationEfficiencySuite } from '../src/core/observation-efficiency-baseline.mjs';

const commit = 'c'.repeat(40);

function manifestReceipt(files) {
  return {
    id: 'm1', kind: 'tool', name: 'github_inspect_public_source', status: 'ok',
    input: { repository: 'Neuralwiz/nyaninja' },
    output: {
      repository: 'Neuralwiz/nyaninja', commitSha: commit, knowledgeState: 'manifest_listed',
      files: files.map(path => ({ path, size: 12, sha: 'd'.repeat(40) })), sourceRead: false
    }
  };
}

function fileReceipt({ id, path, content, status = 'ok' }) {
  return {
    id, kind: 'tool', name: 'github_inspect_public_source', status,
    input: { repository: 'Neuralwiz/nyaninja', path },
    output: status === 'ok'
      ? { repository: 'Neuralwiz/nyaninja', commitSha: commit, path, content, sourceRead: true, contentSha256: 'e'.repeat(64) }
      : { repository: 'Neuralwiz/nyaninja', commitSha: commit, path, sourceRead: false, status: 'incomplete', reason: 'GITHUB_REPOSITORY_FILE_NOT_IN_SNAPSHOT' }
  };
}

test('adaptive selection follows discovered imports and related tests instead of a preset architecture list', () => {
  const receipts = [
    manifestReceipt([
      'src/core/agent-loop.mjs',
      'src/core/journal.mjs',
      'src/core/mission-memory.mjs',
      'test/agent-loop.test.mjs',
      'README.md'
    ]),
    fileReceipt({
      id: 'r1',
      path: 'src/core/agent-loop.mjs',
      content: "import { canonicalJson } from './journal.mjs';\nexport async function runAgent() {}\n"
    })
  ];
  const selected = selectAdaptiveObservations({
    goal: 'Gör en djup analys av NyaNinjas arkitektur',
    receipts,
    repository: 'Neuralwiz/nyaninja',
    sourceCommitSha: commit
  });
  assert.equal(selected.next.some(item => item.path === 'src/core/journal.mjs' && item.reason.startsWith('imported_by:')), true);
  assert.equal(selected.next.some(item => item.path === 'test/agent-loop.test.mjs'), true);
  assert.equal(selected.next.some(item => item.path === 'src/core/agent-loop.mjs'), false);
  assert.equal(selected.authority.authorizesTools, false);
});

test('unknown filenames are not invented and familiar names are not treated as architecture roles', () => {
  const selected = selectAdaptiveObservations({
    goal: 'Inspect the Operator',
    receipts: [manifestReceipt(['README.md', 'src/core/agent-loop.mjs'])]
  });
  assert.equal(selected.next.every(item => ['README.md', 'src/core/agent-loop.mjs'].includes(item.path)), true);
  assert.equal(selected.next.some(item => item.path === 'src/core/operator.mjs'), false);
});

test('repeated observation failure changes strategy to a materially different path', () => {
  const receipts = [
    manifestReceipt(['src/missing-a.mjs', 'src/missing-b.mjs', 'src/core/journal.mjs']),
    fileReceipt({ id: 'f1', path: 'src/missing-a.mjs', status: 'failed' }),
    fileReceipt({ id: 'f2', path: 'src/missing-b.mjs', status: 'failed' })
  ];
  const selected = selectAdaptiveObservations({
    goal: 'Read the missing handlers',
    receipts
  });
  assert.equal(selected.changeStrategy, true);
  assert.equal(selected.next.some(item => item.path === 'src/core/journal.mjs'), true);
  assert.equal(selected.next.some(item => item.path === 'src/missing-a.mjs'), false);
  const feedback = composeObservationFeedback({ goal: 'Read the missing handlers', receipts });
  assert.equal(feedback.changeStrategy, true);
  assert.ok(feedback.unknown.length > 0);
});

test('import extraction stays on relative repository paths', () => {
  assert.deepEqual(
    extractObservedImports("import { x } from './journal.mjs';\nimport fs from 'node:fs';\n", 'src/core/agent-loop.mjs'),
    ['src/core/journal.mjs']
  );
});

test('efficiency measurement preserves the seven P0 prompts and leaves live metrics not_run', () => {
  assert.equal(P0_BASELINE_PROMPTS.length, 7);
  const suite = projectObservationEfficiencySuite();
  assert.equal(suite.length, 7);
  assert.equal(suite.every(item => item.liveMeasurement === 'not_run'), true);
  assert.equal(suite.every(item => item.efficiency.costUsd.status === 'not_run'), true);
  const measured = composeObservationEfficiency({
    receipts: [
      fileReceipt({ id: 'r1', path: 'src/core/agent-loop.mjs', content: 'a' }),
      fileReceipt({ id: 'r2', path: 'src/core/agent-loop.mjs', content: 'a' })
    ]
  });
  assert.equal(measured.uniqueFilesInspected.value, 1);
  assert.equal(measured.repeatedFileReads.value, 1);
  assert.equal(measured.liveMeasurement, 'not_run');
});
