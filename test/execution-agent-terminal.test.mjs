import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';

// Load the real execution agent in Node: Cloudflare's built-in modules are stubbed, the Agent constructor is skipped,
// and the container is a set of real local processes. Everything below runs the agent's own methods.
await import('./support/cloudflare-stubs.mjs');
const { NyaNinjaExecutionAgent } = await import('../src/runner/nyaninja-execution-agent.mjs');
const usable = process.platform !== 'win32' && spawnSync('python3', ['--version']).status === 0 && spawnSync('timeout', ['--version']).status === 0;

function localComputer() {
  const root = mkdtempSync(path.join(tmpdir(), 'nyaninja-computer-'));
  const workspace = path.join(root, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const env = { ...process.env, NYANINJA_STATE: path.join(root, 'state'), NYANINJA_WORKSPACE: workspace };
  const container = {
    running: true,
    async setInactivityTimeout() {},
    async snapshotContainer() { throw new Error('no snapshots locally'); },
    getTcpPort: port => ({ fetch: (input, init) => fetch(new Request(String(input instanceof Request ? input.url : input).replace('//localhost:', '//127.0.0.1:'), input instanceof Request ? input : init)) }),
    async exec(argv, { cwd, stdin } = {}) {
      const child = spawn(argv[0], argv.slice(1), { cwd: cwd === '/workspace' || !cwd ? workspace : cwd, env });
      if (stdin) Readable.fromWeb(stdin).pipe(child.stdin); else child.stdin.end();
      const exitCode = new Promise(resolve => child.on('close', code => resolve(code ?? 1)));
      const collect = stream => new Promise(resolve => { const parts = []; stream.on('data', part => parts.push(part)); stream.on('end', () => resolve(new Uint8Array(Buffer.concat(parts)))); });
      let streams = null;
      return {
        get stdout() { streams ??= 'web'; return Readable.toWeb(child.stdout); },
        get stderr() { return Readable.toWeb(child.stderr); },
        exitCode,
        async output() { const [stdout, stderr, code] = await Promise.all([collect(child.stdout), collect(child.stderr), exitCode]); return { stdout, stderr, exitCode: code }; }
      };
    }
  };
  const rows = new Map();
  const agent = Object.create(NyaNinjaExecutionAgent.prototype);
  agent.ctx = { container, storage: {
    get: async key => rows.get(key),
    put: async (key, value) => { rows.set(key, value); },
    delete: async key => { rows.delete(key); }
  } };
  agent.env = { REPAIR_COORDINATOR: { getByName: () => ({ assertMissionRunFence: async () => true }) } };
  agent.terminalQueue = Promise.resolve();
  return { agent, root, workspace, rows, cleanup: () => { spawnSync('bash', ['-c', 'pkill -f "nyaninja-test-server" || true']); rmSync(root, { recursive: true, force: true }); } };
}
const freePort = () => new Promise(resolve => { const server = net.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); }); });
const serverCommand = (port, host) => 'exec -a nyaninja-test-server python3 -m http.server ' + port + ' --bind ' + host;

test('Mission capacity telemetry is read from the live project container, not model input', { skip: !usable }, async () => {
  const { agent, cleanup } = localComputer();
  try {
    const telemetry = await agent.getMissionConcurrencyTelemetry();
    assert.ok(telemetry.cpuSlots >= 1);
    assert.ok(telemetry.availableMemoryBytes >= 1);
    assert.equal(telemetry.memoryPerTaskBytes, 536870912);
    assert.equal(telemetry.runnerSlots, 6);
    assert.equal(telemetry.activeRunnerJobs, 0);
  } finally { cleanup(); }
});

test('computer observe returns a digest-bound Linux receipt from the live project container', { skip: !usable }, async () => {
  const { agent, cleanup } = localComputer();
  const missionFence = { projectId: 'a'.repeat(32), missionId: 'observe-test-mission', runId: 'observe-test-run', attemptId: 'observe-test-attempt', generation: 1 };
  try {
    const observation = await agent.observeComputer(missionFence);
    assert.equal(observation.schema, 'nyaninja/linux-computer-observation/v1');
    assert.match(observation.digest, /^[a-f0-9]{64}$/);
    assert.ok(observation.cpuSlots >= 1);
    assert.ok(observation.diskTotalBytes >= 1);
    assert.ok(Array.isArray(observation.toolchain));
    assert.equal(observation.toolchain.some(tool => Object.hasOwn(tool, 'command')), false);
    assert.match(observation.imageIdentity, /^[a-f0-9]{64}$/);
    assert.equal(observation.toolchainReused, false);
    const reused = await agent.observeComputer(missionFence);
    assert.equal(reused.toolchainReused, true);
    assert.equal(reused.imageIdentity, observation.imageIdentity);
    assert.deepEqual(reused.toolchain, observation.toolchain);
  } finally { cleanup(); }
});

test('snapshot restore reports that running processes were not preserved', { skip: !usable }, async () => {
  const { agent, root, cleanup } = localComputer();
  const missionFence = { projectId: 'a'.repeat(32), missionId: 'restore-test-mission', runId: 'restore-test-run', attemptId: 'restore-test-attempt', generation: 1 };
  try {
    agent.ctx.container.running = false;
    agent.ctx.container.start = async () => { agent.ctx.container.running = true; };
    await agent.ctx.storage.put('nyaninja:terminal:snapshot:v1', { schema: 'nyaninja/linux-container-snapshot/v1', id: 'snap-restore-1', imageIdentity: null });
    const observation = await agent.observeComputer(missionFence);
    assert.equal(observation.restoredFromSnapshot, true);
    assert.equal(observation.processesPreserved, false);
    assert.equal(observation.toolchainReused, false);
    const later = await agent.observeComputer(missionFence);
    assert.equal(later.restoredFromSnapshot, false);
    assert.equal(later.toolchainReused, true);
  } finally { cleanup(); }
});

test('the chat terminal is a persistent session whose long output keeps its real end', { skip: !usable }, async () => {
  const { agent, workspace, cleanup } = localComputer();
  const missionFence = { projectId: 'a'.repeat(32), missionId: 'terminal-test-mission', runId: 'terminal-test-run', attemptId: 'terminal-test-attempt', generation: 1 };
  try {
    mkdirSync(path.join(workspace, 'app'));
    const first = await agent.executeTerminalSerial({ command: 'cd app && export MODE=dev && echo ok', session: true }, null, [], missionFence);
    assert.equal(first.exitCode, 0);
    assert.equal(first.session.cwd, path.join(workspace, 'app'));
    const second = await agent.executeTerminalSerial({ command: 'pwd && echo $MODE && seq 1 40000 && echo "TOTAL: 2 failed"; exit 1', session: true }, null, [], missionFence);
    assert.equal(second.exitCode, 1);
    assert.match(second.stdout, new RegExp('^' + path.join(workspace, 'app').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\ndev\\n1\\n'));
    assert.match(second.stdout, /TOTAL: 2 failed\n$/);
    assert.equal(second.outputTruncated, true);
    assert.ok(second.stdout.length <= 10_200);
    const fresh = await agent.executeTerminalSerial({ command: 'pwd; echo "[$MODE]"' }, null, [], missionFence);
    assert.equal(fresh.stdout.trim(), workspace + '\n[]', 'build commands (no session) still run fresh in /workspace');
  } finally { cleanup(); }
});

test('terminal execution and background-job logs redact credential-shaped output before returning to tools', { skip: !usable }, async () => {
  const { agent, cleanup } = localComputer();
  const missionFence = { projectId: 'a'.repeat(32), missionId: 'terminal-redaction', runId: 'terminal-redaction-run', attemptId: 'terminal-redaction-attempt', generation: 1 };
  try {
    const command = "printf '%s\\n' 'Bearer very-secret-bearer-token' 'API_KEY=private-terminal-value' 'ordinary-output'";
    const foreground = await agent.executeTerminalSerial({ command, session: true }, null, [], missionFence);
    assert.doesNotMatch(foreground.stdout, /very-secret-bearer-token|private-terminal-value/);
    assert.match(foreground.stdout, /ordinary-output/);

    const background = await agent.manageJobSerial({
      op: 'start', id: 'jfaceb00c', command, waitSeconds: 2
    });
    assert.equal(background.status, 'ok');
    assert.doesNotMatch(background.job.command, /very-secret-bearer-token|private-terminal-value/);
    assert.doesNotMatch(background.log.text, /very-secret-bearer-token|private-terminal-value/);
    assert.match(background.log.text, /ordinary-output/);
  } finally { cleanup(); }
});

test('a background server becomes the browser preview, is reachable through preview.internal and stops cleanly', { skip: !usable }, async () => {
  const { agent, rows, cleanup } = localComputer();
  try {
    const port = await freePort();
    const started = await agent.manageJobSerial({ op: 'start', id: 'ja1b2c3d4', command: serverCommand(port, '0.0.0.0'), port });
    assert.equal(started.status, 'ok');
    assert.equal(started.job.state, 'running');
    assert.deepEqual({ listening: started.preview.listening, reachable: started.preview.reachable, url: started.preview.url }, { listening: true, reachable: true, url: 'http://preview.internal/' });
    assert.equal(rows.get('nyaninja:terminal:preview-port:v1'), port);
    const page = await agent.fetchPreview(new Request('http://preview.internal/?x=1'));
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Directory listing/);
    const listed = await agent.manageJobSerial({ op: 'list' });
    assert.equal(listed.jobs[0].jobId, 'ja1b2c3d4');
    const stopped = await agent.manageJobSerial({ op: 'stop', id: 'ja1b2c3d4' });
    assert.equal(stopped.job.state, 'stopped');
    const gone = await agent.fetchPreview(new Request('http://preview.internal/'));
    assert.equal(gone.status, 502);
    assert.match(await gone.text(), /bind it to 0\.0\.0\.0/);
  } finally { cleanup(); }
});

test('a server bound to 127.0.0.1 only is reported with a fix instead of a silent blank preview', { skip: !usable }, async () => {
  const { agent, cleanup } = localComputer();
  try {
    const port = await freePort();
    const started = await agent.manageJobSerial({ op: 'start', id: 'jb1b2c3d4', command: serverCommand(port, '127.0.0.1'), port });
    assert.equal(started.preview.listening, true);
    assert.equal(started.preview.loopbackOnly, true);
    assert.match(started.preview.hint, /0\.0\.0\.0/);
    await agent.manageJobSerial({ op: 'stop', id: 'jb1b2c3d4' });
  } finally { cleanup(); }
});

test('no preview server registered answers with a clear 503', async () => {
  const { agent, cleanup } = localComputer();
  try {
    const response = await agent.fetchPreview(new Request('http://preview.internal/'));
    assert.equal(response.status, 503);
    assert.match(await response.text(), /terminal_job/);
  } finally { cleanup(); }
});

test('files move between the browser and the computer only through downloads and /tmp', { skip: !usable }, async () => {
  const { agent, root, cleanup } = localComputer();
  try {
    const file = path.join('/tmp', path.basename(root) + '-report.csv');
    const written = await agent.writeContainerFile({ path: file, contentBase64: Buffer.from('a,b\n').toString('base64') });
    await agent.writeContainerFile({ path: file, contentBase64: Buffer.from('1,2\n').toString('base64'), append: true });
    const read = await agent.readContainerFile({ path: file });
    assert.equal(written.size, 4);
    assert.equal(Buffer.from(read.contentBase64, 'base64').toString(), 'a,b\n1,2\n');
    await assert.rejects(agent.writeContainerFile({ path: '/workspace/app.bin', contentBase64: 'AA==' }), /CONTAINER_FILE_INPUT_INVALID/);
    await assert.rejects(agent.writeContainerFile({ path: '/tmp/../etc/x', contentBase64: 'AA==' }), /CONTAINER_FILE_INPUT_INVALID/);
    rmSync(file, { force: true });
  } finally { cleanup(); }
});
