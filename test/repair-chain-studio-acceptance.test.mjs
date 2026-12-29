import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';
import { projectFailedCandidateEvidence } from '../src/core/failed-candidate-evidence.mjs';
import { engineeringFeedback, independentLaboratoryVerification } from '../src/runner/engineering-proof-integration.mjs';
import { sourceInspectionRemainsIncomplete } from '../src/core/investigation-target.mjs';
import { composeExecutionIdentity } from '../src/core/execution-identity.mjs';
import {
  PRODUCT_SOURCE_IDENTITY_SCRIPT,
  PRODUCT_SOURCE_INSPECT_SCRIPT,
  PRODUCT_SOURCE_READY_SCRIPT,
  PRODUCT_SOURCE_PATCH_READ_SCRIPT
} from '../src/runner/product-source-workspace.mjs';

await import('./support/cloudflare-stubs.mjs');
const { projectStorage } = await import('./support/project-storage.mjs');
const { RepairCoordinator } = await import('../src/runner/repair-coordinator.mjs');

const PROJECT_KEY = 'b'.repeat(64);
const PROJECT_ID = 'a1'.repeat(16);
const MISSION_ID = 'c2'.repeat(16);
const BASELINE = `export function expired(expiresAt, nowMs) {\n  return expiresAt < nowMs;\n}\n`;
const WRONG = `export function expired(expiresAt, nowMs) {\n  return nowMs > expiresAt;\n}\n`;
const RIGHT = `export function expired(expiresAt, nowMs) {\n  return expiresAt <= nowMs;\n}\n`;
const TEST_SOURCE = `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { expired } from '../src/expiry.mjs';\ntest('expiry includes the boundary', () => {\n  assert.equal(expired(1500, 1499), false);\n  assert.equal(expired(1500, 1500), true);\n});\n`;
const sha256 = value => createHash('sha256').update(value).digest('hex');
let chatRequestSeq = 0;

function writeCommand(source) {
  return 'python3 -c \'from pathlib import Path\nnew = ' + JSON.stringify(source) + '\nPath("src/expiry.mjs").write_text(new)\nprint("wrote")\'';
}

function walkFiles(root, prefix = '') {
  const files = [];
  if (!existsSync(root)) return files;
  for (const name of readdirSync(root)) {
    const full = join(root, name);
    const rel = prefix ? prefix + '/' + name : name;
    if (statSync(full).isDirectory()) files.push(...walkFiles(full, rel));
    else files.push({ path: rel, content: readFileSync(full, 'utf8'), sha256: sha256(readFileSync(full)) });
  }
  return files;
}

function runMapped(command, cwd) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_CHANNEL_FD;
  delete env.npm_config_prefix;
  return spawnSync('bash', ['-c', command], { cwd, encoding: 'utf8', env, timeout: 20000 });
}

function pythonReceipt(script, checkout, workspace) {
  const mapped = script.replaceAll('/opt/nyaninja-source', checkout).replaceAll('/opt/nyaninja-missions', join(checkout, '..', 'nyaninja-missions')).replaceAll('/workspace', workspace);
  const result = spawnSync('python3', ['-c', mapped], { encoding: 'utf8', input: '{}' });
  return JSON.parse(result.stdout || '{}');
}

function makeComputer({ failRollback = false, timeoutTests = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'nyaninja-repair-chain-'));
  const workspace = join(root, 'workspace');
  const checkout = join(root, 'nyaninja-source');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(join(checkout, 'src'), { recursive: true });
  mkdirSync(join(checkout, 'test'), { recursive: true });
  writeFileSync(join(checkout, 'src/expiry.mjs'), BASELINE);
  writeFileSync(join(checkout, 'test/expiry.test.mjs'), TEST_SOURCE);
  spawnSync('git', ['init'], { cwd: checkout });
  spawnSync('git', ['add', '.'], { cwd: checkout });
  spawnSync('git', ['-c', 'user.email=fixture@example.test', '-c', 'user.name=fixture', 'commit', '-m', 'baseline'], { cwd: checkout });
  spawnSync('git', ['remote', 'add', 'origin', 'https://github.com/Neuralwiz/nyaninja.git'], { cwd: checkout });
  const commitSha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).stdout.trim();
  const treeSha = spawnSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: checkout, encoding: 'utf8' }).stdout.trim();
  const mapPath = value => String(value ?? '')
    .replaceAll('/opt/nyaninja-source', checkout)
    .replaceAll('/opt/nyaninja-missions', join(root, 'nyaninja-missions'))
    .replaceAll('/workspace', workspace);
  const mapCwd = cwd => {
    if (!cwd || cwd === '/workspace') return workspace;
    if (cwd.startsWith('/workspace/')) return workspace + cwd.slice('/workspace'.length);
    if (cwd === '/opt/nyaninja-source') return checkout;
    if (cwd.startsWith('/opt/nyaninja-source/')) return checkout + cwd.slice('/opt/nyaninja-source'.length);
    return cwd;
  };
  const commands = [];
  const execution = {
    commands,
    commitSha,
    treeSha,
    checkout,
    workspace,
    root,
    async setWorkspaceManifest() {},
    async readTerminalSessionCwd() { return '/opt/nyaninja-source'; },
    async inspectProductSourceReadiness() {
      return { ...pythonReceipt(PRODUCT_SOURCE_READY_SCRIPT, checkout, workspace), independent: true, root: '/opt/nyaninja-source', bound: true };
    },
    async inspectProductSourceIdentity() {
      return { ...pythonReceipt(PRODUCT_SOURCE_IDENTITY_SCRIPT, checkout, workspace), independent: true, root: '/opt/nyaninja-source' };
    },
    async inspectProductSource() {
      return { ...pythonReceipt(PRODUCT_SOURCE_INSPECT_SCRIPT, checkout, workspace), independent: true, root: '/opt/nyaninja-source' };
    },
    async readProductSourcePatch() {
      return { ...pythonReceipt(PRODUCT_SOURCE_PATCH_READ_SCRIPT, checkout, workspace), independent: true, root: '/opt/nyaninja-source' };
    },
    async inspectProjectWorld() {
      return {
        status: 'ok',
        world: { name: 'baseline', kind: 'baseline', worldId: 'world-baseline' },
        worlds: [{ name: 'baseline', kind: 'baseline', worldId: 'world-baseline' }],
        frozenAcceptance: [{ path: 'test/expiry.test.mjs' }]
      };
    },
    async observeComputer() {
      return {
        schema: 'nyaninja/linux-computer-observation/v1',
        cpuSlots: 2,
        availableMemoryBytes: 1024 * 1024 * 512,
        diskFreeBytes: 1024 * 1024 * 1024,
        diskTotalBytes: 1024 * 1024 * 2048,
        os: 'linux',
        arch: 'x64',
        jobs: [],
        toolchain: [{ name: 'node', available: true, version: '22', path: '/usr/bin/node' }],
        snapshotId: 'snap-repair-chain',
        executionIdentity: composeExecutionIdentity({
          workerRevision: 'b'.repeat(40),
          containerStartedWorkerRevision: 'b'.repeat(40),
          containerInstanceId: 'c'.repeat(64),
          toolchainIdentity: 'd'.repeat(64),
          previewScriptSha256: 'e'.repeat(64),
          blenderAvailable: true
        })
      };
    },
    async getMissionConcurrencyTelemetry() {
      return {
        runtimeId: PROJECT_ID,
        observedAtMs: Date.now(),
        cpuSlots: 2,
        activeCpuProcesses: 0,
        availableMemoryBytes: 1024 * 1024 * 512,
        memoryPerTaskBytes: 1024 * 1024 * 128,
        runnerSlots: 2,
        activeRunnerJobs: 0,
        cpuPressure: null,
        memoryPressure: null,
        diskFreeBytes: 1024 * 1024 * 1024,
        diskPerTaskBytes: 1024 * 1024 * 64
      };
    },
    async executeTerminal(input) {
      const command = String(input.command ?? '');
      commands.push(command);
      if (/git clone/.test(command) || /dirty_checkout/.test(command) || /ISOLATED_NEW_CHECKOUT/.test(command)) {
        const dirty = spawnSync('git', ['status', '--porcelain'], { cwd: checkout, encoding: 'utf8' }).stdout.trim();
        const stdout = [
          'receipt=' + JSON.stringify({
            status: 'checked_out', preflight: dirty ? 'RESUMABLE' : 'READY',
            commit: commitSha, commitSha, shallow: false,
            dirty: dirty ? dirty.split('\n').length : 0,
            dirtyFiles: dirty ? dirty.split('\n').length : 0,
            reused: true, root: '/opt/nyaninja-source'
          }),
          'status=checked_out',
          'preflight=' + (dirty ? 'RESUMABLE' : 'READY'),
          'commit=' + commitSha,
          'shallow=false',
          'dirty=' + (dirty ? dirty.split('\n').length : 0),
          'reused=true',
          'root=/opt/nyaninja-source'
        ].join('\n') + '\n';
        return {
          success: true, exitCode: 0, stdout, stderr: '',
          session: { cwd: '/workspace' }, workspaceFiles: walkFiles(workspace), workspaceExportComplete: true
        };
      }
      if (failRollback && /git checkout -- src\/expiry.mjs/.test(command)) {
        writeFileSync(join(checkout, 'src/expiry.mjs'), WRONG);
        return {
          success: false, exitCode: 1, stdout: '', stderr: 'rollback failed',
          session: { cwd: input.cwd ?? '/opt/nyaninja-source' },
          workspaceFiles: walkFiles(workspace), workspaceExportComplete: true
        };
      }
      if (timeoutTests && /node --test/.test(command)) {
        return {
          success: false, exitCode: 124, timedOut: true, stdout: '', stderr: 'timed out',
          session: { cwd: input.cwd ?? '/opt/nyaninja-source' },
          workspaceFiles: walkFiles(workspace), workspaceExportComplete: true
        };
      }
      const cwd = mapCwd(input.cwd ?? '/workspace');
      const result = runMapped(mapPath(command), cwd);
      return {
        success: result.status === 0,
        exitCode: result.status ?? 1,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        session: { cwd: input.cwd ?? '/workspace' },
        workspaceFiles: walkFiles(workspace),
        workspaceExportComplete: true
      };
    }
  };
  return execution;
}

function githubAndModelFetch({ commitSha, treeSha, decide, costTicks = null }) {
  return async (url, init = {}) => {
    const href = String(url);
    if (href.startsWith('https://api.github.com/')) {
      if (href.includes('/tarball/')) {
        return new Response(Buffer.alloc(64, 7), { status: 200, headers: { 'content-type': 'application/gzip' } });
      }
      if (href.includes('/commits/')) {
        return Response.json({ sha: commitSha, commit: { tree: { sha: treeSha } } });
      }
      return Response.json({
        id: 1481313207, full_name: 'Neuralwiz/nyaninja', private: false,
        visibility: 'public', default_branch: 'main'
      });
    }
    if (href.includes('api.x.ai')) {
      const body = JSON.parse(init.body);
      if (process.env.NYANINJA_COST_CAPTURE) {
        const { appendFileSync } = await import('node:fs');
        appendFileSync(process.env.NYANINJA_COST_CAPTURE, JSON.stringify({ input: body.input ?? [], tools: body.tools ?? [] }) + '\n');
      }
      const next = await decide(body.input ?? []);
      const ticks = typeof costTicks === 'function' ? costTicks(next) : costTicks;
      return new Response('data: ' + JSON.stringify({
        type: 'response.completed',
        response: { model: 'grok-4.3', usage: { input_tokens: 200, output_tokens: 40, total_tokens: 240, ...(ticks ? { cost_in_usd_ticks: ticks } : {}) }, output: [next] }
      }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
    }
    throw new Error('UNEXPECTED_FETCH ' + href);
  };
}

function call(name, args, id) {
  return { type: 'function_call', name, arguments: JSON.stringify(args), call_id: id };
}
function answer(text) {
  return { type: 'message', content: [{ type: 'output_text', text }] };
}

function lastToolOutput(input) {
  const item = [...input].reverse().find(entry => entry?.type === 'function_call_output');
  if (!item) return null;
  try { return JSON.parse(item.output); } catch { return { raw: item.output }; }
}

async function runStudioRepair(t, options = {}) {
  const storage = options.storage ?? projectStorage();
  storage.setAlarm = async () => {};
  storage.getAlarm = async () => null;
  storage.deleteAlarm = async () => {};
  const coordinator = options.coordinator ?? new RepairCoordinator({ storage }, {
    RUNNER_RECEIPT_SIGNING_KEY: Buffer.alloc(32, 7).toString('base64'),
    ...(options.missionCostBudgetUsd != null ? { MISSION_MODEL_COST_BUDGET_USD: options.missionCostBudgetUsd } : {})
  });
  const computer = options.computer ?? makeComputer(options);
  const observations = [];
  let modelCalls = 0;
  const decide = async input => {
    modelCalls += 1;
    observations.push(JSON.stringify(input));
    if (typeof options.decide === 'function') return options.decide({ input, computer, modelCalls, observations });
    const context = JSON.stringify(input);
    const latest = lastToolOutput(input);
    const output = latest?.output ?? latest;
    if (modelCalls > 36) return answer('Stopped after the bounded repair loop.');
    if (options.skipSourceRead !== true && !context.includes('"id":"expiry-repair"') &&
        !input.some(item => item?.type === 'function_call' && item.name === 'project_register_requirements')) {
      return call('project_register_requirements', {
        objectives: [{
          id: 'expiry-repair',
          sourceText: 'Repair the failing expiry test',
          outcome: 'The expiry test passes and the corrected patch is independently verified.',
          importance: 1
        }]
      }, 'register-' + modelCalls);
    }
    if (!computer.commands.some(command => /git clone|ROOT=\/opt\/nyaninja-source|ISOLATED_NEW_CHECKOUT/.test(command)) &&
        !context.includes('checked_out')) {
      return call('product_source_checkout', { repository: 'Neuralwiz/nyaninja', ref: 'main' }, 'checkout-' + modelCalls);
    }
    const source = readFileSync(join(computer.checkout, 'src/expiry.mjs'), 'utf8');
    const tested = computer.commands.filter(command => command === 'node --test test/expiry.test.mjs').length;
    if (options.skipSourceRead !== true && !computer.commands.includes('cat src/expiry.mjs')) {
      return call('terminal_exec', { command: 'cat src/expiry.mjs', cwd: '/opt/nyaninja-source' }, 'read-src-' + modelCalls);
    }
    if (options.skipSourceRead !== true && !computer.commands.includes('cat test/expiry.test.mjs')) {
      return call('terminal_exec', { command: 'cat test/expiry.test.mjs', cwd: '/opt/nyaninja-source' }, 'read-test-' + modelCalls);
    }
    if (tested === 0) return call('terminal_exec', { command: 'node --test test/expiry.test.mjs', cwd: '/opt/nyaninja-source' }, 'base-test-' + modelCalls);
    if (source === BASELINE && tested === 1) {
      return call('terminal_exec', { command: writeCommand(WRONG), cwd: '/opt/nyaninja-source' }, 'bad-' + modelCalls);
    }
    if (source === WRONG && !computer.commands.some(command => /git checkout -- src\/expiry.mjs/.test(command))) {
      if (tested < 2) return call('terminal_exec', { command: 'node --test test/expiry.test.mjs', cwd: '/opt/nyaninja-source' }, 'fail-test-' + modelCalls);
      return call('terminal_exec', { command: 'git checkout -- src/expiry.mjs && git diff --stat && git status --porcelain', cwd: '/opt/nyaninja-source' }, 'undo-' + modelCalls);
    }
    if (source === BASELINE && context.includes('FAILED CANDIDATE') && !computer.commands.some(command => command.includes(JSON.stringify(RIGHT)))) {
      return call('terminal_exec', { command: writeCommand(RIGHT), cwd: '/opt/nyaninja-source' }, 'good-' + modelCalls);
    }
    if (source === RIGHT) {
      const afterGood = computer.commands.slice(computer.commands.findIndex(command => command.includes(JSON.stringify(RIGHT))) + 1);
      if (!afterGood.includes('node --test test/expiry.test.mjs')) {
        return call('terminal_exec', { command: 'node --test test/expiry.test.mjs', cwd: '/opt/nyaninja-source' }, 'pass-test-' + modelCalls);
      }
      if (!computer.commands.some(command => command.includes('PATH_OUT="self-repair/nyaninja-'))) {
        return call('product_source_save_patch', {}, 'save-' + modelCalls);
      }
      const saveAt = computer.commands.findIndex(command => command.includes('PATH_OUT="self-repair/nyaninja-'));
      if (saveAt >= 0 && !computer.commands.slice(saveAt + 1).includes('node --test test/expiry.test.mjs')) {
        return call('terminal_exec', { command: 'node --test test/expiry.test.mjs', cwd: '/opt/nyaninja-source' }, 'retest-' + modelCalls);
      }
      const identity = await computer.inspectProductSourceIdentity();
      const verified = input.some(item => item?.type === 'function_call' && item.name === 'laboratory_verify') ||
        output?.verification?.independent === true;
      if (!verified && identity.patchSha256) {
        return call('laboratory_verify', {
          candidateId: 'candidate-b',
          artifactDigest: options.wrongDigest ? '0'.repeat(64) : identity.patchSha256
        }, 'verify-' + modelCalls);
      }
      if (options.wrongDigest === true || options.skipSourceRead === true) {
        return answer('node --test test/expiry.test.mjs passed with exit 0 on patch ' + identity.patchSha256 + '.');
      }
      if (!input.some(item => item?.type === 'function_call' && item.name === 'mission_commit_plan')) {
        return call('mission_commit_plan', { plan: {
          schema: 'nyaninja/mission-plan/v1',
          projectId: PROJECT_ID,
          missionId: MISSION_ID,
          maxParallelism: 1,
          tasks: [
            {
              id: 'checkout',
              goal: 'Reuse the verified product-source checkout.',
              capability: { id: 'laboratory.checkout', version: '1.0.0' },
              risk: 'write',
              permissions: ['process.execute', 'workspace.read'],
              dependsOn: [],
              context: { toolArguments: { commitSha: computer.commitSha } },
              resultSchema: 'nyaninja/mission-task-result/v1'
            },
            {
              id: 'verify',
              goal: 'Independently verify the corrected expiry patch.',
              capability: { id: 'laboratory.verify', version: '1.0.0' },
              risk: 'write',
              permissions: ['process.execute', 'workspace.read'],
              dependsOn: ['checkout'],
              requirementIds: ['expiry-repair'],
              context: { toolArguments: {
                commitSha: computer.commitSha,
                allowedWritePaths: ['src'],
                candidateId: 'candidate-b',
                acceptanceTests: ['test/expiry.test.mjs'],
                verificationScope: 'focused'
              } },
              resultSchema: 'nyaninja/mission-task-result/v1'
            }
          ]
        } }, 'commit-' + modelCalls);
      }
      if (!input.some(item => item?.type === 'function_call' && item.name === 'mission_execute_committed')) {
        return call('mission_execute_committed', {}, 'execute-' + modelCalls);
      }
      return answer('node --test test/expiry.test.mjs passed with exit 0 on patch ' + identity.patchSha256 + '.');
    }
    return answer('Repair evidence is incomplete.');
  };

  t.mock.method(globalThis, 'fetch', githubAndModelFetch({
    commitSha: computer.commitSha, treeSha: computer.treeSha, decide, costTicks: options.costTicks ?? null
  }));
  const sandboxCalls = [];
  const response = await handleRepairControlRequest(new Request('https://repair.example/api/chat', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-nyaninja-project-key': PROJECT_KEY,
      'cf-connecting-ip': options.ip ?? ('198.51.100.' + String(40 + (++chatRequestSeq % 180)))
    },
    body: JSON.stringify({
      projectId: PROJECT_ID,
      missionId: MISSION_ID,
      clientMessageId: options.clientMessageId ?? 'repair-chain-studio-0001',
      message: options.message ?? 'Repair the failing expiry test in NyaNinja own codebase. If the first patch fails, use the recorded counterevidence and independently verify the corrected patch.',
      webSearch: false
    })
  }), {
    XAI_API_KEY: 'xai-test-secret',
    RECEIPT_SIGNING_KEY_CONFIGURED: true,
    GAME_ASSETS: { get: async () => null },
    REPAIR_COORDINATOR: { getByName: () => coordinator },
    NYANINJA_EXECUTION: { getByName: () => computer },
    NYANINJA_REPAIR_SANDBOX: {
      getByName: () => ({
        async evaluateRevisionCandidate({ contract, patchBase64 }) {
          sandboxCalls.push({ patchSha256: contract.patchSha256, commitSha: contract.commitSha });
          const isolated = mkdtempSync(join(tmpdir(), 'nyaninja-lab-eval-'));
          try {
            mkdirSync(join(isolated, 'src'));
            mkdirSync(join(isolated, 'test'));
            writeFileSync(join(isolated, 'src/expiry.mjs'), BASELINE);
            writeFileSync(join(isolated, 'test/expiry.test.mjs'), TEST_SOURCE);
            const patch = Buffer.from(patchBase64, 'base64');
            writeFileSync(join(isolated, 'candidate.patch'), patch);
            const applied = spawnSync('git', ['apply', 'candidate.patch'], { cwd: isolated, encoding: 'utf8' });
            if (applied.status !== 0) return { status: 'failed', testPassed: false, reason: 'PATCH_APPLY_FAILED' };
            const tested = runMapped('node --test test/expiry.test.mjs', isolated);
            const passed = tested.status === 0 && /# fail 0/.test(tested.stdout);
            return {
              status: passed ? 'passed' : 'failed',
              testPassed: passed,
              independent: true,
              evaluatorId: 'NyaNinjaRepairSandbox',
              verificationScope: contract.verificationScope ?? 'focused',
              claimedFullVerification: false,
              stdout: tested.stdout
            };
          } finally {
            rmSync(isolated, { recursive: true, force: true });
          }
        }
      })
    }
  });
  const stream = await response.text();
  const done = stream.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
    .findLast(item => item.runId && item.projectOutcome);
  const rows = done?.runId ? await coordinator.listJournalEntries({ prefix: 'run:' + done.runId + ':' }) : [];
  return { response, stream, done, rows, computer, observations, modelCalls, sandboxCalls, coordinator, storage };
}

test('Studio chat repairs a failed product-source candidate and delivers only the independently verified patch', async t => {
  if (process.platform !== 'linux' || spawnSync('python3', ['--version']).status !== 0) {
    return t.skip('Requires Linux and Python');
  }
  const result = await runStudioRepair(t);
  t.after(() => rmSync(result.computer.root, { recursive: true, force: true }));
  assert.equal(result.response.status, 200, result.stream.slice(-1500));
  const brief = projectFailedCandidateEvidence(result.rows);
  const feedback = engineeringFeedback(result.rows, result.done?.projectOutcome?.engineering?.revision ?? null);
  const saved = [...result.rows].reverse().find(row => row.name === 'product_source_save_patch' && row.output?.status === 'saved');
  const lab = [...result.rows].reverse().find(row => row.name === 'laboratory_verify');
  assert.equal(readFileSync(join(result.computer.checkout, 'src/expiry.mjs'), 'utf8'), RIGHT);
  assert.equal(result.computer.commands.filter(command => command.includes(JSON.stringify(WRONG))).length, 1);
  assert.ok(result.rows.some(row => row.kind === 'tool' && row.name === 'terminal_exec' && /# fail [1-9]/.test(row.output?.stdout ?? '')));
  assert.ok(result.observations.some(item => item.includes('FAILED CANDIDATE') && item.includes('expected true')));
  assert.equal(saved?.output?.sha256, (await result.computer.inspectProductSourceIdentity()).patchSha256);
  assert.equal(lab?.output?.verification?.independent, true);
  assert.equal(lab?.output?.verification?.patchSha256, saved.output.sha256);
  assert.equal(lab?.output?.verification?.commitSha, result.computer.commitSha);
  assert.equal(independentLaboratoryVerification(result.rows, saved.output.sha256).status, 'passed');
  assert.equal(brief.status, 'verified');
  assert.equal(feedback.next, 'review_diff');
  assert.equal(feedback.independentVerification, 'passed');
  assert.ok(result.rows.some(row => row.name === 'terminal_exec' && row.input?.command === 'cat src/expiry.mjs' &&
    /export function expired/.test(row.output?.stdout ?? '')));
  assert.equal(sourceInspectionRemainsIncomplete(result.rows), false);
  assert.equal(result.done.status, 'completed');
  assert.equal(result.rows.some(row => row.name === 'project_register_requirements' && row.output?.status === 'registered'), true);
  assert.equal(result.rows.some(row => row.name === 'mission_execute_committed' && row.status === 'ok'), true);
  assert.doesNotMatch(String(result.done.answer ?? ''), /Oberoende verifiering saknas|Kontrollen misslyckades/);
  assert.ok(result.sandboxCalls.length >= 1);
  assert.equal(result.sandboxCalls.every(call => call.patchSha256 === saved.output.sha256), true);
  assert.equal(result.modelCalls > 0, true);
  t.diagnostic(JSON.stringify({
    modelCalls: result.modelCalls,
    paidModelCalls: 0,
    commands: result.computer.commands.length,
    status: result.done.status,
    patchSha256: saved.output.sha256
  }));
});

test('Studio chat keeps a verified repair incomplete when the source was not read', async t => {
  if (process.platform !== 'linux' || spawnSync('python3', ['--version']).status !== 0) {
    return t.skip('Requires Linux and Python');
  }
  const result = await runStudioRepair(t, { skipSourceRead: true, clientMessageId: 'repair-chain-studio-unread' });
  t.after(() => rmSync(result.computer.root, { recursive: true, force: true }));
  assert.equal(readFileSync(join(result.computer.checkout, 'src/expiry.mjs'), 'utf8'), RIGHT);
  assert.equal(independentLaboratoryVerification(result.rows, (await result.computer.inspectProductSourceIdentity()).patchSha256).status, 'passed');
  assert.equal(result.rows.some(row => row.name === 'github_diagnose_source'), true);
  assert.equal(result.rows.some(row => row.name === 'terminal_exec' && row.input?.command === 'cat src/expiry.mjs'), false);
  assert.equal(sourceInspectionRemainsIncomplete(result.rows), true);
  assert.equal(result.done.status, 'completed_with_caveat');
});

test('Studio chat refuses delivery when independent verification binds the wrong patch digest', async t => {
  if (process.platform !== 'linux') return t.skip('Requires Linux');
  const result = await runStudioRepair(t, { wrongDigest: true, clientMessageId: 'repair-chain-studio-digest' });
  t.after(() => rmSync(result.computer.root, { recursive: true, force: true }));
  const lab = [...result.rows].reverse().find(row => row.name === 'laboratory_verify');
  assert.notEqual(result.done?.status, 'completed');
  assert.notEqual(lab?.output?.verification?.status, 'accepted');
  assert.equal(result.sandboxCalls.length, 0);
});

test('Studio chat keeps a timed-out product-source test unverified', async t => {
  if (process.platform !== 'linux') return t.skip('Requires Linux');
  const result = await runStudioRepair(t, {
    timeoutTests: true,
    clientMessageId: 'repair-chain-studio-timeout',
    decide: ({ computer, modelCalls }) => {
      if (modelCalls === 1) return call('product_source_checkout', { repository: 'Neuralwiz/nyaninja', ref: 'main' }, 'checkout');
      if (modelCalls === 2) return call('terminal_exec', { command: 'node --test test/expiry.test.mjs', cwd: '/opt/nyaninja-source' }, 'timeout-test');
      return answer('The test timed out.');
    }
  });
  t.after(() => rmSync(result.computer.root, { recursive: true, force: true }));
  const timed = result.rows.find(row => row.name === 'terminal_exec' && (row.output?.timedOut === true || row.output?.exitCode === 124 || row.status === 'timed_out'));
  assert.ok(timed);
  assert.notEqual(result.done?.status, 'completed');
  assert.notEqual(projectFailedCandidateEvidence(result.rows)?.status, 'verified');
});

test('Studio chat blocks a new mutation after an unverified rollback', async t => {
  if (process.platform !== 'linux') return t.skip('Requires Linux');
  const result = await runStudioRepair(t, { failRollback: true, clientMessageId: 'repair-chain-studio-rollback' });
  t.after(() => rmSync(result.computer.root, { recursive: true, force: true }));
  assert.equal(result.computer.commands.some(command => command.includes(JSON.stringify(RIGHT))), false);
  assert.ok(result.rows.some(row => row.output?.reason === 'FAILED_CANDIDATE_ROLLBACK_UNVERIFIED' || row.output?.reason === 'FAILED_CANDIDATE_ROLLBACK_UNVERIFIED'));
  assert.notEqual(projectFailedCandidateEvidence(result.rows)?.status, 'verified');
  assert.notEqual(result.done?.status, 'completed');
});

const REPAIR_MESSAGE = 'Repair the failing expiry test in NyaNinja own codebase. If the first patch fails, use the recorded counterevidence and independently verify the corrected patch.';

function twoStepPlan(firstStatus, secondStatus = 'pending') {
  return {
    goal: 'Repair the expiry boundary and leave the delivery note open.',
    plan: [
      { title: 'Repair the expiry boundary', status: firstStatus },
      { title: 'Record the remaining delivery note', status: secondStatus }
    ],
    nextStep: secondStatus === 'pending' ? 'Record the remaining delivery note' : 'Repair the expiry boundary'
  };
}

function planned(input) {
  return input.some(item => item?.type === 'function_call' && item.name === 'update_plan');
}

test('Studio chat resumes the same Mission after verified rollback and a budget stop', async t => {
  if (process.platform !== 'linux' || spawnSync('python3', ['--version']).status !== 0) {
    return t.skip('Requires Linux and Python');
  }
  const computer = makeComputer();
  t.after(() => rmSync(computer.root, { recursive: true, force: true }));
  const storage = projectStorage();
  const first = await runStudioRepair(t, {
    computer,
    storage,
    missionCostBudgetUsd: 0.19,
    clientMessageId: 'repair-resume-accept-0001',
    message: REPAIR_MESSAGE,
    decide: ({ input, computer, modelCalls }) => {
      if (!planned(input)) return call('update_plan', twoStepPlan('in_progress'), 'plan-' + modelCalls);
      const source = readFileSync(join(computer.checkout, 'src/expiry.mjs'), 'utf8');
      const context = JSON.stringify(input);
      if (!computer.commands.some(command => /git clone|ROOT=\/opt\/nyaninja-source/.test(command)) && !context.includes('checked_out')) {
        return call('product_source_checkout', { repository: 'Neuralwiz/nyaninja', ref: 'main' }, 'checkout-' + modelCalls);
      }
      if (!computer.commands.includes('cat src/expiry.mjs')) {
        return call('terminal_exec', { command: 'cat src/expiry.mjs', cwd: '/opt/nyaninja-source' }, 'read-src-' + modelCalls);
      }
      if (!computer.commands.includes('node --test test/expiry.test.mjs')) {
        return call('terminal_exec', { command: 'node --test test/expiry.test.mjs', cwd: '/opt/nyaninja-source' }, 'base-test-' + modelCalls);
      }
      if (source === BASELINE && !computer.commands.some(command => command.includes(JSON.stringify(WRONG)))) {
        return call('terminal_exec', { command: writeCommand(WRONG), cwd: '/opt/nyaninja-source' }, 'bad-' + modelCalls);
      }
      const wroteAt = computer.commands.findIndex(command => command.includes(JSON.stringify(WRONG)));
      if (source === WRONG && wroteAt >= 0 && !computer.commands.slice(wroteAt + 1).includes('node --test test/expiry.test.mjs')) {
        return call('terminal_exec', { command: 'node --test test/expiry.test.mjs', cwd: '/opt/nyaninja-source' }, 'fail-test-' + modelCalls);
      }
      if (source === WRONG) {
        return call('terminal_exec', { command: 'git checkout -- src/expiry.mjs && git diff --stat && git status --porcelain', cwd: '/opt/nyaninja-source' }, 'undo-' + modelCalls);
      }
      return call('terminal_exec', { command: 'wc -c src/expiry.mjs && echo hold-' + modelCalls, cwd: '/opt/nyaninja-source' }, 'hold-' + modelCalls);
    }
  });
  assert.equal(first.response.status, 200, first.stream.slice(-1500));
  assert.equal(first.done?.status, 'blocked', first.stream.slice(-1500));
  assert.equal(first.done.reason, 'COST_CEILING_EXCEEDED');
  assert.equal(computer.commands.filter(command => command.includes(JSON.stringify(WRONG))).length, 1);
  assert.equal(computer.commands.some(command => /git checkout -- src\/expiry.mjs/.test(command)), true);
  assert.equal(readFileSync(join(computer.checkout, 'src/expiry.mjs'), 'utf8'), BASELINE);
  assert.equal(projectFailedCandidateEvidence(first.rows)?.rollbackStatus, 'verified');
  const pausedRunId = first.done.runId;
  const wrongWrites = computer.commands.filter(command => command.includes(JSON.stringify(WRONG))).length;
  const checkoutCalls = first.rows.filter(row => row.name === 'product_source_checkout' && row.status !== 'duplicate').length;
  assert.equal(checkoutCalls, 1);

  const resumedCoordinator = new RepairCoordinator({ storage }, {
    RUNNER_RECEIPT_SIGNING_KEY: Buffer.alloc(32, 7).toString('base64'),
    MISSION_MODEL_COST_BUDGET_USD: 2
  });
  const second = await runStudioRepair(t, {
    computer,
    storage,
    coordinator: resumedCoordinator,
    clientMessageId: 'repair-resume-accept-0002',
    message: REPAIR_MESSAGE,
    decide: async ({ input, computer, modelCalls }) => {
      const source = readFileSync(join(computer.checkout, 'src/expiry.mjs'), 'utf8');
      const context = JSON.stringify(input);
      if (source === BASELINE && context.includes('FAILED CANDIDATE') && !computer.commands.some(command => command.includes(JSON.stringify(RIGHT)))) {
        return call('terminal_exec', { command: writeCommand(RIGHT), cwd: '/opt/nyaninja-source' }, 'good-' + modelCalls);
      }
      if (source === RIGHT) {
        const afterGood = computer.commands.slice(computer.commands.findIndex(command => command.includes(JSON.stringify(RIGHT))) + 1);
        if (!afterGood.includes('node --test test/expiry.test.mjs')) {
          return call('terminal_exec', { command: 'node --test test/expiry.test.mjs', cwd: '/opt/nyaninja-source' }, 'pass-test-' + modelCalls);
        }
        if (!computer.commands.some(command => command.includes('PATH_OUT="self-repair/nyaninja-'))) {
          return call('product_source_save_patch', {}, 'save-' + modelCalls);
        }
        const identity = await computer.inspectProductSourceIdentity();
        const verified = input.some(item => item?.type === 'function_call' && item.name === 'laboratory_verify');
        if (!verified && identity.patchSha256) {
          return call('laboratory_verify', { candidateId: 'candidate-b', artifactDigest: identity.patchSha256 }, 'verify-' + modelCalls);
        }
        if (!input.some(item => item?.type === 'function_call' && item.name === 'mission_commit_plan')) {
          return call('mission_commit_plan', { plan: {
            schema: 'nyaninja/mission-plan/v1', projectId: PROJECT_ID, missionId: MISSION_ID, maxParallelism: 1,
            tasks: [
              { id: 'checkout', goal: 'Reuse the verified product-source checkout.', capability: { id: 'laboratory.checkout', version: '1.0.0' }, risk: 'write', permissions: ['process.execute', 'workspace.read'], dependsOn: [], context: { toolArguments: { commitSha: computer.commitSha } }, resultSchema: 'nyaninja/mission-task-result/v1' },
              { id: 'verify', goal: 'Independently verify the corrected expiry patch.', capability: { id: 'laboratory.verify', version: '1.0.0' }, risk: 'write', permissions: ['process.execute', 'workspace.read'], dependsOn: ['checkout'], requirementIds: ['expiry-repair'], context: { toolArguments: { commitSha: computer.commitSha, allowedWritePaths: ['src'], candidateId: 'candidate-b', acceptanceTests: ['test/expiry.test.mjs'], verificationScope: 'focused' } }, resultSchema: 'nyaninja/mission-task-result/v1' }
            ]
          } }, 'commit-' + modelCalls);
        }
        if (!input.some(item => item?.type === 'function_call' && item.name === 'mission_execute_committed')) {
          return call('mission_execute_committed', {}, 'execute-' + modelCalls);
        }
        if (!planned(input) || !context.includes('Record the remaining delivery note')) {
          return call('update_plan', twoStepPlan('done', 'pending'), 'plan-open-' + modelCalls);
        }
        return answer('Candidate B is independently verified. The delivery note is still open.');
      }
      return answer('Resume evidence is incomplete.');
    }
  });
  assert.equal(second.done.runId, pausedRunId);
  assert.equal(second.done.missionId ?? MISSION_ID, MISSION_ID);
  assert.equal(computer.commands.filter(command => command.includes(JSON.stringify(WRONG))).length, wrongWrites, JSON.stringify({ secondStatus: second.done?.status, secondReason: second.done?.reason, answer: second.done?.answer, commands: computer.commands.filter(command => !command.startsWith('set -euo')).slice(-15), source: readFileSync(join(computer.checkout, 'src/expiry.mjs'), 'utf8') }));
  const resumedCheckouts = second.rows.filter(row => row.name === 'product_source_checkout' && row.status !== 'duplicate');
  assert.equal(resumedCheckouts.every(row => row.output?.reused === true || row.status === 'ok'), true);
  assert.equal(readFileSync(join(computer.checkout, 'src/expiry.mjs'), 'utf8'), RIGHT);
  const saved = [...second.rows].reverse().find(row => row.name === 'product_source_save_patch' && row.output?.status === 'saved');
  assert.equal(independentLaboratoryVerification(second.rows, saved?.output?.sha256).status, 'passed');
  assert.equal(projectFailedCandidateEvidence(second.rows).status, 'verified');
  assert.notEqual(second.done.status, 'completed');
  assert.match(String(second.done.answer ?? ''), /delivery note|open|ofullständig|Incomplete| kvar/i);
  t.diagnostic(JSON.stringify({
    firstStatus: first.done.status,
    firstReason: first.done.reason,
    secondStatus: second.done.status,
    secondReason: second.done.reason ?? null,
    runId: pausedRunId,
    paidModelCalls: 0,
    wrongWrites,
    modelCalls: first.modelCalls + second.modelCalls
  }));
});

test('Studio chat resumes the same dirty checkout without replacing it', async t => {
  if (process.platform !== 'linux' || spawnSync('python3', ['--version']).status !== 0) {
    return t.skip('Requires Linux and Python');
  }
  const computer = makeComputer();
  t.after(() => rmSync(computer.root, { recursive: true, force: true }));
  const storage = projectStorage();
  const first = await runStudioRepair(t, {
    computer,
    storage,
    missionCostBudgetUsd: 1,
    // Spend the budget on the dirty write so the pause does not depend on catalog size.
    costTicks: next => String(next.call_id ?? '').startsWith('bad-') ? 9_900_000_000 : null,
    clientMessageId: 'repair-dirty-resume-0001',
    message: REPAIR_MESSAGE,
    decide: ({ input, computer, modelCalls }) => {
      const source = readFileSync(join(computer.checkout, 'src/expiry.mjs'), 'utf8');
      const context = JSON.stringify(input);
      if (!computer.commands.some(command => /git clone|ROOT=\/opt\/nyaninja-source/.test(command)) && !context.includes('checked_out')) {
        return call('product_source_checkout', { repository: 'Neuralwiz/nyaninja', ref: 'main' }, 'checkout-' + modelCalls);
      }
      if (!computer.commands.includes('cat src/expiry.mjs')) {
        return call('terminal_exec', { command: 'cat src/expiry.mjs', cwd: '/opt/nyaninja-source' }, 'read-src-' + modelCalls);
      }
      if (source === BASELINE && !computer.commands.some(command => command.includes(JSON.stringify(WRONG)))) {
        return call('terminal_exec', { command: writeCommand(WRONG), cwd: '/opt/nyaninja-source' }, 'bad-' + modelCalls);
      }
      return call('terminal_exec', { command: 'node --test test/expiry.test.mjs', cwd: '/opt/nyaninja-source' }, 'fail-test-' + modelCalls);
    }
  });
  assert.equal(first.done?.status, 'blocked', first.stream.slice(-2000));
  assert.equal(first.done.reason, 'COST_CEILING_EXCEEDED', JSON.stringify({ reason: first.done.reason, commands: computer.commands.filter(command => !command.startsWith('set -euo')), source: readFileSync(join(computer.checkout, 'src/expiry.mjs'), 'utf8') }));
  assert.equal(readFileSync(join(computer.checkout, 'src/expiry.mjs'), 'utf8'), WRONG, JSON.stringify(computer.commands.filter(command => !command.startsWith('set -euo'))));
  const wrongWrites = computer.commands.filter(command => command.includes(JSON.stringify(WRONG))).length;

  const resumedCoordinator = new RepairCoordinator({ storage }, {
    RUNNER_RECEIPT_SIGNING_KEY: Buffer.alloc(32, 7).toString('base64'),
    MISSION_MODEL_COST_BUDGET_USD: 2
  });
  const second = await runStudioRepair(t, {
    computer,
    storage,
    coordinator: resumedCoordinator,
    clientMessageId: 'repair-dirty-resume-0002',
    message: REPAIR_MESSAGE,
    decide: ({ input, computer, modelCalls }) => {
      const checkoutAttempted = input.some(item => item?.type === 'function_call' && item.name === 'product_source_checkout' && item.call_id?.startsWith('checkout-again'));
      if (!checkoutAttempted) {
        return call('product_source_checkout', { repository: 'Neuralwiz/nyaninja', ref: 'main' }, 'checkout-again-' + modelCalls);
      }
      return answer('The same Mission checkout stays dirty and is not replaced.');
    }
  });
  const dirty = [...second.rows].reverse().find(row => row.name === 'product_source_checkout' && row.status !== 'duplicate');
  assert.ok(dirty, JSON.stringify(second.rows.filter(row => row.name === 'product_source_checkout').map(row => ({ status: row.status, output: row.output }))));
  assert.equal(dirty.status, 'ok', JSON.stringify(dirty.output ?? {}));
  assert.equal(dirty.output?.reused === true || dirty.output?.preflight === 'RESUMABLE', true, JSON.stringify(dirty.output ?? {}));
  assert.equal(computer.commands.filter(command => command.includes(JSON.stringify(WRONG))).length, wrongWrites);
  assert.equal(readFileSync(join(computer.checkout, 'src/expiry.mjs'), 'utf8'), WRONG);
  assert.notEqual(second.done.status, 'completed');
});
