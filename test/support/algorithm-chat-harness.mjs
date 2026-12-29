import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { handleRepairControlRequest } from '../../src/runner/worker-api.mjs';

await import('./cloudflare-stubs.mjs');
const { projectStorage } = await import('./project-storage.mjs');
const { RepairCoordinator } = await import('../../src/runner/repair-coordinator.mjs');
const { NyaNinjaRepairSandbox } = await import('../../src/runner/repair-sandbox-agent.mjs');

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const PROJECT_ID = 'a7'.repeat(16);
const PROJECT_KEY = 'b'.repeat(64);
const sha256 = value => createHash('sha256').update(value).digest('hex');

export const isolationAvailable = spawnSync('bwrap', [
  '--unshare-user', '--unshare-pid', '--unshare-net', '--disable-userns', '--ro-bind', '/', '/', '/bin/true'
]).status === 0 &&
  spawnSync('python3', ['--version']).status === 0 && spawnSync('timeout', ['--version']).status === 0;

function nodeRoot() {
  const dir = path.dirname(process.execPath);
  return dir.startsWith('/usr') || dir === '/bin' ? null : dir;
}

/** The production repair sandbox class, with a local process standing in for the container. */
export function localRepairSandbox() {
  const evaluations = [];
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_CHANNEL_FD;
  const container = {
    running: true,
    images: { base: 'local' },
    async setInactivityTimeout() {},
    async start() { container.running = true; },
    async exec(argv, { stdin } = {}) {
      const mapped = argv.map(arg => arg === '/usr/local/bin/node' ? process.execPath : arg);
      const bwrap = mapped.indexOf('bwrap');
      if (bwrap >= 0 && nodeRoot()) mapped.splice(bwrap + 1, 0, '--ro-bind-try', nodeRoot(), nodeRoot());
      const child = spawn(mapped[0], mapped.slice(1), { cwd: tmpdir(), env });
      if (stdin) Readable.fromWeb(stdin).pipe(child.stdin); else child.stdin.end();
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
  const rows = new Map([['nyaninja:repair-sandbox:network-policy:v1', 'deny-public-egress-v1']]);
  const sandbox = Object.create(NyaNinjaRepairSandbox.prototype);
  sandbox.ctx = { container, storage: { get: async key => rows.get(key), put: async (key, value) => { rows.set(key, value); } } };
  sandbox.startPromise = null;
  return {
    evaluations,
    async evaluateLaboratoryCandidate(input) {
      const result = await sandbox.evaluateLaboratoryCandidate(input);
      evaluations.push(result);
      return result;
    }
  };
}

/** In-memory stand-in for the GAME_ASSETS R2 binding. */
export function localAssetBucket() {
  const objects = new Map();
  const view = key => {
    const row = objects.get(key);
    if (!row) return null;
    const copy = () => row.bytes.slice().buffer;
    return { key, size: row.bytes.byteLength, customMetadata: row.customMetadata, httpMetadata: row.httpMetadata,
      body: new Blob([row.bytes]).stream(), arrayBuffer: async () => copy(), text: async () => new TextDecoder().decode(row.bytes) };
  };
  return {
    objects,
    async put(key, value, options = {}) {
      const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value instanceof ArrayBuffer ? value : ArrayBuffer.isView(value) ? value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) : await new Response(value).arrayBuffer());
      objects.set(key, { bytes, customMetadata: options.customMetadata ?? {}, httpMetadata: options.httpMetadata ?? {} });
      return view(key);
    },
    async get(key) { return view(key); },
    async head(key) { return view(key); },
    async delete(key) { objects.delete(key); }
  };
}

export function localCoordinator({ bucket = null, budgetUsd = null } = {}) {
  const storage = projectStorage();
  storage.setAlarm = async () => {};
  storage.getAlarm = async () => null;
  storage.deleteAlarm = async () => {};
  return new RepairCoordinator({ storage }, {
    RUNNER_RECEIPT_SIGNING_KEY: Buffer.alloc(32, 7).toString('base64'),
    ...(bucket ? { GAME_ASSETS: bucket } : {}),
    ...(budgetUsd != null ? { MISSION_MODEL_COST_BUDGET_USD: String(budgetUsd) } : {})
  });
}

export async function localExecution({ blender = false } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'nyaninja-algo-chat-'));
  const workspace = path.join(root, 'workspace');
  mkdirSync(workspace);
  const previewSha = sha256(await readFile(path.join(repoRoot, 'container/glb-preview.py')));
  const commands = [];
  return {
    workspace,
    commands,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
    async setWorkspaceManifest() {},
    async readTerminalSessionCwd() { return '/workspace'; },
    async observeComputer() {
      return {
        schema: 'nyaninja/linux-computer-observation/v1',
        cpuSlots: 2, availableMemoryBytes: 512 * 1024 * 1024, diskFreeBytes: 1024 ** 3, diskTotalBytes: 2 * 1024 ** 3,
        os: 'linux', arch: 'x64', jobs: [], snapshotId: 'snap-algorithm-chat',
        toolchain: [
          { name: 'python3', available: true, version: '3', path: '/usr/bin/python3' },
          { name: 'blender', available: blender, version: blender ? '4.0.2' : null, path: blender ? '/usr/bin/blender' : null }
        ],
        blenderAvailable: blender,
        previewScriptSha256: previewSha,
        compatibility: { compatible: blender, reason: blender ? null : 'EXECUTION_CAPABILITY_MISSING' },
        executionIdentity: { schema: 'nyaninja/execution-identity/v1', blenderAvailable: blender, previewScriptSha256: previewSha }
      };
    },
    async executeTerminal({ command }, snapshot) {
      commands.push(command);
      for (const file of snapshot?.files ?? []) {
        const absolute = path.join(workspace, file.path);
        await mkdir(path.dirname(absolute), { recursive: true });
        await writeFile(absolute, file.content);
      }
      const ran = await new Promise((resolve, reject) => {
        const child = spawn('bash', ['-c', String(command).replaceAll('/workspace', workspace).replaceAll('/usr/local/bin/engine-export-glb.py', path.join(repoRoot, 'scripts/engine-export-glb.py'))], { cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk; });
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.on('error', reject);
        child.on('close', exitCode => resolve({ exitCode, stdout, stderr }));
      });
      const workspaceFiles = [];
      const walk = async (dir, prefix = '') => {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const relative = prefix ? prefix + '/' + entry.name : entry.name;
          const absolute = path.join(dir, entry.name);
          if (entry.isDirectory()) { if (entry.name !== '__pycache__') await walk(absolute, relative); }
          else {
            const content = await readFile(absolute);
            if (content.includes(0) || content.length > 256 * 1024) continue;
            workspaceFiles.push({ path: relative, content: content.toString('utf8'), sha256: sha256(content) });
          }
        }
      };
      await walk(workspace);
      let capturedFiles = [];
      try {
        const result = await readFile(path.join(workspace, 'assets/application/result.json'), 'utf8');
        capturedFiles = [{ path: '/workspace/assets/application/result.json', content: result }];
      } catch {}
      return { ...ran, success: ran.exitCode === 0, session: { cwd: '/workspace' }, workspaceFiles, workspaceExportComplete: true, capturedFiles };
    }
  };
}

let messageCounter = 0;

/** Drive the production chat endpoint with fixture model responses. */
export async function runFixtureChat({ coordinator, execution, sandbox, missionId, message, decide, maxSteps = 16, connectingIp = '198.51.100.77', bucket = null, usage = null, maxMissionCostUsd = undefined }) {
  const originalFetch = globalThis.fetch;
  const offered = new Set();
  const outputs = [];
  const inputs = [];
  let steps = 0;
  globalThis.fetch = async (url, init = {}) => {
    if (!String(url).includes('api.x.ai')) throw new Error('UNEXPECTED_FETCH ' + url);
    // The independent visual critic uses chat/completions. It must not consume a
    // fixture Operator turn, and a fixture must not invent a passed assessment.
    if (String(url).includes('/chat/completions')) {
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ visualQuality: 'not_run', dimensions: {}, findings: [] }) } }],
        usage: { cost_in_usd_ticks: 0 }
      }), { headers: { 'content-type': 'application/json' } });
    }
    const body = JSON.parse(init.body);
    for (const tool of body.tools ?? []) offered.add(tool.name ?? tool.function?.name);
    const input = body.input ?? [];
    inputs.push(input);
    const last = [...input].reverse().find(entry => entry?.type === 'function_call_output');
    let latest = null;
    if (last) {
      try { latest = JSON.parse(last.output); } catch { latest = { raw: last.output }; }
      if (!outputs.some(item => item.callId === last.call_id)) outputs.push({ callId: last.call_id, value: latest });
    }
    steps += 1;
    const next = steps > maxSteps ? null : await decide({ step: steps, latest, input, tools: (body.tools ?? []).map(tool => tool.name) });
    const output = next
      ? { type: 'function_call', name: next.name, arguments: JSON.stringify(next.args ?? {}), call_id: 'fixture-' + missionId + '-' + steps }
      : { type: 'message', content: [{ type: 'output_text', text: 'Fixture run finished.' }] };
    return new Response('data: ' + JSON.stringify({
      type: 'response.completed',
      response: { model: 'grok-4.3', usage: usage ?? { input_tokens: 200, output_tokens: 40, total_tokens: 240 }, output: [output] }
    }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    messageCounter += 1;
    const response = await handleRepairControlRequest(new Request('https://repair.example/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-nyaninja-project-key': PROJECT_KEY, 'cf-connecting-ip': connectingIp },
      body: JSON.stringify({ projectId: PROJECT_ID, missionId, clientMessageId: 'algorithm-chat-' + String(messageCounter).padStart(6, '0'), message, webSearch: false, maxMissionCostUsd })
    }), {
      XAI_API_KEY: 'xai-test-secret',
      RECEIPT_SIGNING_KEY_CONFIGURED: true,
      GAME_ASSETS: bucket ?? { get: async () => null },
      REPAIR_COORDINATOR: { getByName: () => coordinator },
      NYANINJA_EXECUTION: { getByName: () => execution },
      NYANINJA_REPAIR_SANDBOX: { getByName: () => sandbox }
    });
    const stream = await response.text();
    const events = stream.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
    const done = events.findLast(item => item.runId && item.status);
    const receipts = done?.runId ? await coordinator.listJournalEntries({ prefix: 'run:' + done.runId + ':' }) : [];
    return { status: response.status, stream, done, receipts, offered: [...offered], outputs, inputs, modelCalls: steps };
  } finally {
    globalThis.fetch = originalFetch;
  }
}
