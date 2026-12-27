import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runAgent, runPolicy } from '../src/core/agent-loop.mjs';
import { RunJournal, memoryJournalStore } from '../src/core/journal.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import {
  projectFailedCandidateEvidence,
  formatFailedCandidateEvidence,
  terminalTestObservation,
  candidatePatchDigest
} from '../src/core/failed-candidate-evidence.mjs';
import { classifyToolOutcome } from '../src/core/tool-outcome-classification.mjs';
import { composeMissionIntelligence, formatMissionIntelligence } from '../src/core/closed-loop-decision.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });

const BASELINE = `export function expired(expiresAt, nowMs) {\n  return expiresAt < nowMs;\n}\n`;
const WRONG = `export function expired(expiresAt, nowMs) {\n  return nowMs > expiresAt;\n}\n`;
const RIGHT = `export function expired(expiresAt, nowMs) {\n  return expiresAt <= nowMs;\n}\n`;
const TEST_SOURCE = `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { expired } from '../src/expiry.mjs';\ntest('expiry includes the boundary', () => {\n  assert.equal(expired(1500, 1499), false);\n  assert.equal(expired(1500, 1500), true);\n});\n`;

function writeCommand(label, source) {
  return 'python3 -c \'from pathlib import Path\nnew = ' + JSON.stringify(source) + '\nPath("src/expiry.mjs").write_text(new)\nprint("' + label + '")\'';
}

function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'nyaninja-failed-candidate-'));
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'test'));
  writeFileSync(join(root, 'src/expiry.mjs'), BASELINE);
  writeFileSync(join(root, 'test/expiry.test.mjs'), TEST_SOURCE);
  spawnSync('git', ['init'], { cwd: root });
  spawnSync('git', ['add', '.'], { cwd: root });
  spawnSync('git', ['-c', 'user.email=fixture@example.test', '-c', 'user.name=fixture', 'commit', '-m', 'baseline'], { cwd: root });
  return root;
}

function fileDigest(root) {
  return sha256(readFileSync(join(root, 'src/expiry.mjs')));
}

function runTerminal(root, command) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_CHANNEL_FD;
  const result = spawnSync('bash', ['-lc', command], { cwd: root, encoding: 'utf8', env });
  return {
    exitCode: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    success: result.status === 0,
    sha256: fileDigest(root),
    fileDigest: fileDigest(root)
  };
}

function registryFor(root, journal, counters) {
  return new ToolRegistry()
    .register({
      name: 'terminal_exec',
      description: 'Run a fixture command',
      risk: 'write',
      idempotency: 'per_call',
      inputSchema: {
        type: 'object',
        properties: { command: { type: 'string' }, cwd: { type: 'string' } },
        required: ['command'],
        additionalProperties: false
      },
      execute: async input => {
        counters.commands.push(input.command);
        if (counters.failRollback && /git checkout/.test(input.command)) {
          writeFileSync(join(root, 'src/expiry.mjs'), WRONG);
          counters.revision += 1;
          return { exitCode: 1, stdout: '', stderr: 'rollback failed', success: false, sha256: fileDigest(root), fileDigest: fileDigest(root), restoredSha256: fileDigest(root), workspaceRevision: counters.revision };
        }
        if (counters.noopRollback && /git checkout/.test(input.command)) {
          writeFileSync(join(root, 'src/expiry.mjs'), WRONG);
          counters.revision += 1;
          return { exitCode: 0, stdout: '', stderr: '', success: true, sha256: fileDigest(root), fileDigest: fileDigest(root), restoredSha256: fileDigest(root), workspaceRevision: counters.revision };
        }
        const output = runTerminal(root, input.command);
        if (/write_text|git checkout/.test(input.command)) counters.revision += 1;
        if (/git checkout/.test(input.command)) output.restoredSha256 = fileDigest(root);
        output.workspaceRevision = counters.revision;
        output.session = { cwd: root };
        return output;
      }
    })
    .register({
      name: 'independent_verify',
      description: 'Re-run the fixture test and bind the result to the current file digest',
      risk: 'read',
      idempotency: 'per_call',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => {
        counters.verifyCalls += 1;
        const tested = runTerminal(root, 'node --test test/expiry.test.mjs');
        const patchDigest = fileDigest(root);
        const passed = tested.exitCode === 0 && /# fail 0/.test(tested.stdout);
        await journal.append({
          kind: 'verification',
          name: 'independent_patch',
          status: passed ? 'passed' : 'failed',
          output: {
            status: passed ? 'passed' : 'failed',
            resultDigest: patchDigest,
            patchDigest,
            revision: String(counters.revision),
            testExitCode: tested.exitCode
          }
        });
        return { status: passed ? 'passed' : 'failed', resultDigest: patchDigest, patchDigest, exitCode: tested.exitCode };
      }
    });
}

function briefFrom(messages) {
  return messages.filter(message => message?.role === 'system' && typeof message.content === 'string' && message.content.includes('FAILED CANDIDATE')).map(message => message.content).join('\n');
}

test('TAP failure with exit 0 is a failed test and projects a journal brief', () => {
  const receipt = {
    id: 't1', kind: 'tool', name: 'terminal_exec', status: 'ok',
    input: { command: 'python3 -c \'from pathlib import Path\nnew = "x"\nPath("src/expiry.mjs").write_text(new)\'\nnode --test test/expiry.test.mjs', cwd: '/opt/nyaninja-source' },
    output: { exitCode: 0, stdout: 'written\nnot ok 1 - expiry includes the boundary\n  expected: true\n  actual: false\n# fail 1\n' }
  };
  assert.equal(classifyToolOutcome(receipt), 'failure');
  assert.equal(terminalTestObservation(receipt).status, 'failed');
  const brief = projectFailedCandidateEvidence([
    { id: 'r0', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'sha256sum src/expiry.mjs' }, output: { exitCode: 0, sha256: 'a'.repeat(64), stdout: '' } },
    receipt,
    { id: 't2', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'git checkout -- src/expiry.mjs && git diff --stat && git status --porcelain' }, output: { exitCode: 0, stdout: '', restoredSha256: 'a'.repeat(64), sha256: 'a'.repeat(64) } }
  ]);
  assert.equal(brief.status, 'awaiting_correction');
  assert.equal(brief.rollbackStatus, 'verified');
  assert.equal(brief.failures[0].expected, 'true');
  assert.match(formatFailedCandidateEvidence(brief), /FAILED CANDIDATE/);
  assert.equal(composeMissionIntelligence({ receipts: [
    { id: 'r0', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'sha256sum src/expiry.mjs' }, output: { sha256: 'a'.repeat(64) } },
    receipt,
    { id: 't2', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'git checkout -- src/expiry.mjs' }, output: { exitCode: 0, restoredSha256: 'a'.repeat(64) } }
  ] }).execute.nextAction, 'diagnose');
});

test('rollback stays unverified without a baseline or when exit 0 leaves a changed file', () => {
  const write = {
    id: 'bad', kind: 'tool', name: 'terminal_exec', status: 'ok',
    input: { command: 'python3 -c \'from pathlib import Path\nnew = "x"\nPath("src/expiry.mjs").write_text(new)\'' },
    output: { exitCode: 0, stdout: 'written\n' }
  };
  const fail = {
    id: 'fail', kind: 'tool', name: 'terminal_exec', status: 'ok',
    input: { command: 'node --test test/expiry.test.mjs' },
    output: { exitCode: 1, stdout: 'not ok 1 - expiry includes the boundary\n# fail 1\n' }
  };
  const missingBaseline = projectFailedCandidateEvidence([
    write, fail,
    { id: 'undo', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'git checkout -- src/expiry.mjs' }, output: { exitCode: 0, restoredSha256: 'b'.repeat(64), sha256: 'b'.repeat(64) } }
  ]);
  assert.equal(missingBaseline.rollbackStatus, 'unverified');
  assert.equal(missingBaseline.status, 'rollback_unverified');
  assert.equal(missingBaseline.baselineSha256, null);

  const cleanTreeWithoutBaseline = projectFailedCandidateEvidence([
    write, fail,
    { id: 'undo', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'git checkout -- src/expiry.mjs && git diff --stat && git status --porcelain' }, output: { exitCode: 0, stdout: '' } }
  ]);
  assert.equal(cleanTreeWithoutBaseline.rollbackStatus, 'unverified');
  assert.equal(cleanTreeWithoutBaseline.status, 'rollback_unverified');

  const leftover = projectFailedCandidateEvidence([
    { id: 'r0', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'sha256sum src/expiry.mjs' }, output: { exitCode: 0, sha256: sha256(BASELINE) } },
    write, fail,
    { id: 'undo', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'git checkout -- src/expiry.mjs' }, output: { exitCode: 0, restoredSha256: sha256(WRONG), sha256: sha256(WRONG) } }
  ]);
  assert.equal(leftover.rollbackStatus, 'unverified');
  assert.equal(leftover.status, 'rollback_unverified');
  assert.equal(leftover.baselineSha256, sha256(BASELINE));
  assert.equal(leftover.restoredSha256, sha256(WRONG));

  const checkoutBaseline = 'c'.repeat(64);
  const checkoutRestored = projectFailedCandidateEvidence([
    { id: 'checkout', kind: 'tool', name: 'product_source_checkout', status: 'ok', output: { status: 'checked_out', commitSha: 'd'.repeat(40), patchSha256: 'e'.repeat(64), identitySha256: checkoutBaseline } },
    write, fail,
    { id: 'undo', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'git checkout -- src/expiry.mjs', cwd: '/opt/nyaninja-source' }, output: { exitCode: 0, commitSha: 'd'.repeat(40), patchSha256: 'e'.repeat(64), identitySha256: checkoutBaseline } }
  ]);
  assert.equal(checkoutRestored.rollbackStatus, 'verified');
  assert.equal(checkoutRestored.baselineCommitSha, 'd'.repeat(40));
  assert.equal(checkoutRestored.restoredSha256, checkoutBaseline);

  const workspaceBaseline = sha256(BASELINE);
  const mixedWorkspace = projectFailedCandidateEvidence([
    { id: 'checkout', kind: 'tool', name: 'product_source_checkout', status: 'ok', output: { status: 'checked_out', commitSha: 'd'.repeat(40), patchSha256: 'e'.repeat(64), identitySha256: checkoutBaseline } },
    { id: 'rd', kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'src/expiry.mjs' }, output: { path: 'src/expiry.mjs', sha256: workspaceBaseline, content: BASELINE } },
    { id: 'wr', kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'src/expiry.mjs', content: WRONG }, output: { path: 'src/expiry.mjs', sha256: sha256(WRONG) } },
    { id: 'fail', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'node --test test/expiry.test.mjs', cwd: '/workspace' }, output: { exitCode: 1, stdout: 'not ok 1 - expiry includes the boundary\n# fail 1\n' } },
    { id: 'undo', kind: 'tool', name: 'workspace_restore_file', status: 'ok', input: { path: 'src/expiry.mjs' }, output: { path: 'src/expiry.mjs', sha256: workspaceBaseline, restoredSha256: workspaceBaseline } }
  ]);
  assert.equal(mixedWorkspace.rollbackStatus, 'verified');
  assert.equal(mixedWorkspace.baselineSha256, workspaceBaseline);
  assert.equal(mixedWorkspace.restoredSha256, workspaceBaseline);
  assert.equal(mixedWorkspace.baselineCommitSha, null);

  const historical = projectFailedCandidateEvidence([
    { id: 'rd', kind: 'tool', name: 'workspace_read_file', status: 'ok', input: { path: 'src/expiry.mjs' }, output: { path: 'src/expiry.mjs', sha256: workspaceBaseline } },
    { id: 'wr', kind: 'tool', name: 'workspace_write_file', status: 'ok', input: { path: 'src/expiry.mjs', content: WRONG }, output: { path: 'src/expiry.mjs', sha256: sha256(WRONG) } },
    { id: 'fail', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'node --test test/expiry.test.mjs', cwd: '/workspace' }, output: { exitCode: 1, stdout: 'not ok 1 - expiry includes the boundary\n# fail 1\n' } },
    { id: 'undo', kind: 'tool', name: 'workspace_restore_file', status: 'ok', input: { path: 'src/expiry.mjs' }, output: { exitCode: 0 } },
    { id: 'hist', kind: 'tool', name: 'workspace_read_file_version', status: 'ok', input: { path: 'src/expiry.mjs', version: 1 }, output: { path: 'src/expiry.mjs', sha256: workspaceBaseline, content: BASELINE } }
  ]);
  assert.equal(historical.rollbackStatus, 'unverified');
  assert.equal(historical.status, 'rollback_unverified');
  assert.equal(historical.restoredSha256, null);
});

test('a later untested patch invalidates an earlier pass, and verification contradictions stay failed', () => {
  const write = (id, source) => ({
    id, kind: 'tool', name: 'terminal_exec', status: 'ok',
    input: { command: 'python3 -c \'from pathlib import Path\nnew = ' + JSON.stringify(source) + '\nPath("src/expiry.mjs").write_text(new)\'' },
    output: { exitCode: 0, sha256: sha256(source), stdout: 'written\n' }
  });
  const fail = { id: 'fail', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'node --test test/expiry.test.mjs' }, output: { exitCode: 1, stdout: 'not ok 1 - expiry includes the boundary\n# fail 1\n', sha256: sha256(WRONG) } };
  const pass = { id: 'pass', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'node --test test/expiry.test.mjs' }, output: { exitCode: 0, stdout: '# fail 0\n', sha256: sha256(RIGHT) } };
  const baseline = { id: 'base', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'sha256sum src/expiry.mjs' }, output: { exitCode: 0, sha256: sha256(BASELINE) } };
  const stale = projectFailedCandidateEvidence([
    baseline, write('bad', WRONG), fail,
    { id: 'undo', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'git checkout -- src/expiry.mjs' }, output: { exitCode: 0, restoredSha256: sha256(BASELINE), sha256: sha256(BASELINE) } },
    write('good', RIGHT), pass, write('again', WRONG)
  ]);
  assert.equal(stale.status, 'correction_untested');

  const contradicted = projectFailedCandidateEvidence([
    baseline, write('bad', WRONG), fail,
    { id: 'undo', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'git checkout -- src/expiry.mjs' }, output: { exitCode: 0, restoredSha256: sha256(BASELINE), sha256: sha256(BASELINE) } },
    write('good', RIGHT), pass,
    { id: 'ver', kind: 'verification', name: 'independent_patch', status: 'failed', output: { status: 'passed', resultDigest: sha256(RIGHT), patchDigest: sha256(RIGHT) } }
  ]);
  assert.notEqual(contradicted.status, 'verified');
  assert.equal(contradicted.verification.status, 'failed');

  const passingThenFailing = projectFailedCandidateEvidence([
    baseline, write('good', RIGHT), pass,
    write('bad', WRONG), fail,
    { id: 'undo', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'git checkout -- src/expiry.mjs' }, output: { exitCode: 0, restoredSha256: sha256(BASELINE), sha256: sha256(BASELINE) } }
  ]);
  assert.equal(passingThenFailing.disprovenPatchDigests.includes(sha256(RIGHT)), false);
  assert.equal(passingThenFailing.disprovenPatchDigests.includes(sha256(WRONG)), true);
});

test('failed candidate is repaired from counterevidence and independently verified', async () => {
  const started = Date.now();
  const root = makeFixture();
  const baseline = fileDigest(root);
  const journal = new RunJournal({ runId: 'repair-chain', store: memoryJournalStore() });
  const counters = { commands: [], revision: 1, verifyCalls: 0, failRollback: false };
  const registry = registryFor(root, journal, counters);
  let modelCalls = 0;
  let sawBrief = false;
  const result = await runAgent({
    runId: 'repair-chain',
    goal: 'Repair the expiry boundary and verify the patch',
    journal,
    registry,
    authorizeTool: allow,
    answerPolicy,
    missionMemory: true,
    getWorkspaceRevision: async () => counters.revision,
    policy: runPolicy({ maxSteps: 16, maxToolCalls: 20, maxRunMs: 120000 }),
    model: {
      complete: async ({ messages }) => {
        modelCalls += 1;
        const brief = briefFrom(messages);
        if (modelCalls === 1) return { kind: 'tool_calls', calls: [{ id: 'base', name: 'terminal_exec', arguments: { command: 'sha256sum src/expiry.mjs && node --test test/expiry.test.mjs' } }] };
        if (modelCalls === 2) return { kind: 'tool_calls', calls: [{ id: 'bad', name: 'terminal_exec', arguments: { command: writeCommand('candidate-one', WRONG) } }] };
        if (modelCalls === 3) return { kind: 'tool_calls', calls: [{ id: 'test1', name: 'terminal_exec', arguments: { command: 'node --test test/expiry.test.mjs' } }] };
        if (modelCalls === 4) return { kind: 'tool_calls', calls: [{ id: 'undo', name: 'terminal_exec', arguments: { command: 'git checkout -- src/expiry.mjs && git diff --stat && git status --porcelain' } }] };
        if (brief.includes('FAILED CANDIDATE') && brief.includes('expected true') && fileDigest(root) === baseline) {
          sawBrief = true;
          if (!counters.commands.some(command => command.includes(JSON.stringify(RIGHT)))) {
            return { kind: 'tool_calls', calls: [{ id: 'good', name: 'terminal_exec', arguments: { command: writeCommand('candidate-two', RIGHT) } }] };
          }
        }
        if (fileDigest(root) === sha256(RIGHT) && counters.verifyCalls === 0 && !counters.commands.includes('node --test test/expiry.test.mjs#second')) {
          const tested = counters.commands.filter(command => command === 'node --test test/expiry.test.mjs').length;
          if (tested < 2) return { kind: 'tool_calls', calls: [{ id: 'test2', name: 'terminal_exec', arguments: { command: 'node --test test/expiry.test.mjs' } }] };
          return { kind: 'tool_calls', calls: [{ id: 'verify', name: 'independent_verify', arguments: {} }] };
        }
        if (counters.verifyCalls > 0) return { kind: 'final', text: 'Verified patch ' + fileDigest(root) };
        return { kind: 'final', text: 'done without evidence' };
      }
    }
  });
  const brief = projectFailedCandidateEvidence(journal.entries, { workspaceRevision: counters.revision });
  assert.equal(sawBrief, true);
  assert.equal(result.status, 'completed');
  assert.equal(fileDigest(root), sha256(RIGHT));
  assert.equal(brief.status, 'verified');
  assert.equal(brief.verification.status, 'passed');
  assert.equal(brief.verification.patchDigest, sha256(RIGHT));
  assert.equal(brief.verification.resultDigest, sha256(RIGHT));
  assert.equal(counters.verifyCalls, 1);
  assert.equal(result.runCostUsd, 0);
  assert.ok(journal.entries.some(row => row.kind === 'tool' && row.name === 'terminal_exec' && /# fail [1-9]/.test(row.output?.stdout ?? '')));
  const metrics = {
    durationMs: Date.now() - started,
    modelCalls,
    toolCalls: counters.commands.length + counters.verifyCalls,
    paidModelCalls: 0,
    verifiedPatches: brief.status === 'verified' ? 1 : 0
  };
  assert.equal(metrics.verifiedPatches, 1);
  assert.ok(metrics.durationMs > 0);
  rmSync(root, { recursive: true, force: true });
});

test('identical patch content under another name is blocked and a failed rollback stops the run', async () => {
  const root = makeFixture();
  const journal = new RunJournal({ runId: 'repair-guards', store: memoryJournalStore() });
  const counters = { commands: [], revision: 1, verifyCalls: 0, failRollback: false, noopRollback: false };
  const registry = registryFor(root, journal, counters);
  let modelCalls = 0;
  const blocked = await runAgent({
    runId: 'repair-guards',
    goal: 'Do not repeat the disproven patch',
    journal,
    registry,
    authorizeTool: allow,
    answerPolicy,
    getWorkspaceRevision: async () => counters.revision,
    policy: runPolicy({ maxSteps: 10, maxToolCalls: 12 }),
    model: {
      complete: async () => {
        modelCalls += 1;
        if (modelCalls === 1) return { kind: 'tool_calls', calls: [{ id: 'base', name: 'terminal_exec', arguments: { command: 'sha256sum src/expiry.mjs' } }] };
        if (modelCalls === 2) return { kind: 'tool_calls', calls: [{ id: 'bad', name: 'terminal_exec', arguments: { command: writeCommand('alpha', WRONG) } }] };
        if (modelCalls === 3) return { kind: 'tool_calls', calls: [{ id: 'test', name: 'terminal_exec', arguments: { command: 'node --test test/expiry.test.mjs' } }] };
        if (modelCalls === 4) return { kind: 'tool_calls', calls: [{ id: 'undo', name: 'terminal_exec', arguments: { command: 'git checkout -- src/expiry.mjs && git status --porcelain' } }] };
        if (modelCalls === 5) return { kind: 'tool_calls', calls: [{ id: 'again', name: 'terminal_exec', arguments: { command: writeCommand('beta', WRONG) } }] };
        return { kind: 'final', text: 'stopped after the repeated candidate was refused' };
      }
    }
  });
  assert.equal(journal.entries.some(row => row.output?.reason === 'FAILED_CANDIDATE_REPEATED'), true);
  assert.equal(fileDigest(root), sha256(BASELINE));
  assert.notEqual(blocked.status, 'completed');

  const root2 = makeFixture();
  const journal2 = new RunJournal({ runId: 'repair-rollback', store: memoryJournalStore() });
  const counters2 = { commands: [], revision: 1, verifyCalls: 0, failRollback: true, noopRollback: false };
  let calls = 0;
  const failed = await runAgent({
    runId: 'repair-rollback',
    goal: 'Rollback must be verified',
    journal: journal2,
    registry: registryFor(root2, journal2, counters2),
    authorizeTool: allow,
    answerPolicy,
    getWorkspaceRevision: async () => counters2.revision,
    policy: runPolicy({ maxSteps: 8, maxToolCalls: 8 }),
    model: {
      complete: async () => {
        calls += 1;
        if (calls === 1) return { kind: 'tool_calls', calls: [{ id: 'base', name: 'terminal_exec', arguments: { command: 'sha256sum src/expiry.mjs' } }] };
        if (calls === 2) return { kind: 'tool_calls', calls: [{ id: 'bad', name: 'terminal_exec', arguments: { command: writeCommand('alpha', WRONG) } }] };
        if (calls === 3) return { kind: 'tool_calls', calls: [{ id: 'test', name: 'terminal_exec', arguments: { command: 'node --test test/expiry.test.mjs' } }] };
        if (calls === 4) return { kind: 'tool_calls', calls: [{ id: 'undo', name: 'terminal_exec', arguments: { command: 'git checkout -- src/expiry.mjs' } }] };
        if (calls === 5) return { kind: 'tool_calls', calls: [{ id: 'next', name: 'terminal_exec', arguments: { command: writeCommand('replacement', RIGHT) } }] };
        return { kind: 'final', text: 'repaired' };
      }
    }
  });
  assert.equal(failed.status, 'blocked');
  assert.equal(failed.reason, 'FAILED_CANDIDATE_ROLLBACK_UNVERIFIED');
  assert.equal(counters2.commands.some(command => command.includes(JSON.stringify(RIGHT))), false);
  assert.equal(journal2.entries.some(row => row.output?.reason === 'FAILED_CANDIDATE_ROLLBACK_UNVERIFIED' && row.status === 'blocked'), true);

  const root3 = makeFixture();
  const journal3 = new RunJournal({ runId: 'repair-noop-rollback', store: memoryJournalStore() });
  const counters3 = { commands: [], revision: 1, verifyCalls: 0, failRollback: false, noopRollback: true };
  let noopCalls = 0;
  const leftover = await runAgent({
    runId: 'repair-noop-rollback',
    goal: 'Rollback exit 0 must still restore the baseline file',
    journal: journal3,
    registry: registryFor(root3, journal3, counters3),
    authorizeTool: allow,
    answerPolicy,
    getWorkspaceRevision: async () => counters3.revision,
    policy: runPolicy({ maxSteps: 8, maxToolCalls: 8 }),
    model: {
      complete: async () => {
        noopCalls += 1;
        if (noopCalls === 1) return { kind: 'tool_calls', calls: [{ id: 'base', name: 'terminal_exec', arguments: { command: 'sha256sum src/expiry.mjs' } }] };
        if (noopCalls === 2) return { kind: 'tool_calls', calls: [{ id: 'bad', name: 'terminal_exec', arguments: { command: writeCommand('alpha', WRONG) } }] };
        if (noopCalls === 3) return { kind: 'tool_calls', calls: [{ id: 'test', name: 'terminal_exec', arguments: { command: 'node --test test/expiry.test.mjs' } }] };
        if (noopCalls === 4) return { kind: 'tool_calls', calls: [{ id: 'undo', name: 'terminal_exec', arguments: { command: 'git checkout -- src/expiry.mjs' } }] };
        if (noopCalls === 5) return { kind: 'tool_calls', calls: [{ id: 'next', name: 'terminal_exec', arguments: { command: writeCommand('replacement', RIGHT) } }] };
        return { kind: 'final', text: 'repaired' };
      }
    }
  });
  assert.equal(leftover.status, 'blocked');
  assert.equal(leftover.reason, 'FAILED_CANDIDATE_ROLLBACK_UNVERIFIED');
  assert.equal(fileDigest(root3), sha256(WRONG));
  assert.equal(counters3.commands.some(command => command.includes(JSON.stringify(RIGHT))), false);
  assert.equal(projectFailedCandidateEvidence(journal3.entries).rollbackStatus, 'unverified');
  rmSync(root, { recursive: true, force: true });
  rmSync(root2, { recursive: true, force: true });
  rmSync(root3, { recursive: true, force: true });
});

test('compaction, stale reuse, budget hold, resume and unverified completion stay fail-closed', async () => {
  const root = makeFixture();
  const journal = new RunJournal({ runId: 'repair-resume', store: memoryJournalStore() });
  const counters = { commands: [], revision: 1, verifyCalls: 0, failRollback: false, noopRollback: false };
  const checkpoints = new Map();
  const checkpointStore = {
    async get({ runId }) { const row = checkpoints.get(runId); return row ? structuredClone(row) : null; },
    async save({ runId, expectedVersion = 0, checkpoint }) {
      const prior = checkpoints.get(runId);
      const version = prior?.version ?? 0;
      if (version !== expectedVersion) return { saved: false, reason: 'AGENT_CHECKPOINT_VERSION_CONFLICT', version };
      checkpoints.set(runId, { version: version + 1, checkpoint: structuredClone(checkpoint), integrity: 'verified' });
      return { saved: true, version: version + 1 };
    },
    async clear({ runId }) { checkpoints.delete(runId); return { cleared: true }; }
  };
  let modelCalls = 0;
  let compactedBrief = false;
  const first = await runAgent({
    runId: 'repair-resume',
    goal: 'Repair then stop when the correction budget is gone',
    journal,
    registry: registryFor(root, journal, counters),
    authorizeTool: allow,
    answerPolicy,
    checkpointStore,
    checkpointKey: 'repair-resume',
    missionMemory: true,
    getWorkspaceRevision: async () => counters.revision,
    policy: runPolicy({ maxSteps: 12, maxToolCalls: 12, maxRunCostUsd: 0.9, maxContextChars: 2500, rebasedToolChars: 400 }),
    model: {
      complete: async ({ messages }) => {
        modelCalls += 1;
        if (briefFrom(messages).includes('FAILED CANDIDATE')) compactedBrief = true;
        const telemetry = { costUsd: 0.2, costSource: 'provider' };
        if (modelCalls === 1) return { kind: 'tool_calls', calls: [{ id: 'base', name: 'terminal_exec', arguments: { command: 'sha256sum src/expiry.mjs' } }], telemetry };
        if (modelCalls === 2) return { kind: 'tool_calls', calls: [{ id: 'bad', name: 'terminal_exec', arguments: { command: writeCommand('alpha', WRONG) } }], telemetry };
        if (modelCalls === 3) return { kind: 'tool_calls', calls: [{ id: 'test', name: 'terminal_exec', arguments: { command: 'node --test test/expiry.test.mjs' } }], telemetry };
        if (modelCalls === 4) return { kind: 'tool_calls', calls: [{ id: 'undo', name: 'terminal_exec', arguments: { command: 'git checkout -- src/expiry.mjs && git status --porcelain' } }], telemetry };
        return { kind: 'tool_calls', calls: [{ id: 'search', name: 'terminal_exec', arguments: { command: 'ls' } }], telemetry };
      }
    }
  });
  assert.equal(first.status, 'blocked');
  assert.equal(first.reason, 'COST_CEILING_EXCEEDED');
  assert.equal(compactedBrief, true);
  assert.equal(projectFailedCandidateEvidence(journal.entries).status, 'awaiting_correction');
  let resumedCalls = 0;
  const second = await runAgent({
    runId: 'repair-resume',
    goal: 'Repair then stop when the correction budget is gone',
    journal,
    registry: registryFor(root, journal, counters),
    authorizeTool: allow,
    answerPolicy,
    checkpointStore,
    checkpointKey: 'repair-resume',
    missionMemory: true,
    getWorkspaceRevision: async () => counters.revision,
    policy: runPolicy({ maxSteps: 16, maxToolCalls: 16, maxRunCostUsd: 4, maxContextChars: 2500 }),
    model: {
      complete: async ({ messages }) => {
        resumedCalls += 1;
        const brief = briefFrom(messages);
        if (brief.includes('disproven') && fileDigest(root) === sha256(BASELINE) && !counters.commands.some(command => command.includes(JSON.stringify(RIGHT)))) {
          return { kind: 'tool_calls', calls: [{ id: 'good', name: 'terminal_exec', arguments: { command: writeCommand('resumed', RIGHT) } }] };
        }
        if (fileDigest(root) === sha256(RIGHT) && counters.verifyCalls === 0) {
          const lastWrite = counters.commands.findLastIndex(command => command.includes('write_text'));
          const retested = counters.commands.slice(lastWrite + 1).includes('node --test test/expiry.test.mjs');
          if (!retested) {
            return { kind: 'tool_calls', calls: [{ id: 'retest', name: 'terminal_exec', arguments: { command: 'node --test test/expiry.test.mjs' } }] };
          }
          return { kind: 'tool_calls', calls: [{ id: 'verify', name: 'independent_verify', arguments: {} }] };
        }
        return { kind: 'final', text: 'Verified resumed patch' };
      }
    }
  });
  assert.equal(second.status, 'completed');
  assert.equal(counters.commands.filter(command => command.includes(JSON.stringify(WRONG))).length, 1);
  assert.equal(projectFailedCandidateEvidence(journal.entries).status, 'verified');

  const staleRoot = makeFixture();
  const staleJournal = new RunJournal({ runId: 'repair-stale', store: memoryJournalStore() });
  const stale = { commands: [], revision: 1, verifyCalls: 0, failRollback: false, noopRollback: false };
  let staleCalls = 0;
  await runAgent({
    runId: 'repair-stale',
    goal: 'A changed file must not reuse the old failing test',
    journal: staleJournal,
    registry: registryFor(staleRoot, staleJournal, stale),
    authorizeTool: allow,
    answerPolicy,
    getWorkspaceRevision: async () => stale.revision,
    policy: runPolicy({ maxSteps: 10, maxToolCalls: 12 }),
    model: {
      complete: async () => {
        staleCalls += 1;
        if (staleCalls === 1) return { kind: 'tool_calls', calls: [{ id: 'base', name: 'terminal_exec', arguments: { command: 'sha256sum src/expiry.mjs' } }] };
        if (staleCalls === 2) return { kind: 'tool_calls', calls: [{ id: 'bad', name: 'terminal_exec', arguments: { command: writeCommand('alpha', WRONG) } }] };
        if (staleCalls === 3) return { kind: 'tool_calls', calls: [{ id: 'test', name: 'terminal_exec', arguments: { command: 'node --test test/expiry.test.mjs' } }] };
        if (staleCalls === 4) return { kind: 'tool_calls', calls: [{ id: 'undo', name: 'terminal_exec', arguments: { command: 'git checkout -- src/expiry.mjs' } }] };
        if (staleCalls === 5) return { kind: 'tool_calls', calls: [{ id: 'good', name: 'terminal_exec', arguments: { command: writeCommand('beta', RIGHT) } }] };
        if (staleCalls === 6) return { kind: 'tool_calls', calls: [{ id: 'again', name: 'terminal_exec', arguments: { command: 'node --test test/expiry.test.mjs' } }] };
        return { kind: 'final', text: 'claiming success too early' };
      }
    }
  });
  const tests = staleJournal.entries.filter(row => row.kind === 'tool' && row.input?.command === 'node --test test/expiry.test.mjs');
  assert.equal(tests.length, 2);
  assert.equal(tests[1].status, 'ok');
  assert.match(tests[1].output.stdout, /# fail 0/);
  assert.equal(staleJournal.entries.some(row => row.kind === 'mission' && row.name === 'finish_guard' && row.output?.reason === 'FAILED_CANDIDATE_VERIFICATION_REQUIRED'), true);
  assert.equal(candidatePatchDigest({ input: { command: writeCommand('alpha', WRONG) } }), candidatePatchDigest({ input: { command: writeCommand('beta', WRONG) } }));
  rmSync(root, { recursive: true, force: true });
  rmSync(staleRoot, { recursive: true, force: true });
});

test('a saved patch plus digest-bound laboratory verification marks the replacement verified', () => {
  const write = (id, source) => ({
    id, kind: 'tool', name: 'terminal_exec', status: 'ok',
    input: { command: 'python3 -c \'from pathlib import Path\nnew = ' + JSON.stringify(source) + '\nPath("src/expiry.mjs").write_text(new)\'', cwd: '/opt/nyaninja-source' },
    output: { exitCode: 0, sha256: sha256(source), stdout: 'written\n' }
  });
  const patchB = sha256('saved-b');
  const rows = [
    { id: 'base', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'sha256sum src/expiry.mjs', cwd: '/opt/nyaninja-source' }, output: { exitCode: 0, sha256: sha256(BASELINE) } },
    write('bad', WRONG),
    { id: 'fail', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'node --test test/expiry.test.mjs', cwd: '/opt/nyaninja-source' }, output: { exitCode: 1, stdout: 'not ok 1 - expiry includes the boundary\n# fail 1\n', sha256: sha256(WRONG), patchSha256: sha256('saved-a') } },
    { id: 'undo', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'git checkout -- src/expiry.mjs', cwd: '/opt/nyaninja-source' }, output: { exitCode: 0, restoredSha256: sha256(BASELINE), sha256: sha256(BASELINE) } },
    write('good', RIGHT),
    { id: 'pass', kind: 'tool', name: 'terminal_exec', status: 'ok', input: { command: 'node --test test/expiry.test.mjs', cwd: '/opt/nyaninja-source' }, output: { exitCode: 0, stdout: '# fail 0\n', sha256: sha256(RIGHT), patchSha256: patchB } },
    { id: 'save', kind: 'tool', name: 'product_source_save_patch', status: 'ok', output: { status: 'saved', sha256: patchB, commitSha: 'c'.repeat(40) } },
    { id: 'lab', kind: 'tool', name: 'laboratory_verify', status: 'ok', output: { verification: { status: 'accepted', independent: true, patchSha256: patchB, commitSha: 'c'.repeat(40) } } }
  ];
  const brief = projectFailedCandidateEvidence(rows);
  assert.equal(brief.status, 'verified');
  assert.equal(brief.verification.patchDigest, patchB);
  const wrong = projectFailedCandidateEvidence([...rows.slice(0, -1), {
    id: 'lab-wrong', kind: 'tool', name: 'laboratory_verify', status: 'ok',
    output: { verification: { status: 'accepted', independent: true, patchSha256: sha256('saved-a') } }
  }]);
  assert.equal(wrong.status, 'awaiting_verification');
});
