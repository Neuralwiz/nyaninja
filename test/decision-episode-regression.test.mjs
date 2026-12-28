import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMissionTrajectory } from '../src/core/mission-trajectory.mjs';
import { composeMissionIntelligence } from '../src/core/closed-loop-decision.mjs';
import { selectAdaptiveObservations } from '../src/core/adaptive-observation.mjs';

const repo = 'Neuralwiz/nyaninja';
const commit = 'a'.repeat(40);
const nextCommit = 'b'.repeat(40);
const read = (path, sha = 'a'.repeat(64), revision = 1) => ({
  kind: 'tool', name: 'workspace_read_file', status: 'ok', workspaceRevision: revision,
  input: { path }, output: { path, sha256: sha }
});
const fail = (path, revision = 1) => ({
  kind: 'tool', name: 'terminal_exec', status: 'failed', workspaceRevision: revision,
  input: { command: path }, output: { reason: 'COMMAND_FAILED' }
});
const verified = { kind: 'verification', status: 'passed' };

test('productive inspect/edit/inspect and unique source reads are not oscillation or stagnation', () => {
  const rows = [read('a'), { kind: 'tool', name: 'workspace_write_file', status: 'ok',
    workspaceRevision: 2, input: { path: 'a' }, output: { path: 'a', sha256: 'b'.repeat(64) } },
    read('a', 'b'.repeat(64), 2), read('b', 'c'.repeat(64), 2), read('c', 'd'.repeat(64), 2)];
  const trajectory = analyzeMissionTrajectory({ receipts: rows });
  assert.equal(trajectory.oscillation, false);
  assert.equal(trajectory.stagnation, false);
  assert.equal(trajectory.repeatedReads, 0);
  assert.equal(trajectory.nextAction, 'observe');
});

test('same-byte duplicate reads trigger reuse but new evidence clears active reuse pressure', () => {
  const a = read('a');
  const repeated = analyzeMissionTrajectory({ receipts: [a, a] });
  assert.equal(repeated.nextAction, 'reuse_observations');
  const recovered = analyzeMissionTrajectory({ receipts: [a, a, read('b')] });
  assert.equal(recovered.repeatedReads, 1);
  assert.equal(recovered.nextAction, 'observe');
  assert.equal(recovered.findings.includes('repeated_reads'), false);
});

test('an earlier verification cannot hide a new stalled episode; new evidence ends it', () => {
  const a = fail('test A'), b = fail('test B');
  const stuck = analyzeMissionTrajectory({ receipts: [verified, a, b, a, b] });
  assert.equal(stuck.verifiedProgress, 1);
  assert.equal(stuck.oscillation, true);
  assert.equal(stuck.stagnation, true);
  assert.equal(stuck.nextAction, 'change_strategy');
  assert.equal(analyzeMissionTrajectory({ receipts: [verified, a, b, a, b, read('new')] }).nextAction, 'observe');
  assert.equal(analyzeMissionTrajectory({ receipts: [a, b, a, b, verified] }).nextAction, 'observe');
  assert.equal(analyzeMissionTrajectory({ receipts: [a, b, a, b, fail('test A', 2)] }).stagnation, false);
});

test('duplicate receipts and authorization blocks do not establish strategy oscillation', () => {
  const a = fail('test A'), b = fail('test B');
  const duplicate = { ...a, status: 'duplicate' };
  const blocked = { ...a, status: 'blocked', output: { reason: 'OWNER_APPROVAL_REQUIRED' } };
  assert.equal(analyzeMissionTrajectory({ receipts: [a, duplicate, duplicate, duplicate] }).stagnation, false);
  assert.equal(analyzeMissionTrajectory({ receipts: [a, b, blocked, blocked] }).stagnation, false);
});

test('two different failed commands do not masquerade as an identical failed strategy', () => {
  const snapshot = composeMissionIntelligence({ receipts: [fail('test A'), fail('test B')] });
  assert.notEqual(snapshot.execute.nextAction, 'change_strategy');
  const same = composeMissionIntelligence({ receipts: [fail('test A'), fail('test A')] });
  assert.equal(same.execute.nextAction, 'change_strategy');
  const revised = composeMissionIntelligence({ receipts: [fail('test A'), fail('test A', 2)] });
  assert.notEqual(revised.execute.nextAction, 'change_strategy');
});

const manifest = (paths, sha = commit) => ({
  kind: 'tool', name: 'github_inspect_public_source', status: 'ok', input: { repository: repo },
  output: { repository: repo, commitSha: sha, sourceRead: false, knowledgeState: 'manifest_listed',
    files: paths.map(path => ({ path })) }
});
const source = (path, content, sha = commit) => ({
  kind: 'tool', name: 'github_inspect_public_source', status: content == null ? 'failed' : 'ok',
  input: { repository: repo, path }, output: { repository: repo, commitSha: sha, path,
    sourceRead: content != null, ...(content == null ? { status: 'incomplete' } : { content, contentSha256: 'c'.repeat(64) }) }
});
const select = (receipts, sha = commit, goal = 'Inspect the source') =>
  selectAdaptiveObservations({ receipts, repository: repo, sourceCommitSha: sha, goal });

test('a manifest is not a failure; two genuine read failures trigger a different approach, and success clears it', () => {
  const m = manifest(['missing.js', 'other.js', 'entry.js']);
  const a = source('missing.js', null), b = source('other.js', null);
  assert.equal(select([m, a]).changeStrategy, false);
  assert.equal(select([m, a, b]).changeStrategy, true);
  assert.equal(select([m, a, b, source('entry.js', 'export const x = 1;')]).changeStrategy, false);
});

test('old checkout failures and imports cannot select paths for a different commit', () => {
  const old = [manifest(['old.js', 'removed.js']), source('old.js', "import './removed.js'"), source('removed.js', null), source('old.js', null)];
  const current = manifest(['new.js'], nextCommit);
  const selected = select([...old, current], nextCommit, 'Inspect new.js');
  assert.equal(selected.changeStrategy, false);
  assert.ok(selected.next.some(row => row.path === 'new.js'));
  assert.ok(selected.next.every(row => row.path !== 'old.js' && row.path !== 'removed.js'));
});

test('exactly reconciled unknown effects stop steering Operator; unrelated success never clears them', () => {
  const unknown = { id: 'unknown', hash: 'a'.repeat(64), contractDigest: 'b'.repeat(64),
    kind: 'tool', name: 'workspace_write_file', status: 'unknown', workspaceRevision: 1,
    input: { path: 'src/a.mjs' }, output: { effectRisk: 'write', effectState: 'unknown', idempotencyKey: 'operation-a' } };
  const recovered = { ...unknown, id: 'recovery', hash: 'c'.repeat(64), status: 'duplicate',
    output: { effectRisk: 'write', idempotencyKey: 'operation-a', priorStatus: 'completed', reconciled: true } };
  const snapshot = receipts => composeMissionIntelligence({ receipts, workspaceRevision: 1,
    openPlanSteps: [{ id: 'next', title: 'Continue verified work', status: 'open' }] });
  for (const receipts of [[unknown], [unknown, { ...recovered, output: { ...recovered.output, idempotencyKey: 'operation-b' } }],
    [unknown, { ...recovered, status: 'ok', output: { status: 'ok' } }]]) {
    assert.equal(snapshot(receipts).execute.nextAction, 'reconcile');
    assert.equal(snapshot(receipts).understand.unknownWrite, true);
  }
  const after = snapshot([unknown, recovered]);
  assert.equal(after.understand.unknownWrite, false);
  assert.equal(after.capabilityExperience.unknownSideEffects.size, 0);
  assert.notEqual(after.execute.nextAction, 'reconcile');
  assert.equal(after.execute.retryAllowed, false);
});
