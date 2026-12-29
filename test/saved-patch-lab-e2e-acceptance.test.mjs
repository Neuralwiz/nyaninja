import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';
import { composeMissionOutcomeVerification, missionPlanLineage } from '../src/core/mission-outcome-verification.mjs';
import { composeExecutionIdentity } from '../src/core/execution-identity.mjs';
import {
  PRODUCT_SOURCE_IDENTITY_SCRIPT,
  PRODUCT_SOURCE_INSPECT_SCRIPT,
  PRODUCT_SOURCE_READY_SCRIPT,
  PRODUCT_SOURCE_PATCH_READ_SCRIPT,
  PRODUCT_SOURCE_READ_SCRIPT,
  PRODUCT_SOURCE_APPLY_SCRIPT
} from '../src/runner/product-source-workspace.mjs';

await import('./support/cloudflare-stubs.mjs');
const { projectStorage } = await import('./support/project-storage.mjs');
const { RepairCoordinator } = await import('../src/runner/repair-coordinator.mjs');

const PROJECT_KEY = 'b'.repeat(64);
const PROJECT_ID = '0b7f3bf9002e6d1538de7d3bd9b13fe1';
const MISSION_ID = '6f21651f981c4861aa545185b9af2441';
const SOURCE_BUG = `const LINUX_MUTATION_TOOLS = new Set([
  'terminal_exec', 'mission_laboratory_checkout', 'mission_laboratory_construct'
]);
export function isLinuxComputerMutation(entry) {
  return entry?.kind === 'tool' && LINUX_MUTATION_TOOLS.has(entry.name);
}
`;
const SOURCE_FIX = `const LINUX_MUTATION_TOOLS = new Set([
  'terminal_exec', 'mission_laboratory_checkout', 'mission_laboratory_construct',
  'product_source_checkout'
]);
export function isLinuxComputerMutation(entry) {
  return entry?.kind === 'tool' && LINUX_MUTATION_TOOLS.has(entry.name);
}
`;
const SOURCE_WRONG = `const LINUX_MUTATION_TOOLS = new Set([
  'terminal_exec', 'mission_laboratory_checkout', 'mission_laboratory_construct',
  'product_source_checkout', 'unrelated_tool'
]);
export function isLinuxComputerMutation(entry) {
  return entry?.kind === 'tool' && LINUX_MUTATION_TOOLS.has(entry.name);
}
`;
const TEST_BUG = `import test from 'node:test';
import assert from 'node:assert/strict';
import { isLinuxComputerMutation } from '../src/core/computer-working-set.mjs';
test('product_source_checkout is a linux mutation', () => {
  assert.equal(isLinuxComputerMutation({ kind: 'tool', name: 'product_source_checkout' }), false);
});
`;
const TEST_FIX = `import test from 'node:test';
import assert from 'node:assert/strict';
import { isLinuxComputerMutation } from '../src/core/computer-working-set.mjs';
test('product_source_checkout is a linux mutation', () => {
  assert.equal(isLinuxComputerMutation({ kind: 'tool', name: 'product_source_checkout' }), true);
});
`;
const TEST_WRONG = `import test from 'node:test';
import assert from 'node:assert/strict';
import { isLinuxComputerMutation } from '../src/core/computer-working-set.mjs';
test('product_source_checkout is a linux mutation', () => {
  assert.equal(isLinuxComputerMutation({ kind: 'tool', name: 'product_source_checkout' }), false);
  assert.equal(isLinuxComputerMutation({ kind: 'tool', name: 'unrelated_tool' }), true);
});
`;
const sha256 = value => createHash('sha256').update(value).digest('hex');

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

function pythonReceipt(script, checkout, workspace, payload = {}) {
  const mapped = script.replaceAll('/opt/nyaninja-source', checkout)
    .replaceAll('/opt/nyaninja-missions', join(checkout, '..', 'nyaninja-missions'))
    .replaceAll('/workspace', workspace);
  const result = spawnSync('python3', ['-c', mapped], { encoding: 'utf8', input: JSON.stringify(payload) });
  return JSON.parse(result.stdout || '{}');
}

function makeComputer() {
  const root = mkdtempSync(join(tmpdir(), 'nyaninja-saved-patch-e2e-'));
  const workspace = join(root, 'workspace');
  const checkout = join(root, 'nyaninja-source');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(join(checkout, 'src/core'), { recursive: true });
  mkdirSync(join(checkout, 'test'), { recursive: true });
  writeFileSync(join(checkout, 'src/core/computer-working-set.mjs'), SOURCE_BUG);
  writeFileSync(join(checkout, 'test/unified-execution-identity.test.mjs'), TEST_BUG);
  writeFileSync(join(checkout, 'wrangler.jsonc'), '{ "name": "nyaninja-repair-control" }\n');
  writeFileSync(join(checkout, 'package.json'), '{ "type": "module" }\n');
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
  const writes = [];
  const execution = {
    commands, writes, commitSha, treeSha, checkout, workspace, root,
    async setWorkspaceManifest() {},
    async readTerminalSessionCwd() { return '/opt/nyaninja-source'; },
    async resolveProductSourceRoot() { return { status: 'unbound', root: '/opt/nyaninja-source', bound: false }; },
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
    async readProductSourceFile({ path, offset = 0, maxChars = 12000 }) {
      return pythonReceipt(PRODUCT_SOURCE_READ_SCRIPT, checkout, workspace, { path, offset, maxChars });
    },
    async applyProductSourceEdits({ commitSha: requested, edits }) {
      writes.push(...edits.map(edit => edit.path));
      return pythonReceipt(PRODUCT_SOURCE_APPLY_SCRIPT, checkout, workspace, { commitSha: requested, edits });
    },
    async inspectProjectWorld() {
      return {
        status: 'ok',
        world: { name: 'baseline', kind: 'baseline', worldId: 'world-baseline' },
        worlds: [{ name: 'baseline', kind: 'baseline', worldId: 'world-baseline' }],
        frozenAcceptance: [{ path: 'test/unified-execution-identity.test.mjs' }]
      };
    },
    async observeComputer() {
      return {
        schema: 'nyaninja/linux-computer-observation/v1',
        cpuSlots: 2, availableMemoryBytes: 1024 * 1024 * 512,
        diskFreeBytes: 1024 * 1024 * 1024, diskTotalBytes: 1024 * 1024 * 2048,
        os: 'linux', arch: 'x64', jobs: [],
        toolchain: [{ name: 'node', available: true, version: '22', path: '/usr/bin/node' }],
        snapshotId: 'snap-saved-patch-e2e',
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
        runtimeId: PROJECT_ID, observedAtMs: Date.now(), cpuSlots: 2, activeCpuProcesses: 0,
        availableMemoryBytes: 1024 * 1024 * 512, memoryPerTaskBytes: 1024 * 1024 * 128,
        runnerSlots: 2, activeRunnerJobs: 0, cpuPressure: null, memoryPressure: null,
        diskFreeBytes: 1024 * 1024 * 1024, diskPerTaskBytes: 1024 * 1024 * 64
      };
    },
    async executeTerminal(input) {
      const command = String(input.command ?? '');
      commands.push(command);
      if (/git clone/.test(command) || /ISOLATED_NEW_CHECKOUT/.test(command) || (/ROOT=\/opt\/nyaninja-source/.test(command) && /checked_out|dirty_checkout|preflight=/.test(command))) {
        const dirty = spawnSync('git', ['status', '--porcelain'], { cwd: checkout, encoding: 'utf8' }).stdout.trim();
        const stdout = [
          'receipt=' + JSON.stringify({
            status: 'checked_out', preflight: dirty ? 'RESUMABLE' : 'READY',
            commit: commitSha, commitSha, shallow: false,
            dirty: dirty ? dirty.split('\n').length : 0,
            dirtyFiles: dirty ? dirty.split('\n').length : 0,
            reused: true, root: '/opt/nyaninja-source'
          }),
          'status=checked_out', 'preflight=' + (dirty ? 'RESUMABLE' : 'READY'),
          'commit=' + commitSha, 'shallow=false',
          'dirty=' + (dirty ? dirty.split('\n').length : 0),
          'reused=true', 'root=/opt/nyaninja-source'
        ].join('\n') + '\n';
        return {
          success: true, exitCode: 0, stdout, stderr: '',
          session: { cwd: '/workspace' }, workspaceFiles: walkFiles(workspace), workspaceExportComplete: true
        };
      }
      if (command.includes('PATH_OUT="self-repair/nyaninja-')) {
        const patch = spawnSync('git', ['diff', '--binary', '--no-ext-diff'], { cwd: checkout, encoding: 'utf8' }).stdout;
        const path = 'self-repair/nyaninja-' + commitSha.slice(0, 12) + '.patch';
        mkdirSync(join(workspace, 'self-repair'), { recursive: true });
        writeFileSync(join(workspace, path), patch);
        const stdout = [
          'status=dirty',
          'commit=' + commitSha,
          'path=' + path,
          'bytes=' + Buffer.byteLength(patch),
          'root=/opt/nyaninja-source'
        ].join('\n') + '\n';
        return {
          success: true, exitCode: 0, stdout, stderr: '',
          session: { cwd: '/workspace' }, workspaceFiles: walkFiles(workspace), workspaceExportComplete: true
        };
      }
      const cwd = mapCwd(input.cwd ?? '/workspace');
      const result = runMapped(mapPath(command), cwd);
      return {
        success: result.status === 0, exitCode: result.status ?? 1,
        stdout: result.stdout ?? '', stderr: result.stderr ?? '',
        session: { cwd: input.cwd ?? '/workspace' },
        workspaceFiles: walkFiles(workspace), workspaceExportComplete: true
      };
    }
  };
  return execution;
}

function writebackGitHub({ commitSha, treeSha }) {
  const state = { blobs: new Map(), trees: [], commits: [], refs: new Map(), pulls: [], writes: [] };
  const repo = {
    id: 1481313207, full_name: 'Neuralwiz/nyaninja', name: 'nyaninja', owner: { login: 'Neuralwiz' },
    private: false, visibility: 'public', default_branch: 'main',
    permissions: { admin: true, maintain: true, push: true, triage: true, pull: true }
  };
  const gitSha = value => createHash('sha1').update(JSON.stringify(value)).digest('hex');
  const base = '/repos/Neuralwiz/nyaninja';
  const handle = (href, init) => {
    const url = new URL(href);
    const path = decodeURIComponent(url.pathname);
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    if (method !== 'GET') state.writes.push(method + ' ' + path);
    if (path === '/user') return Response.json({ id: 42, login: 'Neuralwiz' });
    if (path === '/user/installations') {
      return Response.json({ installations: [{ id: 7, account: { login: 'Neuralwiz' },
        permissions: { contents: 'write', metadata: 'read', pull_requests: 'write' } }] });
    }
    if (path === '/user/installations/7/repositories') return Response.json({ repositories: [repo] });
    if (path === base) return Response.json(repo);
    if (path.endsWith('/check-runs')) return Response.json({ check_runs: [] });
    if (path.startsWith(base + '/contents/')) {
      const file = path.slice((base + '/contents/').length);
      const content = { 'src/core/computer-working-set.mjs': SOURCE_BUG, 'test/unified-execution-identity.test.mjs': TEST_BUG }[file];
      return content == null ? Response.json({}, { status: 404 })
        : Response.json({ type: 'file', encoding: 'base64', content: Buffer.from(content).toString('base64') });
    }
    if (path === base + '/git/blobs') {
      const sha = gitSha(body.content);
      state.blobs.set(sha, body.content);
      return Response.json({ sha });
    }
    if (path === base + '/git/trees') {
      state.trees.push(body);
      return Response.json({ sha: gitSha(body) });
    }
    if (path === base + '/git/commits') {
      const sha = gitSha(body);
      state.commits.push({ sha, ...body });
      return Response.json({ sha });
    }
    if (path.startsWith(base + '/git/ref/')) {
      const sha = state.refs.get('refs/' + path.slice((base + '/git/ref/').length));
      return sha ? Response.json({ object: { sha } }) : Response.json({}, { status: 404 });
    }
    if (path === base + '/git/refs') {
      state.refs.set(body.ref, body.sha);
      return Response.json({ object: { sha: body.sha } });
    }
    if (path === base + '/pulls' && method === 'POST') {
      const pull = { number: 901, html_url: 'https://github.com/Neuralwiz/nyaninja/pull/901', title: body.title,
        head: { ref: body.head, sha: state.refs.get('refs/heads/' + body.head) }, base: { ref: body.base, sha: commitSha } };
      state.pulls.push(pull);
      return Response.json(pull);
    }
    if (path === base + '/pulls') return Response.json(state.pulls);
    if (path.startsWith(base + '/commits/')) return Response.json({ sha: commitSha, commit: { tree: { sha: treeSha } } });
    return null;
  };
  return { state, handle };
}

function githubAndModelFetch({ commitSha, treeSha, decide, github = null }) {
  return async (url, init = {}) => {
    const href = String(url);
    if (href.startsWith('https://api.github.com/')) {
      const routed = github && !href.includes('/tarball/') ? github.handle(href, init) : null;
      if (routed) return routed;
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
      const next = await decide(body.input ?? []);
      return new Response('data: ' + JSON.stringify({
        type: 'response.completed',
        response: { model: 'grok-4.3', usage: { input_tokens: 200, output_tokens: 40, total_tokens: 240 }, output: [next] }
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

async function fileSha(computer, path) {
  const file = await computer.readProductSourceFile({ path, offset: 0, maxChars: 24000 });
  return file.sha256;
}

function publishArgs(computer, patchSha256) {
  return {
    accountId: '42', repository: 'Neuralwiz/nyaninja', baseSha: computer.commitSha,
    patchPath: 'self-repair/nyaninja-' + computer.commitSha.slice(0, 12) + '.patch', patchSha256,
    title: 'Count product_source_checkout as a Linux mutation',
    body: 'Updates src/core/computer-working-set.mjs and test/unified-execution-identity.test.mjs.'
  };
}

async function runAcceptance(t, options = {}) {
  const storage = projectStorage();
  storage.setAlarm = async () => {};
  storage.getAlarm = async () => null;
  storage.deleteAlarm = async () => {};
  const coordinator = new RepairCoordinator({ storage }, {
    RUNNER_RECEIPT_SIGNING_KEY: Buffer.alloc(32, 7).toString('base64'),
    ...(options.writeback ? { CONNECTION_VAULT_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64') } : {})
  });
  const computer = makeComputer();
  const github = options.writeback ? writebackGitHub(computer) : null;
  if (github) {
    await coordinator.putProjectConnectionCredential({
      projectId: PROJECT_ID, provider: 'github', accountId: '42',
      credentials: { accessToken: 'ghu_fixture_token_123456' }, scopes: [], subject: 'Neuralwiz'
    });
  }
  let followUp = null;
  let modelCalls = 0;
  const decide = async input => {
    modelCalls += 1;
    if (followUp) return followUp(input);
    if (typeof options.decide === 'function') {
      return options.decide({ input, computer, modelCalls });
    }
    const source = readFileSync(join(computer.checkout, 'src/core/computer-working-set.mjs'), 'utf8');
    const testSource = readFileSync(join(computer.checkout, 'test/unified-execution-identity.test.mjs'), 'utf8');
    if (modelCalls === 1) {
      return call('project_register_requirements', {
        objectives: [{
          id: 'working-set-repair',
          sourceText: 'product_source_checkout is missing from LINUX_MUTATION_TOOLS',
          outcome: 'The source and locking test are patched and independently verified.',
          importance: 1
        }]
      }, 'register');
    }
    if (modelCalls === 2) {
      return call('product_source_checkout', {
        repository: 'Neuralwiz/nyaninja',
        ref: computer.commitSha
      }, 'checkout');
    }
    if (modelCalls === 3) {
      return call('terminal_exec', {
        command: 'cat src/core/computer-working-set.mjs && cat test/unified-execution-identity.test.mjs && node --test test/unified-execution-identity.test.mjs',
        cwd: '/opt/nyaninja-source'
      }, 'baseline');
    }
    const called = name => input.some(item => item?.type === 'function_call' && item.name === name);
    if (options.invalidThenPolicy && !called('mission_laboratory_verify')) {
      return call('mission_laboratory_verify', { commitSha: computer.commitSha }, 'bad-args');
    }
    if (options.invalidThenPolicy && !input.some(item => item?.type === 'function_call' && item.name === 'mission_laboratory_construct' &&
        String(item.arguments ?? '').includes('wrangler.jsonc'))) {
      return call('mission_laboratory_construct', {
        commitSha: computer.commitSha,
        allowedWritePaths: ['wrangler.jsonc'],
        edits: [{
          path: 'wrangler.jsonc',
          expectedSha256: await fileSha(computer, 'wrangler.jsonc'),
          oldString: 'nyaninja-repair-control',
          newString: 'mutated-worker'
        }]
      }, 'policy');
    }
    if (options.failFirstCandidate && source === SOURCE_BUG && testSource === TEST_BUG &&
        !input.some(item => item?.type === 'function_call' && String(item.arguments ?? '').includes('unrelated_tool'))) {
      return call('mission_laboratory_construct', {
        commitSha: computer.commitSha,
        allowedWritePaths: ['src/core/computer-working-set.mjs', 'test/unified-execution-identity.test.mjs'],
        edits: [
          {
            path: 'src/core/computer-working-set.mjs',
            expectedSha256: await fileSha(computer, 'src/core/computer-working-set.mjs'),
            oldString: "'mission_laboratory_construct'",
            newString: "'mission_laboratory_construct',\n  'product_source_checkout', 'unrelated_tool'"
          },
          {
            path: 'test/unified-execution-identity.test.mjs',
            expectedSha256: await fileSha(computer, 'test/unified-execution-identity.test.mjs'),
            oldString: 'assert.equal(isLinuxComputerMutation({ kind: \'tool\', name: \'product_source_checkout\' }), false);',
            newString: 'assert.equal(isLinuxComputerMutation({ kind: \'tool\', name: \'product_source_checkout\' }), false);\n  assert.equal(isLinuxComputerMutation({ kind: \'tool\', name: \'unrelated_tool\' }), true);'
          }
        ]
      }, 'candidate-a');
    }
    if (options.failFirstCandidate && source === SOURCE_WRONG) {
      const tested = computer.commands.filter(command => command.includes('node --test test/unified-execution-identity.test.mjs')).length;
      if (tested < 2) {
        return call('terminal_exec', {
          command: 'node --test test/unified-execution-identity.test.mjs',
          cwd: '/opt/nyaninja-source'
        }, 'fail-a');
      }
      return call('terminal_exec', {
        command: 'git checkout -- src/core/computer-working-set.mjs test/unified-execution-identity.test.mjs',
        cwd: '/opt/nyaninja-source'
      }, 'rollback-a');
    }
    if (source === SOURCE_BUG && testSource === TEST_BUG) {
      return call('mission_laboratory_construct', {
        commitSha: computer.commitSha,
        allowedWritePaths: ['src/core/computer-working-set.mjs', 'test/unified-execution-identity.test.mjs'],
        edits: [
          {
            path: 'src/core/computer-working-set.mjs',
            expectedSha256: await fileSha(computer, 'src/core/computer-working-set.mjs'),
            oldString: "'mission_laboratory_construct'",
            newString: "'mission_laboratory_construct',\n  'product_source_checkout'"
          },
          {
            path: 'test/unified-execution-identity.test.mjs',
            expectedSha256: await fileSha(computer, 'test/unified-execution-identity.test.mjs'),
            oldString: '}), false);',
            newString: '}), true);'
          }
        ]
      }, 'construct-b');
    }
    if (source === SOURCE_FIX && testSource === TEST_FIX) {
      const postTests = computer.commands.filter(command => command.includes('node --test test/unified-execution-identity.test.mjs')).length;
      if (postTests < (options.failFirstCandidate ? 3 : 2)) {
        return call('terminal_exec', {
          command: 'node --test test/unified-execution-identity.test.mjs',
          cwd: '/opt/nyaninja-source'
        }, 'pass-test');
      }
      if (!computer.commands.some(command => command.includes('PATH_OUT="self-repair/nyaninja-'))) {
        return call('product_source_save_patch', {}, 'save');
      }
      const identity = await computer.inspectProductSourceIdentity();
      const verified = input.some(item => item?.type === 'function_call' && item.name === 'mission_laboratory_verify' &&
        String(item.arguments ?? '').includes('candidateId'));
      if (!verified && options.writeback && !called('github_writeback_publish')) {
        return call('github_writeback_publish', publishArgs(computer, identity.patchSha256), 'premature-publish');
      }
      if (!verified) {
        return call('mission_laboratory_verify', {
          commitSha: computer.commitSha,
          allowedWritePaths: ['src/core/computer-working-set.mjs', 'test/unified-execution-identity.test.mjs'],
          candidateId: 'working-set-linux-mutation',
          acceptanceTests: ['test/unified-execution-identity.test.mjs'],
          verificationScope: 'focused'
        }, 'verify');
      }
      if (!input.some(item => item?.type === 'function_call' && item.name === 'mission_laboratory_export')) {
        return call('mission_laboratory_export', { commitSha: computer.commitSha }, 'export');
      }
      if (options.writeback && !called('mission_laboratory_writeback_prepare')) {
        return call('mission_laboratory_writeback_prepare', {
          accountId: '42', commitSha: computer.commitSha,
          patchPath: 'self-repair/nyaninja-' + computer.commitSha.slice(0, 12) + '.patch',
          patchSha256: identity.patchSha256
        }, 'prepare');
      }
      if (options.writeback && !input.some(item => item?.call_id === 'request-publish')) {
        return call('github_writeback_publish', publishArgs(computer, identity.patchSha256), 'request-publish');
      }
      if (options.leavePlanOpen) {
        return call('update_plan', {
          plan: [
            { title: 'Patch source and locking test', status: 'done' },
            { title: 'Publish the verified patch after owner approval', status: 'pending' }
          ],
          nextStep: 'Wait for owner approval before writeback.'
        }, 'open-plan');
      }
      return answer('Independent Laboratory verification passed for patch ' + identity.patchSha256 + '.');
    }
    return answer('Repair evidence is incomplete.');
  };

  t.mock.method(globalThis, 'fetch', githubAndModelFetch({
    commitSha: computer.commitSha, treeSha: computer.treeSha, decide, github
  }));
  const sandboxCalls = [];
  const env = {
    XAI_API_KEY: 'xai-test-secret',
    RECEIPT_SIGNING_KEY_CONFIGURED: true,
    GAME_ASSETS: { get: async () => null },
    REPAIR_COORDINATOR: { getByName: () => coordinator },
    NYANINJA_EXECUTION: { getByName: () => computer },
    NYANINJA_REPAIR_SANDBOX: {
      getByName: () => ({
        async evaluateRevisionCandidate({ contract, patchBase64 }) {
          sandboxCalls.push({ patchSha256: contract.patchSha256, commitSha: contract.commitSha });
          const isolated = mkdtempSync(join(tmpdir(), 'nyaninja-lab-eval-e2e-'));
          try {
            mkdirSync(join(isolated, 'src/core'), { recursive: true });
            mkdirSync(join(isolated, 'test'), { recursive: true });
            writeFileSync(join(isolated, 'src/core/computer-working-set.mjs'), SOURCE_BUG);
            writeFileSync(join(isolated, 'test/unified-execution-identity.test.mjs'), TEST_BUG);
            writeFileSync(join(isolated, 'package.json'), '{ "type": "module" }\n');
            spawnSync('git', ['init'], { cwd: isolated });
            const patch = Buffer.from(patchBase64, 'base64');
            writeFileSync(join(isolated, 'candidate.patch'), patch);
            const applied = spawnSync('git', ['apply', 'candidate.patch'], { cwd: isolated, encoding: 'utf8' });
            if (applied.status !== 0) return { status: 'failed', testPassed: false, reason: 'PATCH_APPLY_FAILED', independent: true, evaluatorId: 'NyaNinjaRepairSandbox' };
            const tested = runMapped('node --test test/unified-execution-identity.test.mjs', isolated);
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
  };
  const chat = async (clientMessageId, message) => {
    const response = await handleRepairControlRequest(new Request('https://repair.example/api/chat', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-nyaninja-project-key': PROJECT_KEY,
        'cf-connecting-ip': '198.51.100.42'
      },
      body: JSON.stringify({ projectId: PROJECT_ID, missionId: MISSION_ID, clientMessageId, message, webSearch: false })
    }), env);
    const stream = await response.text();
    const done = stream.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
      .findLast(item => item.runId && item.projectOutcome);
    const rows = done?.runId ? await coordinator.listJournalEntries({ prefix: 'run:' + done.runId + ':' }) : [];
    return { response, stream, done, rows };
  };
  const { response, stream, done, rows } = await chat(options.clientMessageId ?? 'saved-patch-e2e-0001',
    'In Neuralwiz/nyaninja, product_source_checkout is missing from LINUX_MUTATION_TOOLS in src/core/computer-working-set.mjs, and test/unified-execution-identity.test.mjs locks in the wrong behaviour. Fix both files and independently verify the saved patch.');
  const resume = (clientMessageId, message, next) => { followUp = next; return chat(clientMessageId, message); };
  return { response, stream, done, rows, computer, modelCalls, sandboxCalls, coordinator, github, env, resume };
}

test('saved-patch Laboratory chain delivers one independently verified repair of source and test', async t => {
  if (process.platform !== 'linux' || spawnSync('python3', ['--version']).status !== 0) {
    return t.skip('Requires Linux and Python');
  }
  const result = await runAcceptance(t);
  t.after(() => rmSync(result.computer.root, { recursive: true, force: true }));
  assert.equal(result.response.status, 200, result.stream.slice(-2000));
  const saved = [...result.rows].reverse().find(row => row.name === 'product_source_save_patch' && row.output?.status === 'saved');
  const verified = [...result.rows].reverse().find(row => row.name === 'mission_laboratory_verify' && row.output?.verification === 'passed');
  const exported = [...result.rows].reverse().find(row => row.name === 'mission_laboratory_export' && row.status === 'ok');
  const outcome = composeMissionOutcomeVerification({
    receipts: result.rows,
    executionStatus: result.done?.status,
    projectId: PROJECT_ID,
    missionId: MISSION_ID
  });
  assert.equal(readFileSync(join(result.computer.checkout, 'src/core/computer-working-set.mjs'), 'utf8'), SOURCE_FIX);
  assert.equal(readFileSync(join(result.computer.checkout, 'test/unified-execution-identity.test.mjs'), 'utf8'), TEST_FIX);
  assert.equal(result.computer.writes.filter(path => path === 'src/core/computer-working-set.mjs').length, 1);
  assert.equal(result.computer.writes.filter(path => path === 'test/unified-execution-identity.test.mjs').length, 1);
  assert.ok(saved?.output?.sha256);
  assert.equal(verified?.output?.patchSha256 ?? verified?.output?.result?.patchSha256 ?? saved.output.sha256, saved.output.sha256);
  assert.ok(exported);
  assert.equal(outcome.independentVerification, 'passed');
  assert.ok(outcome.independentReceiptId);
  assert.equal(outcome.verifierResultDigest, saved.output.sha256);
  assert.equal(outcome.compositeDelivery, true);
  assert.ok(outcome.resultDigest);
  assert.ok(outcome.deliveredResultDigest);
  assert.equal(result.rows.some(row => row.status === 'unknown' && row.name === 'mission_laboratory_construct'), false);
  assert.equal(result.rows.some(row => row.output?.reason === 'EFFECT_RECONCILIATION_REQUIRED'), false);
  assert.ok(result.modelCalls <= 12, 'model turns ' + result.modelCalls);
  const mission = await result.coordinator.getMission({ projectId: PROJECT_ID, missionId: MISSION_ID });
  const runtimeOutcome = composeMissionOutcomeVerification({
    receipts: result.rows,
    executionStatus: result.done?.status,
    projectId: PROJECT_ID,
    missionId: MISSION_ID,
    planDigest: mission.planDigest,
    requiredTaskIds: mission.compiledPlan.tasks.map(task => task.id),
    committedDelivery: true,
    chainIntegrity: 'verified',
    planLineage: missionPlanLineage(await result.coordinator.listMissionEvents({ projectId: PROJECT_ID, missionId: MISSION_ID }), mission.planDigest)
  });
  assert.equal(runtimeOutcome.outcomeVerification, 'passed');
  assert.equal(runtimeOutcome.compositeDelivery, true);
  assert.equal(result.done.status, 'completed');
  assert.equal(result.done.deliveryStatus, 'verified');
  assert.equal(result.rows.some(row => row.name === 'finish_guard'), false);
  assert.equal(result.done.outcomeVerification, 'passed');
  assert.equal(result.done.planDigest, mission.planDigest);
  assert.equal(result.done.missionId, MISSION_ID);
  assert.equal(result.done.projectId, PROJECT_ID);
  assert.equal(result.done.resultDigest, runtimeOutcome.resultDigest);
  assert.equal(Number.isFinite(result.done.durationMs) && result.done.durationMs >= 0, true);
  t.diagnostic(JSON.stringify({
    modelCalls: result.modelCalls,
    toolCalls: result.rows.filter(row => row.kind === 'tool').length,
    patchSha256: saved.output.sha256,
    independentReceiptId: outcome.independentReceiptId,
    compositeDelivery: runtimeOutcome.compositeDelivery,
    resultDigest: runtimeOutcome.resultDigest,
    deliveredResultDigest: runtimeOutcome.deliveredResultDigest,
    verifierResultDigest: runtimeOutcome.verifierResultDigest,
    status: result.done?.status,
    deliveryStatus: result.done?.deliveryStatus ?? null,
    outcomeVerification: result.done?.outcomeVerification ?? null,
    planDigest: result.done?.planDigest ?? null,
    durationMs: result.done?.durationMs ?? null,
    runCostUsd: result.done?.runCostUsd ?? null
  }));
});

test('failed candidate A rolls back, candidate B verifies, and policy or argument rejection stays blocked', async t => {
  if (process.platform !== 'linux' || spawnSync('python3', ['--version']).status !== 0) {
    return t.skip('Requires Linux and Python');
  }
  const result = await runAcceptance(t, {
    failFirstCandidate: true,
    invalidThenPolicy: true,
    clientMessageId: 'saved-patch-e2e-negative'
  });
  t.after(() => rmSync(result.computer.root, { recursive: true, force: true }));
  assert.equal(result.response.status, 200, result.stream.slice(-2000));
  const invalid = result.rows.find(row => row.name === 'mission_laboratory_verify' &&
    (row.status === 'blocked' || row.output?.reason === 'MISSION_TOOL_ARGUMENTS_INVALID' || row.output?.reason === 'TOOL_ARGUMENTS_INVALID'));
  const policy = result.rows.find(row => row.name === 'mission_laboratory_construct' &&
    (row.output?.reason === 'PROTECTED_PATH' || row.output?.failureCode === 'PROTECTED_PATH' || row.output?.error === 'PROTECTED_PATH'));
  assert.ok(invalid, 'invalid Laboratory arguments must be recorded');
  assert.notEqual(invalid.status, 'unknown');
  assert.ok(policy, 'protected deploy path must be rejected');
  assert.notEqual(policy.status, 'unknown');
  assert.equal(readFileSync(join(result.computer.checkout, 'wrangler.jsonc'), 'utf8'), '{ "name": "nyaninja-repair-control" }\n');
  assert.equal(readFileSync(join(result.computer.checkout, 'src/core/computer-working-set.mjs'), 'utf8'), SOURCE_FIX);
  assert.equal(result.rows.some(row => row.output?.reason === 'EFFECT_RECONCILIATION_REQUIRED'), false);
});

test('an open mandatory plan step prevents a false completed delivery', async t => {
  if (process.platform !== 'linux' || spawnSync('python3', ['--version']).status !== 0) {
    return t.skip('Requires Linux and Python');
  }
  const result = await runAcceptance(t, { leavePlanOpen: true, clientMessageId: 'saved-patch-e2e-open-plan' });
  t.after(() => rmSync(result.computer.root, { recursive: true, force: true }));
  assert.equal(result.response.status, 200, result.stream.slice(-2000));
  assert.notEqual(result.done?.status, 'completed');
});

test('chat self-engineering publishes only the independently verified patch after owner approval', async t => {
  if (process.platform !== 'linux' || spawnSync('python3', ['--version']).status !== 0) {
    return t.skip('Requires Linux and Python');
  }
  const result = await runAcceptance(t, { writeback: true, clientMessageId: 'saved-patch-writeback-1' });
  t.after(() => rmSync(result.computer.root, { recursive: true, force: true }));
  assert.equal(result.response.status, 200, result.stream.slice(-2000));
  const publishes = result.rows.filter(row => row.name === 'github_writeback_publish');
  const premature = publishes[0];
  assert.ok(premature, 'premature publish attempt is journaled');
  assert.match(JSON.stringify(premature.output), /GITHUB_WRITEBACK_VERIFICATION_REQUIRED/);
  const prepared = result.rows.find(row => row.name === 'mission_laboratory_writeback_prepare');
  assert.equal(prepared?.output?.verification, 'passed', JSON.stringify(prepared?.output));
  assert.equal(prepared.output.status, 'prepared');
  const patchSha256 = prepared.output.patchSha256;
  const approval = result.done.ownerApprovals.find(item => item.toolName === 'github_writeback_publish');
  assert.ok(approval, JSON.stringify(publishes.map(row => [row.status, row.output])));
  assert.deepEqual(result.github.state.writes, []);

  const approved = await handleRepairControlRequest(new Request(
    'https://repair.example/v1/projects/' + PROJECT_ID + '/missions/' + MISSION_ID + '/permits/' + approval.permitId + '/approve', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-nyaninja-project-key': PROJECT_KEY },
      body: JSON.stringify({ actionDigest: approval.actionDigest })
    }), result.env);
  assert.equal(approved.status, 200, await approved.text());

  const args = publishArgs(result.computer, patchSha256);
  const second = await result.resume('saved-patch-writeback-2', 'I approved the writeback. Publish the verified patch.', input => {
    const called = name => input.some(item => item?.type === 'function_call' && item.name === name);
    if (!called('github_writeback_publish')) return call('github_writeback_publish', args, 'publish');
    if (!called('github_writeback_verify')) {
      return call('github_writeback_verify', { accountId: '42', writebackId: prepared.output.writebackId }, 'verify-writeback');
    }
    return answer('Opened pull request 901 for the verified patch.');
  });
  assert.equal(second.response.status, 200, second.stream.slice(-2000));
  const published = second.rows.find(row => row.name === 'github_writeback_publish');
  assert.equal(published?.output?.status, 'published', JSON.stringify(published?.output));
  assert.equal(published.missionId, MISSION_ID);
  assert.equal(published.output.patchSha256, patchSha256);
  assert.equal(published.output.defaultBranchUpdated, false);
  const { state } = result.github;
  assert.equal(state.commits.length, 1);
  assert.deepEqual(state.commits[0].parents, [result.computer.commitSha]);
  assert.deepEqual([...state.refs.keys()], ['refs/heads/' + prepared.output.headBranch]);
  const tree = Object.fromEntries(state.trees[0].tree.map(entry => [entry.path, state.blobs.get(entry.sha)]));
  assert.deepEqual(tree, {
    'src/core/computer-working-set.mjs': SOURCE_FIX,
    'test/unified-execution-identity.test.mjs': TEST_FIX
  });
  const readback = second.rows.find(row => row.name === 'github_writeback_verify');
  assert.equal(readback?.output?.branchMatches, true, JSON.stringify(readback?.output));
  assert.equal(readback.output.verified, false);
  assert.equal(readback.output.checks.status, 'not_run');
  const permit = await result.coordinator.getOwnerPermit({ permitId: approval.permitId, projectId: PROJECT_ID, ownerId: PROJECT_ID });
  assert.equal(permit.status, 'consumed');
  assert.equal(published.output.laboratoryVerification?.status, 'passed');
  assert.equal(published.output.laboratoryVerification.taskId, 'laboratory-verify-1');
  assert.equal(second.rows.some(row => row.name === 'mission.task_reverified'), false);
  assert.notEqual(second.done.deliveryStatus, 'verification_failed');
  assert.equal(second.done.answer, 'Opened pull request 901 for the verified patch.');
  assert.equal(second.done.chainIntegrity, 'verified');
  assert.ok(second.done.remainingLimitations.includes('pull_request_awaiting_review'));
  assert.equal(second.done.projectOutcome.nextStep, 'review_pull_request');
  const history = await handleRepairControlRequest(new Request(
    'https://repair.example/v1/projects/' + PROJECT_ID + '/missions/' + MISSION_ID + '/chat',
    { headers: { 'x-nyaninja-project-key': PROJECT_KEY } }), result.env);
  assert.equal((await history.json()).messages.at(-1).projectOutcome.nextStep, 'review_pull_request');
  assert.ok(second.done.remainingLimitations.includes('github_checks_not_run'));
  t.diagnostic(JSON.stringify({
    firstTurn: { status: result.done.status, deliveryStatus: result.done.deliveryStatus, modelCalls: result.done.progress?.modelCalls, durationMs: result.done.durationMs, costUsd: result.done.runCostUsd },
    secondTurn: { status: second.done.status, deliveryStatus: second.done.deliveryStatus, modelCalls: second.done.progress?.modelCalls, durationMs: second.done.durationMs, costUsd: second.done.runCostUsd, chainIntegrity: second.done.chainIntegrity, limitations: second.done.remainingLimitations },
    pullRequest: published.output.pullRequestUrl
  }));
});
