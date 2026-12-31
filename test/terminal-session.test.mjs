import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {
  COMPUTER_OBSERVE_SCRIPT, CONTAINER_FILE_SCRIPT, EXECUTION_CAPACITY_SCRIPT, TERMINAL_JOB_SCRIPT, TERMINAL_JOB_WRAPPER, TERMINAL_SESSION_WRAPPER,
  readHeadTail, terminalText, validateJobInput, validateTerminalBatchInput
} from '../src/runner/terminal-session.mjs';

const hasPython = spawnSync('python3', ['--version']).status === 0;
const sandbox = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'nyaninja-terminal-'));
  mkdirSync(path.join(root, 'workspace', 'app'), { recursive: true });
  return { root, env: { ...process.env, NYANINJA_STATE: path.join(root, 'state'), NYANINJA_WORKSPACE: path.join(root, 'workspace') } };
};
const run = (env, cwd, command, explicitCwd = '') => {
  const out = spawnSync('bash', ['-c', TERMINAL_SESSION_WRAPPER, 'nyaninja', command, explicitCwd], { cwd, env, encoding: 'utf8' });
  return { stdout: out.stdout.trim(), status: out.status };
};
const python = (env, script, input) => JSON.parse(spawnSync('python3', ['-c', script], { env, input: JSON.stringify(input), encoding: 'utf8' }).stdout);
const streamOf = chunks => new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk)); controller.close(); } });

test('terminal output redacts common credential forms without changing ordinary text', async () => {
  const { redactTerminalOutput } = await import('../src/runner/terminal-session.mjs');
  const input = [
    'Bearer very-secret-bearer-token',
    'xai-abcdefghijklmnop123456',
    'ghp_abcdefghijklmnopqrstuvwxyz123456',
    'GITHUB_PAT=github_pat_abcdefghijklmnopqrstuvwxyz',
    'API_KEY="quoted secret value"',
    'AWS_SECRET_ACCESS_KEY=aws-private-value',
    'DATABASE_URL=postgres://private-user:private-pass@db.example/app',
    'PRIVATE_KEY="private-key-material"',
    'https://example.test/?token=private-value&ok=1',
    'ordinary build completed'
  ].join('\n');
  const output = redactTerminalOutput(input);
  assert.doesNotMatch(output, /very-secret-bearer-token|xai-abcdefghijklmnop123456|ghp_abcdefghijklmnopqrstuvwxyz123456|github_pat_abcdefghijklmnopqrstuvwxyz|quoted secret value|private-value|aws-private-value|postgres:\/\/private-user|private-key-material/);
  assert.match(output, /Bearer \[redacted\]/);
  assert.match(output, /API_KEY=\[redacted\]/);
  assert.match(output, /ordinary build completed/);
});

test('output keeps the beginning and the real end of a long run and never cancels the stream', async () => {
  let cancelled = false;
  const lines = Array.from({ length: 5000 }, (_, i) => 'line ' + i + '\n');
  const stream = new ReadableStream({
    start(controller) { for (const line of lines) controller.enqueue(new TextEncoder().encode(line)); controller.enqueue(new TextEncoder().encode('FINAL: 3 failed, 97 passed\n')); controller.close(); },
    cancel() { cancelled = true; }
  });
  const captured = await readHeadTail(stream, 4000, 8000);
  assert.equal(cancelled, false);
  assert.equal(captured.truncated, true);
  const text = terminalText(captured);
  assert.ok(text.length <= 10_200);
  assert.match(text, /^line 0\n/);
  assert.match(text, /bytes of output omitted; the end of the output follows/);
  assert.match(text, /FINAL: 3 failed, 97 passed\n$/);
  const small = await readHeadTail(streamOf(['hello ', 'world']), 4000, 8000);
  assert.equal(terminalText(small), 'hello world');
});

test('the terminal session keeps cwd and exported variables between commands; explicit cwd wins', { skip: process.platform === 'win32' }, () => {
  const { root, env } = sandbox();
  try {
    const workspace = path.join(root, 'workspace');
    assert.equal(run(env, workspace, 'cd app && export GREETING=hej && echo started').stdout, 'started');
    assert.equal(run(env, workspace, 'pwd; echo $GREETING').stdout, path.join(workspace, 'app') + '\nhej');
    assert.equal(run(env, workspace, 'pwd', workspace).stdout, workspace, 'an explicit cwd overrides the remembered one');
    assert.equal(run(env, workspace, 'export PATH="/opt/tool/bin:$PATH"; exit 3').status, 3, 'the exit status survives the session save');
    assert.match(run(env, workspace, 'echo $PATH').stdout, /^\/opt\/tool\/bin:/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('background jobs run detached, are waited on by text or port, report state and stop as a group', { skip: !hasPython }, async () => {
  const { root, env } = sandbox();
  const port = await new Promise(resolve => { const server = net.createServer().listen(0, '0.0.0.0', () => { const { port } = server.address(); server.close(() => resolve(port)); }); });
  try {
    const job = (input) => python(env, TERMINAL_JOB_SCRIPT, { wrapper: TERMINAL_JOB_WRAPPER, maxRunning: 2, ...input });
    run(env, path.join(root, 'workspace'), 'export JOB_GREETING=hallå');
    const started = job({ op: 'start', id: 'ja1b2c3d4', command: 'echo "$JOB_GREETING"; sleep 0.3; echo ready-now; sleep 30', waitFor: 'ready-now', waitSeconds: 10 });
    assert.equal(started.job.state, 'running');
    assert.equal(started.matched, true);
    const duplicate = job({ op: 'start', id: 'ja1b2c3d4', command: 'echo SHOULD_NOT_RUN' });
    assert.equal(duplicate.error, 'JOB_ID_ALREADY_EXISTS', 'job identities are immutable and cannot overwrite a live or historical run');
    assert.match(started.log.text, /hallå\nready-now/, 'jobs start from the session environment');
    const server = job({ op: 'start', id: 'jffff0000', port, waitSeconds: 15,
      command: 'python3 -c "import http.server,socketserver; socketserver.TCPServer((\'0.0.0.0\', ' + port + '), http.server.SimpleHTTPRequestHandler).serve_forever()"' });
    assert.equal(server.job.listening, true, JSON.stringify(server));
    assert.equal(server.job.loopbackOnly, false);
    const response = await fetch('http://127.0.0.1:' + port + '/');
    assert.equal(response.status, 200);
    assert.equal(job({ op: 'start', id: 'j00000001', command: 'sleep 5' }).error, 'TOO_MANY_RUNNING_JOBS');
    const finished = job({ op: 'start', id: 'j00000002', command: 'true' });
    assert.equal(finished.error, 'TOO_MANY_RUNNING_JOBS');
    const stopped = job({ op: 'stop', id: 'ja1b2c3d4' });
    assert.equal(stopped.job.state, 'stopped');
    const quick = job({ op: 'start', id: 'j00000003', command: 'echo done; exit 4', waitSeconds: 2 });
    const waited = job({ op: 'wait', id: 'j00000003', waitSeconds: 5 });
    assert.equal(waited.job.state, 'exited');
    assert.equal(waited.job.exitCode, 4);
    assert.ok(quick.job);
    const listed = job({ op: 'list' });
    assert.ok(listed.jobs.length >= 3);
    assert.equal(job({ op: 'logs', id: 'jdeadbeef' }).error, 'JOB_NOT_FOUND');
    job({ op: 'stop', id: 'jffff0000' });
    await new Promise(resolve => setTimeout(resolve, 300));
    await assert.rejects(fetch('http://127.0.0.1:' + port + '/'), 'stopping the job stops the whole process group');
  } finally {
    spawnSync('bash', ['-c', 'pkill -f "sleep 30" || true; pkill -f "SimpleHTTPRequestHandler" || true']);
    rmSync(root, { recursive: true, force: true });
  }
});

test('stale terminal job metadata never signals a recycled process identity', { skip: !hasPython }, () => {
  const { root, env } = sandbox();
  const job = input => python(env, TERMINAL_JOB_SCRIPT, { wrapper: TERMINAL_JOB_WRAPPER, maxRunning: 2, ...input });
  let pid = null;
  try {
    const started = job({ op: 'start', id: 'jstale001', command: 'sleep 30', waitSeconds: 0 });
    assert.equal(started.job.state, 'running');
    const changed = python(env, [
      "import json, os, sys",
      "p = os.path.join(os.environ['NYANINJA_STATE'], 'jobs', 'jstale001.json')",
      "with open(p) as f: meta = json.load(f)",
      "pid = meta['pid']",
      "meta['pidStartTicks'] = 'definitely-not-the-original-process'",
      "with open(p, 'w') as f: json.dump(meta, f)",
      "print(json.dumps({'pid': pid}))"
    ].join('\n'), {});
    pid = changed.pid;
    assert.equal(job({ op: 'status', id: 'jstale001' }).job.state, 'lost');
    assert.equal(job({ op: 'stop', id: 'jstale001' }).job.state, 'lost');
    assert.equal(spawnSync('python3', ['-c', 'import os,sys; os.kill(int(sys.argv[1]), 0); print(\"alive\")', String(pid)], { env, encoding: 'utf8' }).stdout.trim(), 'alive');
  } finally {
    if (pid) spawnSync('python3', ['-c', 'import os,signal,sys; os.killpg(int(sys.argv[1]), signal.SIGKILL)', String(pid)], { env, stdio: 'ignore' });
    rmSync(root, { recursive: true, force: true });
  }
});

test('execution capacity telemetry reads cgroup CPU, memory pressure and real background runner occupancy', { skip: !hasPython }, () => {
  const { root, env } = sandbox();
  try {
    const start = python(env, TERMINAL_JOB_SCRIPT, {
      wrapper: TERMINAL_JOB_WRAPPER, maxRunning: 6,
      op: 'start', id: 'jcapacity01', command: 'sleep 10', waitSeconds: 0
    });
    assert.equal(start.job.state, 'running');
    const result = python(env, EXECUTION_CAPACITY_SCRIPT, {});
    assert.ok(Number.isInteger(result.cpuSlots) && result.cpuSlots >= 1);
    assert.ok(Number.isSafeInteger(result.availableMemoryBytes) && result.availableMemoryBytes >= 1);
    assert.equal(result.memoryPerTaskBytes, 536870912);
    assert.equal(result.runnerSlots, 5);
    assert.equal(result.activeRunnerJobs, 1);
    assert.ok(Number.isInteger(result.activeCpuProcesses) && result.activeCpuProcesses >= 0);
    assert.equal(typeof result.runtimeId, 'string');
    assert.ok(Number.isSafeInteger(result.observedAtMs) && result.observedAtMs > 0);
    assert.ok(result.cpuPressure === null || (result.cpuPressure >= 0 && result.cpuPressure <= 1));
    assert.ok(result.memoryPressure === null || (result.memoryPressure >= 0 && result.memoryPressure <= 1));
    assert.ok(Number.isSafeInteger(result.diskFreeBytes) && result.diskFreeBytes >= 0);
    assert.equal(result.diskPerTaskBytes, 268435456);
    python(env, TERMINAL_JOB_SCRIPT, { wrapper: TERMINAL_JOB_WRAPPER, maxRunning: 6, op: 'stop', id: 'jcapacity01' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('computer observe reports capacity, disk, jobs and toolchain without process command lines', { skip: !hasPython }, () => {
  const { root, env } = sandbox();
  try {
    const start = python(env, TERMINAL_JOB_SCRIPT, {
      wrapper: TERMINAL_JOB_WRAPPER, maxRunning: 6,
      op: 'start', id: 'j0b5e401', command: 'sleep 10', waitSeconds: 0
    });
    assert.equal(start.job.state, 'running');
    const result = python(env, COMPUTER_OBSERVE_SCRIPT, {});
    assert.equal(result.schema, 'nyaninja/linux-computer-observation/v1');
    assert.ok(Number.isInteger(result.cpuSlots) && result.cpuSlots >= 1);
    assert.ok(Number.isSafeInteger(result.availableMemoryBytes) && result.availableMemoryBytes >= 1);
    assert.ok(Number.isSafeInteger(result.diskFreeBytes) && result.diskFreeBytes >= 0);
    assert.ok(Number.isSafeInteger(result.diskTotalBytes) && result.diskTotalBytes >= 1);
    assert.equal(result.activeRunnerJobs, 1);
    assert.equal(result.jobs[0].jobId, 'j0b5e401');
    assert.equal(result.jobs[0].state, 'running');
    assert.equal(Object.hasOwn(result.jobs[0], 'command'), false);
    assert.ok(result.toolchain.some(tool => tool.name === 'python3' && tool.available === true));
    const numpy = result.toolchain.find(tool => tool.name === 'numpy');
    assert.ok(numpy);
    assert.equal(numpy.path, result.toolchain.find(tool => tool.name === 'python3').path);
    assert.ok(result.toolchain.some(tool => tool.name === 'godot'));
    assert.ok(result.toolchain.some(tool => tool.name === 'blender'));
    assert.ok(result.toolchain.some(tool => tool.name === 'blenderPython'));
    assert.ok(result.toolchain.some(tool => tool.name === 'mujocoPython'));
    const blender = result.toolchain.find(tool => tool.name === 'blender');
    if (blender?.available) assert.match(String(blender.version), /^Blender /);
    assert.equal(result.toolchain.length <= 12, true);
    if (result.cpuQuota != null) assert.equal(typeof result.cpuQuota, 'string');
    const mujocoPython = result.toolchain.find(tool => tool.name === 'mujocoPython');
    const mujoco = result.toolchain.find(tool => tool.name === 'mujoco');
    if (mujocoPython?.available && mujoco?.available) {
      assert.match(String(mujocoPython.version), /^Python /);
      assert.notEqual(mujocoPython.version, mujoco.version);
    }
    assert.equal(typeof result.os, 'string');
    assert.equal(typeof result.arch, 'string');
    assert.equal(result.toolchainReused, false);
    const reused = python(env, COMPUTER_OBSERVE_SCRIPT, { toolchain: result.toolchain });
    assert.equal(reused.toolchainReused, true);
    assert.deepEqual(reused.toolchain, result.toolchain);
    python(env, TERMINAL_JOB_SCRIPT, { wrapper: TERMINAL_JOB_WRAPPER, maxRunning: 6, op: 'stop', id: 'j0b5e401' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('container file moves write only to downloads, /tmp or the artifact bus and read bounded files', { skip: !hasPython }, () => {
  const { root, env } = sandbox();
  const dir = mkdtempSync(path.join('/tmp', 'nyaninja-files-'));
  const artifact = '/workspace/.artifacts/nyaninja-test-report.csv';
  try {
    const target = path.join(dir, 'report.csv');
    const written = python(env, CONTAINER_FILE_SCRIPT, { op: 'write', path: target, contentBase64: Buffer.from('a,b\n1,2\n').toString('base64') });
    assert.equal(written.size, 8);
    assert.equal(readFileSync(target, 'utf8'), 'a,b\n1,2\n');
    const artifactWritten = python(env, CONTAINER_FILE_SCRIPT, { op: 'write', path: artifact, contentBase64: Buffer.from('a,b\n1,2\n').toString('base64') });
    assert.equal(artifactWritten.path, artifact);
    assert.equal(artifactWritten.size, 8);
    assert.equal(readFileSync(path.join(root, 'workspace', '.artifacts', 'nyaninja-test-report.csv'), 'utf8'), 'a,b\n1,2\n');
    assert.equal(python(env, CONTAINER_FILE_SCRIPT, { op: 'write', path: '/workspace/x.bin', contentBase64: 'AA==' }).error, 'CONTAINER_PATH_NOT_ALLOWED');
    assert.equal(python(env, CONTAINER_FILE_SCRIPT, { op: 'write', path: '/workspace/.artifacts/../secret.bin', contentBase64: 'AA==' }).error, 'CONTAINER_PATH_NOT_ALLOWED');
    assert.equal(python(env, CONTAINER_FILE_SCRIPT, { op: 'write', path: '/etc/passwd', contentBase64: 'AA==' }).error, 'CONTAINER_PATH_NOT_ALLOWED');
    assert.equal(python(env, CONTAINER_FILE_SCRIPT, { op: 'read', path: target, maxBytes: 4 }).error, 'CONTAINER_FILE_TOO_LARGE');
    assert.equal(Buffer.from(python(env, CONTAINER_FILE_SCRIPT, { op: 'read', path: target, maxBytes: 100 }).contentBase64, 'base64').toString(), 'a,b\n1,2\n');
    assert.equal(Buffer.from(python(env, CONTAINER_FILE_SCRIPT, { op: 'read', path: artifact, maxBytes: 100 }).contentBase64, 'base64').toString(), 'a,b\n1,2\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test('background waitFor treats model-provided markers as literal text, never executable regex', { skip: !hasPython }, () => {
  const { root, env } = sandbox();
  try {
    const job = input => python(env, TERMINAL_JOB_SCRIPT, { wrapper: TERMINAL_JOB_WRAPPER, maxRunning: 2, ...input });
    const literal = job({
      op: 'start', id: 'jliteral01', command: "printf 'ready-now\\n'",
      waitFor: 'ready.*', waitSeconds: 2
    });
    assert.equal(literal.job.state, 'exited');
    assert.equal(literal.matched, false, 'regex metacharacters must not act as a pattern');
    assert.match(literal.log.text, /ready-now/);

    const exact = job({
      op: 'start', id: 'jliteral02', command: "printf 'ready.*\\n'",
      waitFor: 'ready.*', waitSeconds: 2
    });
    assert.equal(exact.matched, true, 'the exact marker must be recognized');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('job requests are typed: ids, ports, waits and patterns are bounded', () => {
  assert.deepEqual(validateJobInput({ op: 'start', id: 'ja1b2c3d4', command: 'npm run dev -- --host 0.0.0.0', port: 5173, name: 'vite' }),
    { op: 'start', port: 5173, id: 'ja1b2c3d4', command: 'npm run dev -- --host 0.0.0.0', name: 'vite' });
  assert.deepEqual(validateJobInput({ op: 'list' }), { op: 'list' });
  assert.deepEqual(validateJobInput({ op: 'preview', port: 3000 }), { op: 'preview', port: 3000 });
  for (const bad of [{ op: 'start', id: 'x', command: 'ls' }, { op: 'start', id: 'ja1b2c3d4', command: '' }, { op: 'start', id: 'ja1b2c3d4', command: 'ls', port: 22 },
    { op: 'wait', id: 'ja1b2c3d4', waitSeconds: 999 }, { op: 'start', id: 'ja1b2c3d4', command: 'ls', cwd: '/etc' }, { op: 'kill', id: 'ja1b2c3d4' }, { op: 'preview' }]) {
    assert.throws(() => validateJobInput(bad), undefined, JSON.stringify(bad));
  }
});


test('parallel terminal batches accept only bounded shell-free read diagnostics', () => {
  const request = validateTerminalBatchInput({
    commands: [
      { id: 'status', command: 'git status --short' },
      { id: 'search', command: 'rg -n TODO src' },
      { id: 'version', command: 'node --version' }
    ]
  });
  assert.equal(request.commands.length, 3);
  assert.deepEqual(request.commands[0].argv, ['--no-pager', 'status', '--short']);
  assert.equal(request.commands[0].cwd, '/workspace');
  assert.equal(request.commands[2].executable, 'node');
  assert.throws(() => validateTerminalBatchInput({
    commands: [{ id: 'a', command: 'git status' }, { id: 'b', command: 'rm -rf src' }]
  }), /TERMINAL_BATCH_COMMAND_NOT_READ_ONLY/);
  assert.throws(() => validateTerminalBatchInput({
    commands: [{ id: 'a', command: 'git status; touch pwned' }, { id: 'b', command: 'pwd' }]
  }), /TERMINAL_BATCH_COMMAND_INVALID/);
  assert.throws(() => validateTerminalBatchInput({
    commands: [{ id: 'a', command: 'find . -exec rm -rf {} ;' }, { id: 'b', command: 'pwd' }]
  }), /TERMINAL_BATCH_COMMAND_INVALID/);
  assert.throws(() => validateTerminalBatchInput({
    commands: [{ id: 'a', command: 'node -e process.exit(1)' }, { id: 'b', command: 'pwd' }]
  }), /TERMINAL_BATCH_COMMAND_INVALID/);
  assert.throws(() => validateTerminalBatchInput({
    commands: [{ id: 'same', command: 'pwd' }, { id: 'same', command: 'ls' }]
  }), /TERMINAL_BATCH_COMMAND_INVALID/);
  assert.equal(validateTerminalBatchInput({ commands: Array.from({ length: 6 }, (_, i) => ({ id: 'c' + i, command: 'pwd' })) }).commands.length, 6);
  assert.throws(() => validateTerminalBatchInput({
    commands: Array.from({ length: 7 }, (_, i) => ({ id: 'c' + i, command: 'pwd' }))
  }), /TERMINAL_BATCH_COMMANDS_INVALID/);
});

test('parallel terminal batches restrict git to observational subcommands and flags', () => {
  assert.throws(() => validateTerminalBatchInput({
    commands: [{ id: 'a', command: 'git reset --hard' }, { id: 'b', command: 'pwd' }]
  }), /TERMINAL_BATCH_GIT_OPERATION_NOT_READ_ONLY/);
  assert.throws(() => validateTerminalBatchInput({
    commands: [{ id: 'a', command: 'git status --porcelain=v2' }, { id: 'b', command: 'pwd' }]
  }), /TERMINAL_BATCH_GIT_ARGUMENT_NOT_READ_ONLY/);
  assert.throws(() => validateTerminalBatchInput({
    commands: [{ id: 'a', command: 'git diff --output=changed.patch' }, { id: 'b', command: 'pwd' }]
  }), /TERMINAL_BATCH_GIT_ARGUMENT_NOT_READ_ONLY/);
  assert.throws(() => validateTerminalBatchInput({
    commands: [{ id: 'a', command: 'cat /etc/passwd' }, { id: 'b', command: 'pwd' }]
  }), /TERMINAL_BATCH_PATH_OUTSIDE_PROJECT/);
  assert.throws(() => validateTerminalBatchInput({
    commands: [{ id: 'a', command: 'cat .env' }, { id: 'b', command: 'pwd' }]
  }), /TERMINAL_BATCH_PATH_OUTSIDE_PROJECT/);
  assert.throws(() => validateTerminalBatchInput({
    commands: [{ id: 'a', command: 'rg --hidden -n TOKEN .' }, { id: 'b', command: 'pwd' }]
  }), /TERMINAL_BATCH_RG_EXECUTION_FLAG_FORBIDDEN/);
  assert.throws(() => validateTerminalBatchInput({
    commands: [{ id: 'a', command: 'grep -r TOKEN .' }, { id: 'b', command: 'pwd' }]
  }), /TERMINAL_BATCH_GREP_RECURSION_FORBIDDEN/);
});
