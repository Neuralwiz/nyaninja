/**
 * Enforceable isolation for candidate evaluation and acquired package execution.
 * A metadata claim of isolation is not proof. This runner probes the actual
 * boundary and fails closed when Bubblewrap cannot enforce it.
 */
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import {
  assertSafeRelativePath, fail, hashFileRecords, sanitizedProcessEnv, sha256Text
} from './capability-identity.mjs';
import { CAPABILITY_PACKAGE_RUNNER_SOURCE } from './capability-package-runner.mjs';
import { extractLaboratoryReport } from './candidate-verification-contract.mjs';

const SECRET_ENV_KEYS = /(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH|PRIVATE)/i;

function nodeBindArgs() {
  const execPath = process.execPath;
  const binds = [];
  if (execPath.startsWith('/exec-daemon')) binds.push('--ro-bind', '/exec-daemon', '/exec-daemon');
  else if (!execPath.startsWith('/usr') && !execPath.startsWith('/bin')) {
    const root = execPath.split('/').slice(0, 3).join('/') || execPath;
    binds.push('--ro-bind-try', root, root);
  }
  return binds;
}

export function bubblewrapAvailable() {
  const probe = spawnSync('bwrap', ['--version'], { encoding: 'utf8', timeout: 2000, env: sanitizedProcessEnv() });
  return probe.status === 0;
}

function bubblewrapArgs(workspaceRoot, command) {
  return [
    'bwrap', '--die-with-parent', '--new-session',
    '--unshare-user', '--unshare-pid', '--unshare-net', '--unshare-ipc', '--unshare-uts',
    '--disable-userns', '--uid', '65534', '--gid', '65534', '--cap-drop', 'ALL',
    '--clearenv',
    '--ro-bind', '/usr', '/usr', '--ro-bind', '/bin', '/bin',
    '--ro-bind', '/lib', '/lib', '--ro-bind-try', '/lib64', '/lib64',
    '--ro-bind-try', '/usr/local', '/usr/local',
    ...nodeBindArgs(),
    '--dir', '/etc', '--ro-bind-try', '/etc/alternatives', '/etc/alternatives',
    '--dev', '/dev', '--proc', '/proc',
    '--size', '67108864', '--tmpfs', '/tmp', '--dir', '/workspace',
    '--ro-bind', workspaceRoot, '/workspace', '--chdir', '/workspace',
    '--setenv', 'PATH', '/usr/local/bin:/usr/bin:/bin:' + dirname(process.execPath),
    '--setenv', 'HOME', '/tmp', '--setenv', 'TMPDIR', '/tmp',
    '--setenv', 'NODE_ENV', 'test', '--setenv', 'LANG', 'C.UTF-8',
    '--', ...command
  ];
}

async function stageFiles(root, files) {
  const hashed = hashFileRecords(files);
  for (const file of hashed) {
    const target = join(root, file.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.content, { mode: 0o444 });
  }
  await chmod(root, 0o555);
  return hashed;
}

function runIsolated(workspaceRoot, command, timeoutMs) {
  if (!bubblewrapAvailable()) {
    if (process.env.NYANINJA_REQUIRE_BWRAP === '1') fail('CAPABILITY_ISOLATION_BWRAP_REQUIRED');
    return {
      status: 'not_run',
      reason: 'CAPABILITY_ISOLATION_UNPROVEN',
      isolation: { enforced: false, engine: null },
      exitCode: null, stdout: '', stderr: ''
    };
  }
  const wrapped = [
    '/usr/bin/prlimit', '--cpu=10', '--as=8589934592', '--fsize=1048576', '--nproc=64', '--nofile=128', '--',
    ...command
  ];
  const ran = spawnSync(bubblewrapArgs(workspaceRoot, wrapped)[0], bubblewrapArgs(workspaceRoot, wrapped).slice(1), {
    encoding: 'utf8',
    timeout: timeoutMs,
    env: sanitizedProcessEnv()
  });
  return {
    status: ran.status === 0 ? 'passed' : 'failed',
    exitCode: ran.status,
    report: ran.status === 0 ? extractLaboratoryReport(ran.stdout) : null,
    stdout: String(ran.stdout ?? '').slice(0, 4000),
    stderr: String(ran.stderr ?? '').slice(0, 4000),
    timedOut: ran.error?.code === 'ETIMEDOUT',
    isolation: { enforced: true, engine: 'bubblewrap' }
  };
}

export async function probeIsolationBoundary({ timeoutMs = 5000 } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-iso-probe-'));
  const hostSentinel = join(tmpdir(), 'nyaninja-host-sentinel-' + sha256Text(root).slice(0, 12));
  try {
    await writeFile(hostSentinel, 'host-only');
    await writeFile(join(root, 'probe.py'), [
      'import json, os, pathlib, socket',
      'host_hidden = not pathlib.Path(' + JSON.stringify(hostSentinel) + ').exists()',
      'workspace_write_denied = False',
      'try:',
      '    pathlib.Path("/workspace/probe-write").write_text("no")',
      'except OSError:',
      '    workspace_write_denied = True',
      'network_blocked = False',
      'try:',
      '    socket.create_connection(("1.1.1.1", 80), timeout=1.0)',
      'except OSError:',
      '    network_blocked = True',
      'allowed = {"PATH","HOME","TMPDIR","NODE_ENV","LANG","PWD"}',
      'secret_leaked = any(k not in allowed for k in os.environ)',
      'print(json.dumps({"hostHidden": host_hidden, "workspaceWriteDenied": workspace_write_denied, "networkBlocked": network_blocked, "secretLeaked": secret_leaked, "envKeys": sorted(os.environ)}))'
    ].join('\n'), { mode: 0o444 });
    await chmod(root, 0o555);
    const ran = runIsolated(root, ['/usr/bin/python3', '/workspace/probe.py'], timeoutMs);
    let probe = null;
    try { probe = JSON.parse(String(ran.stdout).trim().split(/\r?\n/).at(-1)); } catch {}
    const inheritedSecrets = Object.keys(process.env).filter(key => SECRET_ENV_KEYS.test(key));
    const passed = ran.isolation?.enforced === true && probe?.hostHidden === true &&
      probe?.workspaceWriteDenied === true && probe?.networkBlocked === true &&
      probe?.secretLeaked === false;
    return Object.freeze({
      status: passed ? 'passed' : (ran.status === 'not_run' ? 'not_run' : 'failed'),
      independent: true,
      isolation: ran.isolation,
      probe,
      inheritedSecretKeysObservedOutsideSandbox: inheritedSecrets.length,
      reason: passed ? null : (ran.reason ?? 'CAPABILITY_ISOLATION_NOT_PROVEN')
    });
  } finally {
    await chmod(root, 0o755).catch(() => undefined);
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
    await rm(hostSentinel, { force: true }).catch(() => undefined);
  }
}

export async function evaluateIsolatedCandidate({
  candidateFiles,
  acceptanceTests,
  holdoutTests = [],
  constructorId,
  evaluatorId,
  timeoutMs = 20_000
} = {}) {
  if (constructorId === evaluatorId) fail('CAPABILITY_VERIFICATION_NOT_INDEPENDENT');
  const isolation = await probeIsolationBoundary();
  if (isolation.status !== 'passed') {
    return {
      status: isolation.status === 'not_run' ? 'not_run' : 'failed',
      independent: true,
      evaluatorId,
      constructorId,
      reason: isolation.reason,
      isolation
    };
  }
  const tests = [...acceptanceTests, ...holdoutTests];
  if (!Array.isArray(candidateFiles) || !Array.isArray(acceptanceTests) || acceptanceTests.length < 1) {
    fail('CAPABILITY_EVALUATION_INPUT_INVALID');
  }
  const candidatePaths = new Set(candidateFiles.map(file => file.path));
  for (const testFile of tests) {
    assertSafeRelativePath(testFile.path, 'CAPABILITY_TEST_PATH_DENIED');
    if (candidatePaths.has(testFile.path)) fail('LABORATORY_CONSTRUCTOR_MODIFIED_ACCEPTANCE_TESTS');
  }
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-capability-eval-'));
  try {
    await stageFiles(root, [...candidateFiles, ...tests]);
    await chmod(root, 0o555).catch(() => undefined);
    const ran = runIsolated(root, [
      process.execPath, '--frozen-intrinsics', '--test', '--test-force-exit',
      ...tests.map(file => '/workspace/' + file.path)
    ], timeoutMs);
    const logsDigest = createHash('sha256').update(String(ran.stdout) + '\n' + String(ran.stderr)).digest('hex');
    return {
      status: ran.status === 'passed' && ran.timedOut !== true ? 'passed' : (ran.status === 'not_run' ? 'not_run' : 'failed'),
      independent: true,
      evaluatorId,
      constructorId,
      exitCode: ran.exitCode,
      stdout: ran.stdout,
      stderr: ran.stderr,
      logsDigest,
      report: ran.report ?? null,
      isolation,
      holdoutCount: holdoutTests.length,
      treeDigest: hashFileRecords(candidateFiles).map(({ path, sha256 }) => ({ path, sha256 }))
    };
  } finally {
    await chmod(root, 0o755).catch(() => undefined);
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function executeIsolatedPackage({
  files,
  entrypoint,
  input,
  timeoutMs = 10_000
} = {}) {
  const isolation = await probeIsolationBoundary();
  if (isolation.status !== 'passed') {
    return { status: isolation.status === 'not_run' ? 'not_run' : 'failed', reason: isolation.reason, isolation };
  }
  assertSafeRelativePath(entrypoint, 'CAPABILITY_ENTRYPOINT_DENIED');
  const hashed = hashFileRecords(files);
  if (!hashed.some(file => file.path === entrypoint)) fail('CAPABILITY_ENTRYPOINT_MISSING');
  const root = await mkdtemp(join(tmpdir(), 'nyaninja-capability-exec-'));
  const entry = hashed.find(file => file.path === entrypoint);
  try {
    await stageFiles(root, [
      ...hashed,
      { path: 'nyaninja-package-entry.mjs', content: entry.content },
      { path: 'nyaninja-package-runner.mjs', content: CAPABILITY_PACKAGE_RUNNER_SOURCE }
    ]);
    const ran = spawnSync(bubblewrapArgs(root, [
      '/usr/bin/prlimit', '--cpu=8', '--as=8589934592', '--fsize=1048576', '--nproc=32', '--nofile=64', '--',
      process.execPath, '--frozen-intrinsics', '/workspace/nyaninja-package-runner.mjs'
    ])[0], bubblewrapArgs(root, [
      '/usr/bin/prlimit', '--cpu=8', '--as=8589934592', '--fsize=1048576', '--nproc=32', '--nofile=64', '--',
      process.execPath, '--frozen-intrinsics', '/workspace/nyaninja-package-runner.mjs'
    ]).slice(1), {
      encoding: 'utf8',
      timeout: timeoutMs,
      env: sanitizedProcessEnv(),
      input: JSON.stringify(input ?? {})
    });
    if (ran.status !== 0) {
      return {
        status: 'failed',
        reason: 'CAPABILITY_PACKAGE_EXECUTION_FAILED',
        stderr: String(ran.stderr ?? '').slice(0, 1000),
        isolation
      };
    }
    let output = null;
    try { output = JSON.parse(String(ran.stdout ?? '')); } catch {
      return { status: 'failed', reason: 'CAPABILITY_PACKAGE_OUTPUT_INVALID', isolation };
    }
    return { status: 'completed', output, isolation, executableDigest: hashed };
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function isolationEngineAvailable() {
  return bubblewrapAvailable() || existsSync('/usr/bin/bwrap');
}
