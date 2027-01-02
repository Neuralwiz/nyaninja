import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';

// Load the real execution agent in Node: Cloudflare's built-in modules are stubbed, the Agent constructor is skipped,
// and the container is a set of real local processes. Everything below runs the agent's own methods.
await import('./support/cloudflare-stubs.mjs');
const { NyaNinjaExecutionAgent } = await import('../src/runner/nyaninja-execution-agent.mjs');
const usable = process.platform !== 'win32' && spawnSync('python3', ['--version']).status === 0 && spawnSync('timeout', ['--version']).status === 0;
const npmUsable = usable && spawnSync('npm', ['--version']).status === 0;

function localComputer({ forceSessionFork = false } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'nyaninja-computer-'));
  const workspace = path.join(root, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const env = { ...process.env, NYANINJA_STATE: path.join(root, 'state'), NYANINJA_WORKSPACE: workspace };
  delete env.npm_config_prefix;
  delete env.NPM_CONFIG_PREFIX;
  const container = {
    running: true,
    async setInactivityTimeout() {},
    async snapshotContainer() { throw new Error('no snapshots locally'); },
    getTcpPort: port => ({ fetch: (input, init) => fetch(new Request(String(input instanceof Request ? input.url : input).replace('//localhost:', '//127.0.0.1:'), input instanceof Request ? input : init)) }),
    async exec(argv, { cwd, stdin } = {}) {
      const mappedArgv = argv.map(arg => typeof arg === 'string' ? arg.replaceAll('/workspace', workspace) : arg);
      const mappedCwd = !cwd || cwd === '/workspace' ? workspace : cwd.startsWith('/workspace/') ? workspace + cwd.slice('/workspace'.length) : cwd;
      const child = spawn(mappedArgv[0], mappedArgv.slice(1), { cwd: mappedCwd, env, detached: forceSessionFork && mappedArgv[0] === 'setsid' });
      if (stdin) {
        const reader = stdin.getReader();
        const chunks = [];
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) chunks.push(Buffer.from(value));
        }
        child.stdin.end(Buffer.concat(chunks).toString('utf8').replaceAll('/workspace', workspace));
      } else child.stdin.end();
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
    assert.ok(Number.isSafeInteger(telemetry.diskFreeBytes) && telemetry.diskFreeBytes >= 0);
    assert.equal(telemetry.diskPerTaskBytes, 268435456);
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
    assert.equal(typeof observation.os, 'string');
    assert.equal(typeof observation.arch, 'string');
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

test('cold install, restore and warm reuse keep the same environment identity', { skip: !npmUsable }, async t => {
  const { agent, workspace, cleanup } = localComputer();
  const missionFence = { projectId: 'a'.repeat(32), missionId: 'reuse-test-mission', runId: 'reuse-test-run', attemptId: 'reuse-test-attempt', generation: 1 };
  const { composeEnvironmentGenome, dependencyPreparationIdentity, runtimeProfileFromComputerObservation } = await import('../src/core/environment-genome.mjs');
  const { createNinjaBuildPlan, runNinjaBuildPlan } = await import('../src/build/ninja-build-plan.mjs');
  try {
    mkdirSync(path.join(workspace, 'vendor', 'reuse-dep'), { recursive: true });
    writeFileSync(path.join(workspace, 'vendor', 'reuse-dep', 'package.json'), JSON.stringify({ name: 'reuse-dep', version: '1.0.0', main: 'index.js' }));
    writeFileSync(path.join(workspace, 'vendor', 'reuse-dep', 'index.js'), 'exports.value = "warm";\n');
    const npmVersion = spawnSync('npm', ['--version'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(path.join(workspace, 'package.json'), JSON.stringify({
      name: 'reuse-fixture', version: '1.0.0', packageManager: 'npm@' + npmVersion,
      dependencies: { 'reuse-dep': 'file:vendor/reuse-dep' },
      scripts: { build: 'node -e "const fs=require(\'fs\'); fs.mkdirSync(\'dist\',{recursive:true}); fs.writeFileSync(\'dist/out.txt\', require(\'reuse-dep\').value)"', test: 'node -e "if(require(\'reuse-dep\').value!==\'warm\') process.exit(1)"' }
    }));
    const snapshotFiles = ['package.json', 'vendor/reuse-dep/package.json', 'vendor/reuse-dep/index.js'].map(file => {
      const content = readFileSync(path.join(workspace, file), 'utf8');
      return { path: file, content, sha256: createHash('sha256').update(content).digest('hex') };
    });
    const snapshot = {
      schema: 'nyaninja/project-execution-snapshot/v1',
      revision: 1,
      files: snapshotFiles,
      totalBytes: snapshotFiles.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0)
    };
    const observe = await agent.observeComputer(missionFence);
    const runtimeProfile = runtimeProfileFromComputerObservation(observe);
    const plan = createNinjaBuildPlan({ files: snapshotFiles, runtimeProfile });
    const genome = composeEnvironmentGenome({
      observation: observe,
      lockfileDigest: plan.lockfileDigest,
      workspaceDigest: plan.workspaceDigest,
      securityProfile: 'execution_internet'
    });
    const identity = dependencyPreparationIdentity({
      environmentDigest: genome.compatibilityDigest,
      lockfileDigest: plan.lockfileDigest ?? plan.workspaceDigest,
      runtimeProfileDigest: runtimeProfile.digest
    });
    const run = () => runNinjaBuildPlan({
      files: snapshotFiles,
      runtimeProfile,
      workspaceRevision: 1,
      executeCommand: input => agent.executeTerminalSerial({ command: input.command, cwd: '/workspace', timeoutSeconds: 120 }, snapshot, [], missionFence),
      reuseDependencyInstall: () => agent.inspectDependencyReuse({ identity, workspaceSnapshot: snapshot, binaryAssets: [], missionFence }),
      recordDependencyInstall: () => agent.recordDependencyInstall({ identity })
    });
    const coldStarted = Date.now();
    const cold = await run();
    const coldMs = Date.now() - coldStarted;
    assert.equal(cold.status, 'commands_passed', JSON.stringify(cold.stages?.map(stage => ({
      id: stage.id, status: stage.status, exitCode: stage.exitCode, stderr: stage.stderr, stdout: stage.stdout, sourceMutations: stage.sourceMutations
    }))));
    assert.equal(cold.stages[0].reused, false);
    assert.equal(readFileSync(path.join(workspace, 'dist', 'out.txt'), 'utf8'), 'warm');
    const warmStarted = Date.now();
    const warm = await run();
    const warmMs = Date.now() - warmStarted;
    assert.equal(warm.status, 'commands_passed');
    assert.equal(warm.stages[0].reused, true);
    agent.ctx.container.running = false;
    agent.ctx.container.start = async () => { agent.ctx.container.running = true; };
    await agent.ctx.storage.put('nyaninja:terminal:snapshot:v1', { schema: 'nyaninja/linux-container-snapshot/v1', id: 'snap-reuse-1', imageIdentity: observe.imageIdentity });
    const restored = await agent.observeComputer(missionFence);
    assert.equal(restored.restoredFromSnapshot, true);
    assert.equal(restored.processesPreserved, false);
    assert.equal(restored.snapshotId, 'snap-reuse-1');
    const restoredGenome = composeEnvironmentGenome({
      observation: restored,
      lockfileDigest: plan.lockfileDigest,
      workspaceDigest: plan.workspaceDigest,
      snapshotId: restored.snapshotId,
      securityProfile: 'execution_internet'
    });
    assert.equal(restoredGenome.compatibilityDigest, genome.compatibilityDigest);
    const restoreStarted = Date.now();
    const afterRestore = await run();
    const restoreMs = Date.now() - restoreStarted;
    assert.equal(afterRestore.status, 'commands_passed');
    assert.equal(afterRestore.stages[0].reused, true);
    assert.equal(afterRestore.stages.find(stage => stage.id === 'test').status, 'passed');
    const poisoned = await agent.inspectDependencyReuse({
      identity: '0'.repeat(64), workspaceSnapshot: snapshot, binaryAssets: [], missionFence
    });
    assert.equal(poisoned.reused, false);
    const changedLockfile = await agent.inspectDependencyReuse({
      identity: dependencyPreparationIdentity({
        environmentDigest: genome.compatibilityDigest,
        lockfileDigest: 'a'.repeat(64),
        runtimeProfileDigest: runtimeProfile.digest
      }),
      workspaceSnapshot: snapshot, binaryAssets: [], missionFence
    });
    assert.equal(changedLockfile.reused, false);
    assert.ok(coldMs >= 0 && warmMs >= 0 && restoreMs >= 0);
    assert.equal(warm.stages[0].reused, true);
    t.diagnostic(JSON.stringify({ coldMs, warmMs, restoreMs, coldCacheHit: cold.stages[0].reused, warmCacheHit: warm.stages[0].reused, restoreCacheHit: afterRestore.stages[0].reused }));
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

test('a fresh container image invalidates a stale toolchain cache', { skip: !usable }, async () => {
  const { agent, cleanup } = localComputer();
  const missionFence = { projectId: 'a'.repeat(32), missionId: 'cold-image-mission', runId: 'cold-image-run', attemptId: 'cold-image-attempt', generation: 1 };
  try {
    const first = await agent.observeComputer(missionFence);
    assert.equal(first.toolchainReused, false);
    agent.ctx.container.running = false;
    agent.ctx.container.start = async () => { agent.ctx.container.running = true; };
    const cold = await agent.observeComputer(missionFence);
    assert.equal(cold.toolchainReused, false);
    assert.equal(cold.restoredFromSnapshot, false);
    const warm = await agent.observeComputer(missionFence);
    assert.equal(warm.toolchainReused, true);
    assert.equal(warm.imageIdentity, cold.imageIdentity);
  } finally { cleanup(); }
});

test('files move between the browser and the computer through the artifact bus, downloads and /tmp', { skip: !usable }, async () => {
  const { agent, root, cleanup } = localComputer();
  const artifact = '/workspace/.artifacts/' + path.basename(root) + '-report.csv';
  try {
    const file = path.join('/tmp', path.basename(root) + '-report.csv');
    const written = await agent.writeContainerFile({ path: file, contentBase64: Buffer.from('a,b\n').toString('base64') });
    await agent.writeContainerFile({ path: file, contentBase64: Buffer.from('1,2\n').toString('base64'), append: true });
    const read = await agent.readContainerFile({ path: file });
    assert.equal(written.size, 4);
    assert.equal(Buffer.from(read.contentBase64, 'base64').toString(), 'a,b\n1,2\n');
    const saved = await agent.writeContainerFile({ path: artifact, contentBase64: Buffer.from([0, 1, 2, 255]).toString('base64') });
    assert.equal(saved.size, 4);
    const artifactRead = await agent.readContainerFile({ path: artifact });
    assert.deepEqual([...Buffer.from(artifactRead.contentBase64, 'base64')], [0, 1, 2, 255]);
    await assert.rejects(agent.writeContainerFile({ path: '/workspace/app.bin', contentBase64: 'AA==' }), /CONTAINER_FILE_INPUT_INVALID/);
    await assert.rejects(agent.writeContainerFile({ path: '/tmp/../etc/x', contentBase64: 'AA==' }), /CONTAINER_FILE_INPUT_INVALID/);
    rmSync(file, { force: true });
  } finally {
    rmSync(artifact, { force: true });
    cleanup();
  }
});

test('workspace export ignores artifact-bus binaries and still fails closed on workspace binaries', { skip: !usable }, async () => {
  const { agent, workspace, cleanup } = localComputer();
  try {
    writeFileSync(path.join(workspace, 'app.js'), 'export const n = 1;\n');
    mkdirSync(path.join(workspace, '.artifacts'), { recursive: true });
    writeFileSync(path.join(workspace, '.artifacts', 'blob.bin'), Buffer.from([0, 1, 2, 255]));
    const clean = await agent.collectWorkspace(agent.ctx.container);
    assert.equal(clean.complete, true);
    assert.equal(clean.files.some(file => file.path === 'app.js'), true);
    assert.equal(clean.files.some(file => file.path.includes('.artifacts')), false);
    assert.equal(clean.artifacts.some(file => file.path === '.artifacts/blob.bin' && file.size === 4), true);
    writeFileSync(path.join(workspace, 'photo.bin'), Buffer.from([0, 9, 8]));
    const dirty = await agent.collectWorkspace(agent.ctx.container);
    assert.equal(dirty.complete, false);
  } finally { cleanup(); }
});

test('unconfirmed snapshot failures retain the recovery point and never start blank', async t => {
  const { agent, root } = localComputer();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const key = 'nyaninja:terminal:snapshot:v1';
  const snapshot = { schema: 'nyaninja/linux-container-snapshot/v1', id: 'snap-retry', imageIdentity: null };
  await agent.ctx.storage.put(key, snapshot);
  agent.ctx.container.running = false;
  const attempts = [];
  agent.ctx.container.start = async options => {
    attempts.push(options.containerSnapshot?.id);
    throw new Error('temporary capacity issue');
  };
  await assert.rejects(agent.ensureContainer(), /SNAPSHOT_RESTORE_UNCONFIRMED/);
  assert.deepEqual(attempts, [snapshot.id]);
  assert.deepEqual(await agent.ctx.storage.get(key), snapshot);
});

for (const binaryFirst of [true, false]) {
  test('workspace preserves replacement from ' + (binaryFirst ? 'binary to text' : 'text to binary'), { skip: !usable }, async t => {
    const { agent, root, workspace } = localComputer();
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const name = 'public/assets/label.txt';
    const raw = Buffer.from([0, 255, 7]);
    const hash = data => createHash('sha256').update(data).digest('hex');
    const asset = { path: name, contentBase64: raw.toString('base64'), sha256: hash(raw) };
    const file = { path: name, content: 'hello', sha256: hash('hello') };
    let revision = 0;
    for (const binary of [binaryFirst, !binaryFirst]) {
      const snapshot = { schema: 'nyaninja/project-execution-snapshot/v1', revision: ++revision,
        files: binary ? [] : [file], totalBytes: binary ? 0 : 5 };
      await agent.importWorkspace(agent.ctx.container, snapshot, binary ? [asset] : []);
      assert.deepEqual(readFileSync(path.join(workspace, name)), binary ? raw : Buffer.from('hello'));
    }
  });
}

test('delegated terminal serializes with Mission commands and reports only confirmed snapshots', { skip: !usable }, async t => {
  const { agent, root, rows } = localComputer();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const gate = Promise.withResolvers();
  agent.terminalQueue = gate.promise;
  let starts = 0;
  const ensure = agent.ensureContainer.bind(agent);
  agent.ensureContainer = async () => { starts++; return ensure(); };
  const pending = agent.executeDelegatedTerminal({ command: 'printf first > saved.txt' });
  await Promise.resolve();
  const earlyStarts = starts;
  gate.resolve();
  const failed = await pending;
  assert.equal(earlyStarts, 0);
  assert.equal(failed.exitCode, 0);
  assert.equal(failed.workspacePersistent, false);
  assert.equal(failed.workspacePersistence, 'snapshot_failed');
  assert.equal(agent.ensureSnapshotScheduler().isDirty(), true);
  agent.ctx.container.snapshotContainer = async () => ({ id: 'snapshot-retry' });
  const retried = await agent.executeDelegatedTerminal({ command: 'cat saved.txt' });
  assert.equal(retried.stdout.text, 'first');
  assert.equal(retried.workspacePersistent, true);
  assert.equal(rows.get('nyaninja:terminal:snapshot:v1').id, 'snapshot-retry');
  assert.equal(starts, 2);
});

test('delegated strict shell preserves exported variables with no ephemeral names configured', { skip: !usable }, async t => {
  const { agent, root } = localComputer();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const first = await agent.executeDelegatedTerminal({
    command: 'set -eu; export NN_STRICT_SESSION=restored'
  });
  assert.equal(first.exitCode, 0);
  assert.doesNotMatch(first.stderr.text, /unbound variable/);
  const read = await agent.executeDelegatedTerminal({ command: 'printf %s "$NN_STRICT_SESSION"' });
  assert.equal(read.stdout.text, 'restored');
});

test('configured execution profile is passed to snapshot restore without discarding recovery', async t => {
  const { agent, root } = localComputer();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const key = 'nyaninja:terminal:snapshot:v1';
  const snapshot = { schema: 'nyaninja/linux-container-snapshot/v1', id: 'profile-restore', imageIdentity: null };
  await agent.ctx.storage.put(key, snapshot);
  agent.ctx.container.running = false;
  agent.env.NYANINJA_EXECUTION_INSTANCE = 'standard-4';
  const attempts = [];
  agent.ctx.container.start = async options => { attempts.push(options); throw new Error('capacity'); };
  await assert.rejects(agent.ensureContainer(), /SNAPSHOT_RESTORE_UNCONFIRMED/);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].instance, 'standard-4');
  assert.equal(attempts[0].containerSnapshot.id, snapshot.id);
  assert.deepEqual(await agent.ctx.storage.get(key), snapshot);
  agent.env.NYANINJA_EXECUTION_INSTANCE = 'invalid';
  await assert.rejects(agent.ensureContainer(), /NYANINJA_EXECUTION_INSTANCE_INVALID/);
  assert.equal(attempts.length, 1);
});


test('delegated terminal preserves nonzero process status and timeout across session saves', { skip: !usable }, async t => {
  const { agent, root } = localComputer({ forceSessionFork: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [command, expected, timeoutSeconds] of [
    ['true', 0, 10],
    ['false', 1, 10],
    ['export NN_EXIT_PROBE=retained; exit 7', 7, 10],
    ["sh -c 'exit 13'", 13, 10],
    ['sleep 5', 124, 1]
  ]) {
    const result = await agent.executeDelegatedTerminal({ command, timeoutSeconds });
    assert.equal(result.exitCode, expected, command);
  }
  const read = await agent.executeDelegatedTerminal({ command: 'printf %s "$NN_EXIT_PROBE"' });
  assert.equal(read.exitCode, 0);
  assert.equal(read.stdout.text, 'retained');
});
