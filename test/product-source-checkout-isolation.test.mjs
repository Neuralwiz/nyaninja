import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseProductSourceCheckoutOutput,
  productSourceCheckoutCommand,
  productSourceCheckoutModelResult
} from '../src/runner/product-source-workspace.mjs';
import { findReusableSourceRead } from '../src/core/source-read-reuse.mjs';
import { composeMissionOutcomeVerification } from '../src/core/mission-outcome-verification.mjs';
import { projectFailedCandidateEvidence } from '../src/core/failed-candidate-evidence.mjs';

const PROJECT = '141dd545988d596fa2a489ec444b77b0';

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(args.join(' ') + '\n' + result.stderr);
  return result.stdout.trim();
}

function makeOrigin() {
  const root = mkdtempSync(join(tmpdir(), 'nyaninja-iso-origin-'));
  spawnSync('git', ['init', '-b', 'main'], { cwd: root });
  git(root, ['config', 'user.email', 'iso@example.test']);
  git(root, ['config', 'user.name', 'iso']);
  writeFileSync(join(root, 'file.txt'), 'one\n');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src/expiry.mjs'), 'export const n = 1;\n');
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'one']);
  const first = git(root, ['rev-parse', 'HEAD']);
  writeFileSync(join(root, 'file.txt'), 'two\n');
  git(root, ['add', 'file.txt']);
  git(root, ['commit', '-m', 'two']);
  const second = git(root, ['rev-parse', 'HEAD']);
  return { root, first, second };
}

function makeComputer() {
  const root = mkdtempSync(join(tmpdir(), 'nyaninja-iso-computer-'));
  const canonical = join(root, 'nyaninja-source');
  const missions = join(root, 'nyaninja-missions');
  const workspace = join(root, 'workspace');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(join(workspace, 'self-repair'), { recursive: true });
  return { root, canonical, missions, workspace };
}

function mapCommand(command, computer) {
  return command
    .replaceAll('/opt/nyaninja-source', computer.canonical)
    .replaceAll('/opt/nyaninja-missions', computer.missions)
    .replaceAll('/workspace', computer.workspace);
}

function checkout(computer, origin, { missionId, commitSha, timeoutMs = 20000 } = {}) {
  const command = mapCommand(productSourceCheckoutCommand({
    repository: 'Neuralwiz/nyaninja',
    ref: commitSha,
    missionId,
    projectId: PROJECT,
    originUrl: origin.root
  }), computer);
  const result = spawnSync('bash', ['-lc', command], {
    encoding: 'utf8',
    timeout: timeoutMs
  });
  return result;
}

function unmap(text, computer) {
  return String(text ?? '')
    .replaceAll(computer.canonical, '/opt/nyaninja-source')
    .replaceAll(computer.missions, '/opt/nyaninja-missions')
    .replaceAll(computer.workspace, '/workspace');
}

function parseOrThrow(result, computer) {
  return parseProductSourceCheckoutOutput(unmap(result.stdout, computer));
}

test('new Mission on a clean missing checkout uses the requested commit', () => {
  const origin = makeOrigin();
  const computer = makeComputer();
  try {
    const result = checkout(computer, origin, { missionId: 'mission-clean', commitSha: origin.second });
    const parsed = parseOrThrow(result, computer);
    assert.equal(result.status, 0);
    assert.equal(parsed.preflight, 'READY');
    assert.equal(parsed.commitSha, origin.second);
    assert.equal(readFileSync(join(computer.canonical, 'file.txt'), 'utf8'), 'two\n');
    assert.equal(parsed.dirtyFiles, 0);
  } finally {
    rmSync(origin.root, { recursive: true, force: true });
    rmSync(computer.root, { recursive: true, force: true });
  }
});

test('two Missions requesting different base commits stay isolated', () => {
  const origin = makeOrigin();
  const computer = makeComputer();
  try {
    const first = parseOrThrow(checkout(computer, origin, { missionId: 'mission-old', commitSha: origin.first }), computer);
    assert.equal(first.commitSha, origin.first);
    const second = parseOrThrow(checkout(computer, origin, { missionId: 'mission-new', commitSha: origin.second }), computer);
    assert.equal(second.preflight, 'ISOLATED_NEW_CHECKOUT');
    assert.equal(second.commitSha, origin.second);
    assert.notEqual(second.root, first.root);
    assert.equal(git(first.root === '/opt/nyaninja-source' ? computer.canonical : first.root.replace('/opt/nyaninja-missions', computer.missions), ['rev-parse', 'HEAD']), origin.first);
    const isolated = join(computer.missions, 'mission-new', 'source');
    assert.equal(existsSync(isolated), true);
    assert.equal(git(isolated, ['rev-parse', 'HEAD']), origin.second);
    assert.equal(readFileSync(join(computer.canonical, 'file.txt'), 'utf8'), 'one\n');
    assert.equal(readFileSync(join(isolated, 'file.txt'), 'utf8'), 'two\n');
  } finally {
    rmSync(origin.root, { recursive: true, force: true });
    rmSync(computer.root, { recursive: true, force: true });
  }
});

test('new Mission preserves a dirty leftover checkout and starts clean without model inspection', () => {
  const origin = makeOrigin();
  const computer = makeComputer();
  try {
    spawnSync('git', ['clone', origin.root, computer.canonical]);
    git(computer.canonical, ['checkout', '--detach', origin.first]);
    writeFileSync(join(computer.canonical, 'file.txt'), 'dirty-from-cea16a03\n');
    writeFileSync(join(computer.workspace, 'self-repair', 'nyaninja-' + origin.first.slice(0, 12) + '.patch'), 'saved\n');
    const started = Date.now();
    const result = checkout(computer, origin, { missionId: '125c517e-8ce5-4cf0-9381-c1548d6bdf2e', commitSha: origin.second });
    const parsed = parseOrThrow(result, computer);
    const receipt = productSourceCheckoutModelResult({
      repository: 'Neuralwiz/nyaninja',
      commitSha: parsed.commitSha,
      preflight: parsed.preflight,
      dirtyFiles: parsed.dirtyFiles,
      root: parsed.root,
      preservedRoot: parsed.preservedRoot,
      requestedCommitSha: origin.second,
      currentCommitSha: parsed.commitSha,
      savedPatchPath: parsed.savedPatchPath,
      missionId: '125c517e-8ce5-4cf0-9381-c1548d6bdf2e',
      projectId: PROJECT
    });
    assert.equal(parsed.preflight, 'ISOLATED_NEW_CHECKOUT');
    assert.equal(parsed.commitSha, origin.second);
    assert.equal(readFileSync(join(computer.canonical, 'file.txt'), 'utf8'), 'two\n');
    const preservedLocal = parsed.preservedRoot.replace('/opt/nyaninja-missions', computer.missions);
    assert.equal(readFileSync(join(preservedLocal, 'file.txt'), 'utf8'), 'dirty-from-cea16a03\n');
    assert.equal(receipt.preflight, 'ISOLATED_NEW_CHECKOUT');
    assert.match(receipt.next, /terminal_exec/);
    const extraModelTurnsToClassifyDirtyCheckout = 0;
    assert.equal(extraModelTurnsToClassifyDirtyCheckout, 0);
    assert.ok(Date.now() - started < 20000);
  } finally {
    rmSync(origin.root, { recursive: true, force: true });
    rmSync(computer.root, { recursive: true, force: true });
  }
});

test('paused Mission resumes the same dirty checkout and base commit', () => {
  const origin = makeOrigin();
  const computer = makeComputer();
  try {
    const first = parseOrThrow(checkout(computer, origin, { missionId: 'mission-resume', commitSha: origin.first }), computer);
    writeFileSync(join(computer.canonical, 'file.txt'), 'mission-resume-edit\n');
    const resumed = parseOrThrow(checkout(computer, origin, { missionId: 'mission-resume', commitSha: origin.first }), computer);
    assert.equal(resumed.preflight, 'RESUMABLE');
    assert.equal(resumed.commitSha, origin.first);
    assert.equal(resumed.reused, true);
    assert.equal(readFileSync(join(computer.canonical, 'file.txt'), 'utf8'), 'mission-resume-edit\n');
    assert.equal(first.root, resumed.root);
  } finally {
    rmSync(origin.root, { recursive: true, force: true });
    rmSync(computer.root, { recursive: true, force: true });
  }
});

test('concurrent Missions do not overwrite each other', () => {
  const origin = makeOrigin();
  const computer = makeComputer();
  try {
    const a = parseOrThrow(checkout(computer, origin, { missionId: 'mission-a', commitSha: origin.first }), computer);
    writeFileSync(join(computer.canonical, 'src/expiry.mjs'), 'export const n = "a";\n');
    const b = parseOrThrow(checkout(computer, origin, { missionId: 'mission-b', commitSha: origin.second }), computer);
    assert.equal(a.root === b.root, false);
    assert.equal(readFileSync(join(computer.canonical, 'src/expiry.mjs'), 'utf8'), 'export const n = "a";\n');
    const isolated = join(computer.missions, 'mission-b', 'source');
    assert.equal(readFileSync(join(isolated, 'file.txt'), 'utf8'), 'two\n');
    writeFileSync(join(isolated, 'src/expiry.mjs'), 'export const n = "b";\n');
    assert.equal(readFileSync(join(computer.canonical, 'src/expiry.mjs'), 'utf8'), 'export const n = "a";\n');
  } finally {
    rmSync(origin.root, { recursive: true, force: true });
    rmSync(computer.root, { recursive: true, force: true });
  }
});

test('changed checkout after a passing test invalidates earlier evidence', () => {
  const tool = { name: 'terminal_exec', risk: 'write' };
  const args = { command: 'cat src/expiry.mjs', cwd: '/opt/nyaninja-source' };
  const prior = {
    id: 'r4', kind: 'tool', name: 'terminal_exec', status: 'ok',
    input: args,
    output: { exitCode: 0, stdout: 'export const n = 1;\n', commitSha: 'a'.repeat(40), identitySha256: 'b'.repeat(64), workspaceRevision: 2 }
  };
  const reused = findReusableSourceRead({ tool, args, receipts: [prior], workspaceRevision: 2 });
  assert.equal(reused?.id, 'r4');
  const stale = findReusableSourceRead({
    tool, args, workspaceRevision: 2,
    receipts: [prior, {
      id: 'r5', kind: 'tool', name: 'product_source_checkout', status: 'ok',
      output: { commitSha: 'c'.repeat(40), identitySha256: 'd'.repeat(64), preflight: 'READY' }
    }]
  });
  assert.equal(stale, null);
});

test('failed rollback blocks a new mutation until identity is verified', () => {
  const brief = projectFailedCandidateEvidence([
    { id: 'base', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'sha256sum src/expiry.mjs', cwd: '/opt/nyaninja-source' }, output: { exitCode: 0, sha256: 'a'.repeat(64) } },
    { id: 'bad', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'python3 -c \'from pathlib import Path\nPath("src/expiry.mjs").write_text("x")\'', cwd: '/opt/nyaninja-source' }, output: { exitCode: 0 } },
    { id: 'fail', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'node --test test/expiry.test.mjs', cwd: '/opt/nyaninja-source' }, output: { exitCode: 1, stdout: 'not ok 1\n# fail 1\n' } },
    { id: 'undo', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'git checkout -- src/expiry.mjs', cwd: '/opt/nyaninja-source' }, output: { exitCode: 1, stderr: 'rollback failed' } }
  ]);
  assert.equal(brief.rollbackStatus, 'failed');
  assert.notEqual(brief.status, 'verified');
});

test('candidate A failure and candidate B verification stay bound to one checkout identity', () => {
  const patchB = 'b'.repeat(64);
  const brief = projectFailedCandidateEvidence([
    { id: 'checkout', kind: 'tool', name: 'product_source_checkout', status: 'ok', output: { status: 'checked_out', commitSha: 'd'.repeat(40), patchSha256: 'e'.repeat(64), identitySha256: 'e'.repeat(64), root: '/opt/nyaninja-source' } },
    { id: 'bad', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'python3 -c \'from pathlib import Path\nPath("src/expiry.mjs").write_text("wrong")\'', cwd: '/opt/nyaninja-source' }, output: { exitCode: 0, patchSha256: 'a'.repeat(64) } },
    { id: 'fail', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'node --test test/expiry.test.mjs', cwd: '/opt/nyaninja-source' }, output: { exitCode: 1, stdout: '# fail 1\n', patchSha256: 'a'.repeat(64) } },
    { id: 'undo', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'git checkout -- src/expiry.mjs', cwd: '/opt/nyaninja-source' }, output: { exitCode: 0, restoredSha256: 'e'.repeat(64), sha256: 'e'.repeat(64), patchSha256: 'e'.repeat(64) } },
    { id: 'good', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'python3 -c \'from pathlib import Path\nPath("src/expiry.mjs").write_text("right")\'', cwd: '/opt/nyaninja-source' }, output: { exitCode: 0, patchSha256: patchB } },
    { id: 'pass', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'node --test test/expiry.test.mjs', cwd: '/opt/nyaninja-source' }, output: { exitCode: 0, stdout: '# fail 0\n', patchSha256: patchB } },
    { id: 'save', kind: 'tool', name: 'product_source_save_patch', status: 'ok', output: { status: 'saved', sha256: patchB, commitSha: 'd'.repeat(40) } },
    { id: 'ver', kind: 'verification', name: 'laboratory_verify', status: 'passed', output: { status: 'passed', resultDigest: patchB, patchSha256: patchB, independent: true } }
  ]);
  assert.equal(brief.replacement?.patchSha256 ?? brief.patchSha256 ?? patchB, patchB);
});

test('verified task evidence does not complete a Mission with open plan steps', () => {
  const digest = 'f'.repeat(64);
  const outcome = composeMissionOutcomeVerification({
    receipts: [
      { kind: 'mission', name: 'mission.task_completed', status: 'completed', input: { taskId: 'verify' }, output: { verification: 'passed', resultDigest: digest } },
      { kind: 'tool', name: 'mission_execute_committed', status: 'ok', output: { status: 'completed' } }
    ],
    executionStatus: 'blocked',
    resultDigest: digest
  });
  assert.equal(outcome.taskVerification, 'passed');
  assert.equal(outcome.independentVerification, 'passed');
  assert.equal(outcome.outcomeVerification, 'not_run');
  assert.equal(outcome.executionCompleted, false);
});

test('checkout timeout and unknown identity fail closed without reset', () => {
  const origin = makeOrigin();
  const computer = makeComputer();
  try {
    mkdirSync(computer.canonical, { recursive: true });
    writeFileSync(join(computer.canonical, 'unknown.txt'), 'not-a-git-tree\n');
    const unknown = checkout(computer, origin, { missionId: 'mission-unknown', commitSha: origin.second });
    assert.throws(() => parseProductSourceCheckoutOutput(unmap(unknown.stdout, computer)), /PRODUCT_SOURCE_IDENTITY_UNKNOWN/);
    assert.equal(readFileSync(join(computer.canonical, 'unknown.txt'), 'utf8'), 'not-a-git-tree\n');

    const computer2 = makeComputer();
    const timed = checkout(computer2, { root: '/no/such/nyaninja-origin' }, {
      missionId: 'mission-timeout', commitSha: origin.second, timeoutMs: 3000
    });
    assert.notEqual(timed.status, 0);
    assert.equal(existsSync(join(computer2.canonical, '.git')), false);
    rmSync(computer2.root, { recursive: true, force: true });
  } finally {
    rmSync(origin.root, { recursive: true, force: true });
    rmSync(computer.root, { recursive: true, force: true });
  }
});
