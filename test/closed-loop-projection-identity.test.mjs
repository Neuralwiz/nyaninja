import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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

const baseReceipt = {
  id: 'r1',
  kind: 'tool',
  name: 'workspace_read_file',
  status: 'ok',
  output: { path: 'src/a.mjs', sha256: 'a'.repeat(64), workspaceRevision: 2 }
};

const baseInput = {
  receipts: [baseReceipt],
  workspaceRevision: 2,
  repository: 'Neuralwiz/nyaninja',
  sourceCommitSha: 'b'.repeat(40)
};

test('intelligence cache identity includes capability diagnostic and blocker state', () => {
  resetMissionIntelligenceCache();
  const first = composeMissionIntelligence({
    ...baseInput,
    capability: { nextAction: 'diagnose', cheapestDiagnostic: 'workspace_read_file', blockers: [] }
  });
  const diagnosticChanged = composeMissionIntelligence({
    ...baseInput,
    capability: { nextAction: 'diagnose', cheapestDiagnostic: 'workspace_search', blockers: [] }
  });
  assert.notEqual(diagnosticChanged, first);
  assert.equal(diagnosticChanged.observe.cheapestDiagnostic, 'workspace_search');

  const blocked = composeMissionIntelligence({
    ...baseInput,
    capability: { nextAction: 'diagnose', cheapestDiagnostic: 'workspace_search', blockers: [{ id: 'github-rate-limit' }] }
  });
  assert.notEqual(blocked, diagnosticChanged);
  assert.equal(blocked.observe.knownBlockerCount, 1);
});

test('intelligence cache identity includes continuation reason', () => {
  resetMissionIntelligenceCache();
  const paused = composeMissionIntelligence({
    ...baseInput,
    continuation: { status: 'paused', reason: 'lease' }
  });
  const budget = composeMissionIntelligence({
    ...baseInput,
    continuation: { status: 'paused', reason: 'budget' }
  });
  assert.notEqual(budget, paused);
  assert.equal(budget.continue.reason, 'budget');
});

test('mission intelligence can apply declared domain dependencies without treating undeclared Python as complete', () => {
  const receipts = [
    readReceipt('r-mod', 'pkg/mod.py', 'VALUE = 1\n'),
    readReceipt('r-use', 'pkg/use.py', 'from pkg.mod import VALUE\n'),
    readReceipt('r-note', 'pkg/note.py', 'NOTE = 1\n'),
    {
      id: 'w-note',
      kind: 'tool',
      name: 'workspace_write_file',
      status: 'ok',
      input: { path: 'pkg/note.py', content: 'NOTE = 2\n' },
      output: { path: 'pkg/note.py', content: 'NOTE = 2\n' }
    }
  ];
  resetMissionIntelligenceCache();
  const undeclared = composeMissionIntelligence({ receipts, workspaceRevision: 2 });
  assert.equal(undeclared.cognitiveDelta.impactComplete, false);
  assert.equal(undeclared.observations.retained.some(item => item.path === 'pkg/use.py'), false);

  const declared = composeMissionIntelligence({
    receipts,
    workspaceRevision: 2,
    declaredDependencies: [
      { from: 'pkg/use.py', to: 'pkg/mod.py' },
      { from: 'pkg/note.py', to: 'pkg/note.py' }
    ]
  });
  assert.equal(declared.cognitiveDelta.impactComplete, true);
  assert.equal(declared.observations.retained.some(item => item.path === 'pkg/mod.py'), true);
  assert.equal(declared.observations.retained.some(item => item.path === 'pkg/use.py'), true);
  assert.equal(declared.observations.retained.some(item => item.path === 'pkg/note.py'), false);
});

test('cached mission intelligence matches a fresh full reconstruction', () => {
  const receipts = Array.from({ length: 64 }, (_, index) => readReceipt(
    'r' + index,
    'src/f' + (index % 8) + '.mjs',
    'export const x = ' + index + ';\n',
    4
  ));
  const input = {
    receipts,
    workspaceRevision: 4,
    repository: 'Neuralwiz/nyaninja',
    sourceCommitSha: 'b'.repeat(40),
    goal: 'inspect current source'
  };
  resetMissionIntelligenceCache();
  const first = composeMissionIntelligence(input);
  const cached = composeMissionIntelligence(input);
  assert.equal(cached, first);
  resetMissionIntelligenceCache();
  const fresh = composeMissionIntelligence(input);
  assert.equal(fresh.decisionDigest, first.decisionDigest);
  assert.equal(fresh.execute.nextAction, first.execute.nextAction);
  assert.deepEqual(fresh.cognitiveDelta, first.cognitiveDelta);
});
