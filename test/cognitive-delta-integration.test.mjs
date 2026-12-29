import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  applyCognitiveDelta,
  applyCognitiveDeltaToHypotheses,
  applyCognitiveDeltaToObservationBatch,
  applyCognitiveDeltaToWorkingSet,
  composeCognitiveDeltaFromReceipts,
  proveIncrementalAgainstClean
} from '../src/core/cognitive-delta.mjs';
import { composeObservationBatch } from '../src/core/observation-batch.mjs';
import { analyzeMissionDependencyImpact } from '../src/core/mission-dependency-impact.mjs';
import {
  composeMissionIntelligence,
  resetMissionIntelligenceCache
} from '../src/core/closed-loop-decision.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');

function readReceipt(id, path, content, workspaceRevision = 1) {
  return {
    id,
    kind: 'tool',
    name: 'workspace_read_file',
    status: 'ok',
    input: { path },
    output: { path, content, sha256: sha256(content), offset: 0, workspaceRevision }
  };
}

test('an edit batch larger than 24 does not silently keep the overflow observation', () => {
  const receipts = [];
  const edits = [];
  for (let index = 0; index < 25; index += 1) {
    const path = `lib/f${index}.mjs`;
    const content = `export const n = ${index};`;
    receipts.push(readReceipt(`obs-${index}`, path, content));
    edits.push({ path, op: 'replace', content: `export const n = ${index + 100};` });
  }
  receipts.push({
    id: 'batch-edit',
    kind: 'tool',
    name: 'workspace_apply_edits',
    status: 'ok',
    input: { edits },
    output: { status: 'ok' }
  });
  const delta = composeCognitiveDeltaFromReceipts({ receipts });
  assert.notEqual(delta.status, 'computed');
  assert.equal(delta.preserved?.includes('obs-24') ?? false, false);
});

test('an unknown mutation is not treated as a confirmed applied write', () => {
  const before = 'export const run = () => true;';
  const delta = composeCognitiveDeltaFromReceipts({
    receipts: [
      readReceipt('obs-runtime', 'lib/runtime.mjs', before),
      {
        id: 'edit-unknown',
        kind: 'tool',
        name: 'workspace_write_file',
        status: 'unknown',
        input: { path: 'lib/runtime.mjs', content: 'export const run = () => false;' },
        output: { path: 'lib/runtime.mjs', effectState: 'unknown' }
      }
    ]
  });
  assert.notEqual(delta.status, 'computed');
  assert.equal(delta.invalidated?.includes('obs-runtime') ?? false, false);
});

test('receipt identity matching is exact and does not invalidate a longer id by prefix', () => {
  const next = applyCognitiveDeltaToWorkingSet({
    retained: [
      { receiptId: 'obs-1', path: 'a.mjs', tool: 'workspace_read_file' },
      { receiptId: 'obs-10', path: 'b.mjs', tool: 'workspace_read_file' }
    ],
    invalidated: [],
    knowledgeGaps: []
  }, { status: 'computed', invalidated: ['obs-1'] });
  assert.deepEqual(next.retained.map(item => item.receiptId), ['obs-10']);
  assert.deepEqual(next.invalidated.map(item => item.receiptId), ['obs-1']);
});

test('an invalidated hypothesis is not recorded as refuted knowledge', () => {
  const hypotheses = applyCognitiveDeltaToHypotheses({
    hypotheses: [
      { id: 'cause_at:runtime', status: 'supported', receiptIds: ['obs-runtime'], nextProbe: 'verify' }
    ],
    refutedIds: []
  }, { status: 'computed', invalidated: ['obs-runtime'] });
  assert.equal(hypotheses.hypotheses[0].status, 'invalidated');
  assert.equal(hypotheses.refutedIds.includes('cause_at:runtime'), false);
  assert.equal((hypotheses.invalidatedIds ?? []).includes('cause_at:runtime'), true);
});

test('applying a cognitive delta recomputes observation-batch digest and derived metadata', () => {
  const runtime = 'export const run = () => true;';
  const other = 'export const other = 1;';
  const receipts = [
    readReceipt('obs-runtime', 'lib/runtime.mjs', runtime),
    readReceipt('obs-other', 'lib/other.mjs', other)
  ];
  const batch = composeObservationBatch({ receipts, projectId: 'p', missionId: 'm', runId: 'r' });
  const next = applyCognitiveDeltaToObservationBatch(batch, {
    status: 'computed',
    invalidated: ['obs-runtime']
  });
  const recomposed = composeObservationBatch({
    receipts: receipts.filter(row => row.id !== 'obs-runtime'),
    projectId: 'p',
    missionId: 'm',
    runId: 'r'
  });
  assert.notEqual(next.batchDigest, batch.batchDigest);
  assert.equal(next.batchDigest, recomposed.batchDigest);
  assert.equal(next.collectedObservationCount, recomposed.collectedObservationCount);
  assert.deepEqual(next.provenance.receiptIds, recomposed.provenance.receiptIds);
});

test('receipt reconstruction follows chronology for repeated writes, append, create, delete and restore', () => {
  const v1 = 'export const n = 1;';
  const v2 = 'export const n = 2;';
  const v3 = 'export const n = 3;';
  const repeated = composeCognitiveDeltaFromReceipts({
    receipts: [
      readReceipt('obs-v1', 'lib/n.mjs', v1),
      { id: 'edit-2', kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'lib/n.mjs', content: v2 }, output: { path: 'lib/n.mjs' } },
      { id: 'edit-3', kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'lib/n.mjs', content: v3 }, output: { path: 'lib/n.mjs' } }
    ]
  });
  assert.equal(repeated.status, 'computed');
  assert.ok(repeated.invalidated.includes('obs-v1'));

  const appended = ' world';
  const append = composeCognitiveDeltaFromReceipts({
    receipts: [
      readReceipt('obs-notes', 'notes.txt', 'hello'),
      { id: 'append-1', kind: 'tool', name: 'workspace_append_file', status: 'ok', input: { path: 'notes.txt', content: appended }, output: { path: 'notes.txt' } }
    ]
  });
  assert.equal(append.status, 'computed');
  const concat = applyCognitiveDelta({
    files: [{ path: 'notes.txt', content: 'hello' }],
    edits: [{ path: 'notes.txt', op: 'replace', content: 'hello world' }],
    evidence: [{ id: 'obs-notes', kind: 'observation', path: 'notes.txt', contentSha256: sha256('hello'), verificationStatus: 'passed' }]
  });
  assert.equal(append.proof.cleanDigest, concat.cleanDigest);

  const created = composeCognitiveDeltaFromReceipts({
    receipts: [
      readReceipt('obs-other', 'lib/other.mjs', 'export const other = 1;'),
      { id: 'create-1', kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'lib/new.mjs', content: 'export const n = 1;' }, output: { path: 'lib/new.mjs' } }
    ]
  });
  assert.equal(created.status, 'computed');
  assert.deepEqual(created.preserved, ['obs-other']);

  const restored = composeCognitiveDeltaFromReceipts({
    receipts: [
      readReceipt('obs-v1', 'lib/n.mjs', v1),
      { id: 'edit-2', kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'lib/n.mjs', content: v2 }, output: { path: 'lib/n.mjs' } },
      { id: 'restore-1', kind: 'tool', name: 'workspace_restore_file', status: 'ok', input: { path: 'lib/n.mjs', content: v1 }, output: { path: 'lib/n.mjs', content: v1 } }
    ]
  });
  assert.equal(restored.status, 'computed');

  const reread = composeCognitiveDeltaFromReceipts({
    receipts: [
      readReceipt('obs-v1', 'lib/n.mjs', v1, 1),
      { id: 'edit-2', kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'lib/n.mjs', content: v2 }, output: { path: 'lib/n.mjs' } },
      readReceipt('obs-v2', 'lib/n.mjs', v2, 2)
    ]
  });
  assert.equal(reread.status, 'computed');
  assert.ok(reread.invalidated.includes('obs-v1'));
  assert.equal(reread.invalidated.includes('obs-v2'), false);
  assert.ok(reread.preserved.includes('obs-v2'));
});

test('preserved and invalidated evidence ids cover every input record', () => {
  const files = [
    { path: 'pkg/mod.py', content: 'VALUE = 1\n' },
    { path: 'pkg/use.py', content: 'from pkg.mod import VALUE\nprint(VALUE)\n' }
  ];
  const evidence = [
    { id: 'obs-mod', kind: 'observation', path: 'pkg/mod.py', contentSha256: sha256(files[0].content), verificationStatus: 'passed' },
    { id: 'obs-use', kind: 'observation', path: 'pkg/use.py', contentSha256: sha256(files[1].content), verificationStatus: 'passed' }
  ];
  const delta = applyCognitiveDelta({
    files,
    edits: [{ path: 'pkg/mod.py', op: 'replace', content: 'VALUE = 2\n' }],
    evidence
  });
  const covered = new Set([...(delta.preserved ?? []), ...(delta.invalidated ?? [])]);
  assert.deepEqual(evidence.map(item => item.id).filter(id => !covered.has(id)), []);
  assert.equal(delta.preserved.includes('obs-use'), false);
  assert.equal(delta.invalidated.includes('obs-use'), true);
});

test('a matched incremental proof is a projection check, not independent re-verification', () => {
  const files = [
    { path: 'lib/runtime.mjs', content: 'export const run = () => true;' },
    { path: 'lib/other.mjs', content: 'export const other = 1;' }
  ];
  const delta = applyCognitiveDelta({
    files,
    edits: [{ path: 'lib/runtime.mjs', op: 'replace', content: 'export const run = () => false;' }],
    evidence: [
      { id: 'obs-runtime', kind: 'observation', path: 'lib/runtime.mjs', contentSha256: sha256(files[0].content), verificationStatus: 'passed' },
      { id: 'obs-other', kind: 'observation', path: 'lib/other.mjs', contentSha256: sha256(files[1].content), verificationStatus: 'passed' }
    ]
  });
  const proof = proveIncrementalAgainstClean(delta);
  assert.equal(proof.status, 'matched');
  assert.equal(proof.verification, 'not_run');
  assert.equal(proof.kind, 'projection');
});

test('unknown or undeclared domain dependencies make impact incomplete', () => {
  const python = analyzeMissionDependencyImpact({
    files: [
      { path: 'pkg/mod.py', content: 'VALUE = 1\n' },
      { path: 'pkg/use.py', content: 'from pkg.mod import VALUE\n' }
    ],
    edits: [{ path: 'pkg/mod.py', op: 'replace', content: 'VALUE = 2\n' }]
  });
  assert.equal(python.impactComplete, false);

  const missing = analyzeMissionDependencyImpact({
    files: [
      { path: 'src/b.mjs', content: "import { missing } from './missing.mjs'; export const b = missing;" }
    ],
    edits: [{ path: 'src/b.mjs', op: 'replace', content: "import { missing } from './missing.mjs'; export const b = 2;" }]
  });
  assert.equal(missing.impactComplete, false);
  assert.ok(missing.unresolvedImports.some(item => item.reason === 'unresolved_static'));

  const declared = analyzeMissionDependencyImpact({
    files: [
      { path: 'pkg/mod.py', content: 'VALUE = 1\n' },
      { path: 'pkg/use.py', content: 'from pkg.mod import VALUE\n' }
    ],
    edits: [{ path: 'pkg/mod.py', op: 'replace', content: 'VALUE = 2\n' }],
    declaredDependencies: [{ from: 'pkg/use.py', to: 'pkg/mod.py' }]
  });
  assert.equal(declared.impactComplete, true);
  assert.ok(declared.transitiveDependents.includes('pkg/use.py'));
});

test('transitive and configuration impact still invalidate dependent observations', () => {
  const files = [
    { path: 'a.mjs', content: "import './b.mjs'; export const a = 1;" },
    { path: 'b.mjs', content: "import './c.mjs'; export const b = 1;" },
    { path: 'c.mjs', content: 'export const c = 1;' }
  ];
  const evidence = files.map(file => ({
    id: 'obs-' + file.path, kind: 'observation', path: file.path,
    contentSha256: sha256(file.content), verificationStatus: 'passed'
  }));
  const transitive = applyCognitiveDelta({
    files,
    edits: [{ path: 'c.mjs', op: 'replace', content: 'export const c = 2;' }],
    evidence
  });
  assert.equal(transitive.preserved.includes('obs-a.mjs'), false);
  assert.equal(transitive.invalidated.includes('obs-a.mjs'), true);

  const configured = applyCognitiveDelta({
    files: [
      { path: 'package.json', content: '{"name":"x"}' },
      { path: 'a.mjs', content: 'export const a = 1;' }
    ],
    edits: [{ path: 'package.json', op: 'replace', content: '{"name":"y"}' }],
    evidence: [{ id: 'obs-a', kind: 'observation', path: 'a.mjs', contentSha256: sha256('export const a = 1;'), verificationStatus: 'passed' }]
  });
  assert.equal(configured.preserved.includes('obs-a'), false);
  assert.equal(configured.invalidated.includes('obs-a'), true);
});

test('deleting an unread imported file does not preserve the importer observation', () => {
  const a = "import './b.mjs'; export const a = 1;";
  const delta = composeCognitiveDeltaFromReceipts({
    receipts: [
      readReceipt('read-a', 'a.mjs', a),
      { id: 'del-b', kind: 'tool', name: 'workspace_delete_file', status: 'ok', input: { path: 'b.mjs' }, output: { path: 'b.mjs' } }
    ]
  });
  assert.notEqual(delta.status, 'computed');
  assert.equal(delta.preserved?.includes('read-a') ?? false, false);
});

test('a rejected declared dependency keeps domain impact incomplete', () => {
  const impact = analyzeMissionDependencyImpact({
    files: [
      { path: 'pkg/mod.py', content: 'VALUE = 1\n' },
      { path: 'pkg/use.py', content: 'from pkg.mod import VALUE\n' }
    ],
    edits: [{ path: 'pkg/mod.py', op: 'replace', content: 'VALUE = 2\n' }],
    declaredDependencies: [{ from: 'missing.py', to: 'pkg/mod.py' }]
  });
  assert.equal(impact.impactComplete, false);
});

test('historical namespaced receipt ids still invalidate truncated working-set observations', () => {
  const runId = 'mission-123e4567-e89b-12d3-a456-426614174000';
  const a = "import './b.mjs'; export const a = 1;";
  const b = 'export const b = 1;';
  const snapshot = composeMissionIntelligence({
    priorReceipts: [
      { id: runId + ':r1', historical: true, priorRunId: runId, kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'a.mjs' }, output: { path: 'a.mjs', content: a, sha256: sha256(a), offset: 0, workspaceRevision: 1 } },
      { id: runId + ':r2', historical: true, priorRunId: runId, kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'b.mjs' }, output: { path: 'b.mjs', content: b, sha256: sha256(b), offset: 0, workspaceRevision: 1 } }
    ],
    receipts: [
      { id: 'w1', kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'b.mjs', content: 'export const b = 2;' }, output: { path: 'b.mjs' } }
    ],
    workspaceRevision: 2
  });
  assert.equal(snapshot.observations.retained.some(item => item.path === 'a.mjs'), false);
});

test('intelligence cache identity includes receipt environment, scene and method version', () => {
  resetMissionIntelligenceCache();
  const receipt = {
    id: 'r1',
    kind: 'tool',
    name: 'workspace_read_file',
    status: 'ok',
    output: {
      path: 'src/a.mjs',
      sha256: 'a'.repeat(64),
      workspaceRevision: 2,
      environmentDigest: 'd'.repeat(64),
      sceneDigest: 'e'.repeat(64)
    },
    capabilityVersion: '1.0.0'
  };
  const first = composeMissionIntelligence({
    receipts: [receipt],
    workspaceRevision: 2,
    repository: 'Neuralwiz/nyaninja',
    sourceCommitSha: 'b'.repeat(40)
  });
  const envChanged = composeMissionIntelligence({
    receipts: [{ ...receipt, output: { ...receipt.output, environmentDigest: 'f'.repeat(64) } }],
    workspaceRevision: 2,
    repository: 'Neuralwiz/nyaninja',
    sourceCommitSha: 'b'.repeat(40)
  });
  assert.notEqual(envChanged, first);
  const sceneChanged = composeMissionIntelligence({
    receipts: [{ ...receipt, output: { ...receipt.output, sceneDigest: '1'.repeat(64) } }],
    workspaceRevision: 2,
    repository: 'Neuralwiz/nyaninja',
    sourceCommitSha: 'b'.repeat(40)
  });
  assert.notEqual(sceneChanged, first);
  const versionChanged = composeMissionIntelligence({
    receipts: [{ ...receipt, capabilityVersion: '2.0.0' }],
    workspaceRevision: 2,
    repository: 'Neuralwiz/nyaninja',
    sourceCommitSha: 'b'.repeat(40)
  });
  assert.notEqual(versionChanged, first);
});
