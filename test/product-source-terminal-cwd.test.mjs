import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import {
  PRODUCT_SOURCE_ROOT,
  PRODUCT_SOURCE_READY_SCRIPT,
  PRODUCT_SOURCE_IDENTITY_SCRIPT,
  assertVerifiedProductSourceCheckout,
  isProductSourceTerminalCwd,
  productSourceCheckoutModelResult,
  terminalCwdOutsideWorkspaceMessage
} from '../src/runner/product-source-workspace.mjs';
import { validateTerminalCwd } from '../src/runner/terminal-session.mjs';
import { classifyExecutionBlocker, buildExecutionRecoveryInstruction } from '../src/core/execution-recovery.mjs';
import { composeChatOperatorSystemPrompt } from '../src/runner/chat-system-prompt.mjs';
import { wrapLaboratoryToolForChat } from '../src/runner/chat-laboratory-dispatch.mjs';
import { createLaboratoryMissionTools } from '../src/runner/mission-laboratory-bindings.mjs';
import { UPDATE_PLAN_TOOL } from '../src/core/mission-memory.mjs';
import { COMMITTED_MISSION_REQUIRES_DAG_EXECUTION } from '../src/runner/committed-mission-write-guard.mjs';

await import('./support/cloudflare-stubs.mjs');
const { NyaNinjaExecutionAgent, validateTerminalInput } = await import('../src/runner/nyaninja-execution-agent.mjs');

const usable = process.platform !== 'win32' &&
  spawnSync('python3', ['--version']).status === 0 &&
  spawnSync('timeout', ['--version']).status === 0;
const COMMIT = 'a'.repeat(40);

function localComputer() {
  const root = mkdtempSync(path.join(tmpdir(), 'nyaninja-product-cwd-'));
  const workspace = path.join(root, 'workspace');
  const checkout = path.join(root, 'nyaninja-source');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(path.join(checkout, 'src'), { recursive: true });
  writeFileSync(path.join(checkout, 'src', 'marker.txt'), 'product-source-ok\n');
  const env = { ...process.env, NYANINJA_STATE: path.join(root, 'state'), NYANINJA_WORKSPACE: workspace };
  const mapCwd = cwd => {
    if (!cwd || cwd === '/workspace') return workspace;
    if (cwd.startsWith('/workspace/')) return workspace + cwd.slice('/workspace'.length);
    if (cwd === PRODUCT_SOURCE_ROOT) return checkout;
    if (cwd.startsWith(PRODUCT_SOURCE_ROOT + '/')) return checkout + cwd.slice(PRODUCT_SOURCE_ROOT.length);
    return cwd;
  };
  const container = {
    running: true,
    async setInactivityTimeout() {},
    async snapshotContainer() { throw new Error('no snapshots locally'); },
    async exec(argv, { cwd, stdin } = {}) {
      const mappedArgv = argv.map(arg => typeof arg === 'string'
        ? arg.replaceAll('/workspace', workspace).replaceAll(PRODUCT_SOURCE_ROOT, checkout).replaceAll('/opt/nyaninja-missions', path.join(root, 'nyaninja-missions'))
        : arg);
      const child = spawn(mappedArgv[0], mappedArgv.slice(1), { cwd: mapCwd(cwd), env });
      if (stdin) {
        const reader = stdin.getReader();
        const chunks = [];
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) chunks.push(Buffer.from(value));
        }
        child.stdin.end(Buffer.concat(chunks).toString('utf8')
          .replaceAll('/workspace', workspace)
          .replaceAll(PRODUCT_SOURCE_ROOT, checkout)
          .replaceAll('/opt/nyaninja-missions', path.join(root, 'nyaninja-missions')));
      } else child.stdin.end();
      const exitCode = new Promise(resolve => child.on('close', code => resolve(code ?? 1)));
      const collect = stream => new Promise(resolve => {
        const parts = [];
        stream.on('data', part => parts.push(part));
        stream.on('end', () => resolve(new Uint8Array(Buffer.concat(parts))));
      });
      return {
        get stdout() { return Readable.toWeb(child.stdout); },
        get stderr() { return Readable.toWeb(child.stderr); },
        exitCode,
        async output() {
          const [stdout, stderr, code] = await Promise.all([collect(child.stdout), collect(child.stderr), exitCode]);
          return { stdout, stderr, exitCode: code };
        }
      };
    }
  };
  const rows = new Map();
  const agent = Object.create(NyaNinjaExecutionAgent.prototype);
  agent.ctx = {
    container,
    storage: {
      get: async key => rows.get(key),
      put: async (key, value) => { rows.set(key, value); },
      delete: async key => { rows.delete(key); }
    }
  };
  agent.env = { REPAIR_COORDINATOR: { getByName: () => ({ assertMissionRunFence: async () => true }) } };
  agent.terminalQueue = Promise.resolve();
  return { agent, checkout, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('terminal cwd allows /workspace and the product-source checkout, and fails closed elsewhere', () => {
  assert.equal(validateTerminalCwd('/workspace'), '/workspace');
  assert.equal(validateTerminalCwd('/workspace/src'), '/workspace/src');
  assert.equal(validateTerminalCwd(PRODUCT_SOURCE_ROOT), PRODUCT_SOURCE_ROOT);
  assert.equal(validateTerminalCwd(PRODUCT_SOURCE_ROOT + '/src'), PRODUCT_SOURCE_ROOT + '/src');
  assert.equal(isProductSourceTerminalCwd(PRODUCT_SOURCE_ROOT + '/test'), true);
  for (const cwd of ['/etc', '/tmp', '/opt', '/opt/nyaninja-lab', PRODUCT_SOURCE_ROOT + '/../etc', '/workspace/../etc', '/workspaceevil']) {
    assert.throws(() => validateTerminalCwd(cwd), error => {
      assert.match(String(error?.message ?? ''), /TERMINAL_CWD_OUTSIDE_WORKSPACE/);
      assert.match(String(error?.message ?? ''), /\/opt\/nyaninja-source/);
      assert.match(String(error?.message ?? ''), /mission_commit_plan/);
      assert.match(String(error?.message ?? ''), /mission_laboratory_/);
      return true;
    });
  }
  assert.equal(validateTerminalInput({ command: 'pwd', cwd: PRODUCT_SOURCE_ROOT }).cwd, PRODUCT_SOURCE_ROOT);
  assert.throws(() => validateTerminalInput({ command: 'pwd', cwd: '/etc' }), /TERMINAL_CWD_OUTSIDE_WORKSPACE/);
  assert.match(terminalCwdOutsideWorkspaceMessage(), /update_plan does not allocate taskId or claimId/);
});

test('product_source_checkout receipt reports the usable working directory and Laboratory handoff', () => {
  const receipt = productSourceCheckoutModelResult({
    repository: 'Neuralwiz/nyaninja',
    commitSha: COMMIT,
    shallow: true,
    dirtyFiles: 0,
    reused: false
  });
  assert.equal(receipt.root, PRODUCT_SOURCE_ROOT);
  assert.equal(receipt.workingDirectory, PRODUCT_SOURCE_ROOT);
  assert.equal(receipt.terminalCwd, PRODUCT_SOURCE_ROOT);
  assert.match(receipt.next, /terminal_exec/);
  assert.match(receipt.next, /mission_commit_plan/);
  assert.match(receipt.next, /mission_laboratory_/);
  assert.match(receipt.next, /update_plan is display-only/);
  assert.equal(receipt.workspaceImported, false);
});

test('verified product-source inspect is required before treating the checkout cwd as active', () => {
  assert.equal(assertVerifiedProductSourceCheckout({
    status: 'ok', root: PRODUCT_SOURCE_ROOT, commitSha: COMMIT
  }).commitSha, COMMIT);
  assert.throws(() => assertVerifiedProductSourceCheckout({ status: 'missing' }), /PRODUCT_SOURCE_CHECKOUT_REQUIRED/);
  assert.throws(() => assertVerifiedProductSourceCheckout({
    status: 'failed', reason: 'PRODUCT_SOURCE_TEST_LIMIT', root: PRODUCT_SOURCE_ROOT
  }), /PRODUCT_SOURCE_CHECKOUT_REQUIRED/);
  assert.throws(() => assertVerifiedProductSourceCheckout(null), /mission_commit_plan/);
  assert.match(PRODUCT_SOURCE_READY_SCRIPT, /rev-parse/);
  assert.doesNotMatch(PRODUCT_SOURCE_READY_SCRIPT, /PRODUCT_SOURCE_TEST_LIMIT|acceptanceTestDigest|ls-files/);
  assert.match(PRODUCT_SOURCE_IDENTITY_SCRIPT, /diff.*--binary/);
  assert.match(PRODUCT_SOURCE_IDENTITY_SCRIPT, /ls-files.*--others/);
  assert.match(PRODUCT_SOURCE_IDENTITY_SCRIPT, /read_bytes/);
  assert.doesNotMatch(PRODUCT_SOURCE_IDENTITY_SCRIPT, /PRODUCT_SOURCE_TEST_LIMIT|acceptanceTestDigest/);
});

test('terminal_exec can run inside a mapped product-source checkout and still rejects /etc', { skip: !usable }, async () => {
  const { agent, cleanup } = localComputer();
  const missionFence = {
    projectId: 'a'.repeat(32), missionId: 'cwd-test-mission', runId: 'cwd-test-run',
    attemptId: 'cwd-test-attempt', generation: 1
  };
  const snapshot = {
    schema: 'nyaninja/project-execution-snapshot/v1',
    revision: 1,
    files: [],
    totalBytes: 0
  };
  try {
    const listed = await agent.executeTerminal({
      command: 'pwd && cat src/marker.txt',
      cwd: PRODUCT_SOURCE_ROOT,
      timeoutSeconds: 15,
      session: false
    }, snapshot, [], missionFence);
    assert.equal(listed.success, true);
    assert.match(listed.stdout, /product-source-ok/);
    await assert.rejects(
      () => agent.executeTerminal({ command: 'pwd', cwd: '/etc', timeoutSeconds: 10 }, snapshot, [], missionFence),
      /TERMINAL_CWD_OUTSIDE_WORKSPACE/
    );
    await assert.rejects(
      () => agent.executeTerminal({ command: 'pwd', cwd: '/tmp', timeoutSeconds: 10 }, snapshot, [], missionFence),
      /TERMINAL_CWD_OUTSIDE_WORKSPACE/
    );
  } finally {
    cleanup();
  }
});

test('ordinary engineering chat exposes committed Laboratory tools and keeps identity plus DAG write guards', async () => {
  const prompt = composeChatOperatorSystemPrompt({
    promptScope: 'full',
    message: 'Reproduce and fix the bounded bug in Neuralwiz/nyaninja.',
    policyMessage: 'Reproduce and fix the bounded bug in Neuralwiz/nyaninja.',
    repositoryEngineering: true,
    executionReady: true,
    workspaceAvailable: true
  });
  assert.match(prompt, /mission_commit_plan/);
  assert.match(prompt, /mission_laboratory_/);
  assert.match(prompt, /update_plan is display-only/);
  assert.match(prompt, /\/opt\/nyaninja-source/);
  assert.match(UPDATE_PLAN_TOOL.description, /Display-only working memory/);
  assert.match(UPDATE_PLAN_TOOL.description, /cannot allocate taskId\/claimId|does not commit a Mission DAG/);

  const chatRuntime = await readFile(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  assert.match(chatRuntime, /name: 'mission_commit_plan'/);
  assert.match(chatRuntime, /name: 'mission_execute_committed'/);
  assert.match(chatRuntime, /wrapLaboratoryToolForChat/);
  assert.match(chatRuntime, /inspectProductSourceReadiness/);
  assert.match(chatRuntime, /readTerminalSessionCwd/);
  assert.match(chatRuntime, /productSourceCommand/);
  assert.match(chatRuntime, /committedMissionDirectWriteBlock/);
  assert.match(chatRuntime, /COMMITTED_MISSION_REQUIRES_DAG_EXECUTION|committedMissionDirectWriteBlock/);
  assert.equal(COMMITTED_MISSION_REQUIRES_DAG_EXECUTION, 'COMMITTED_MISSION_REQUIRES_DAG_EXECUTION');

  const laboratory = await readFile(new URL('../src/runner/mission-laboratory-bindings.mjs', import.meta.url), 'utf8');
  assert.match(laboratory, /LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED/);
  const checkoutTool = createLaboratoryMissionTools({
    executionAgent: { executeTerminal: async () => ({ success: true, stdout: '' }) },
    projectCoordinator: { getWorkspaceExecutionSnapshot: async () => ({ files: [] }) },
    getMissionFence: () => ({ missionId: 'mission-1' })
  }).find(tool => tool.name === 'mission_laboratory_checkout');
  await assert.rejects(() => checkoutTool.execute({ commitSha: COMMIT }), /LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED/);
  const wrapped = wrapLaboratoryToolForChat(checkoutTool, () => null);
  await assert.rejects(() => wrapped.execute({ commitSha: COMMIT }), /LABORATORY_COMMITTED_TASK_IDENTITY_REQUIRED/);
});

test('cwd denial recovery tells the model the allowed checkout directory and Laboratory path', () => {
  const diagnosis = classifyExecutionBlocker({
    code: 'TOOL_EXECUTION_FAILED',
    toolName: 'terminal_exec',
    message: terminalCwdOutsideWorkspaceMessage()
  });
  assert.equal(diagnosis.category, 'invalid_arguments');
  assert.equal(diagnosis.reason, 'TERMINAL_CWD_OUTSIDE_WORKSPACE');
  const instruction = buildExecutionRecoveryInstruction({
    toolName: 'terminal_exec',
    diagnosis,
    availableTools: ['product_source_checkout', 'mission_commit_plan', 'mission_laboratory_checkout']
  });
  const envelope = JSON.parse(instruction.slice(instruction.indexOf('\n') + 1));
  assert.equal(envelope.schema, 'nyaninja/execution-recovery-envelope/v1');
  assert.match(envelope.hint, /\/opt\/nyaninja-source/);
  assert.match(envelope.hint, /mission_commit_plan/);
  assert.match(envelope.hint, /mission_laboratory_/);
});
