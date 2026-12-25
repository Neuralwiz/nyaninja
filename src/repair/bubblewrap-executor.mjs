import { spawn } from 'node:child_process';
import { access, chmod, lstat, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { REPAIR_DIAGNOSTIC_EXECUTOR_SCHEMA, REPAIR_DIAGNOSTIC_OPERATIONS } from './diagnostic-executor.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const PROBE_MARKER = '__NYANINJA_SANDBOX_PROBE__';

function cleanEnvironment() {
  return {
    PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
    HOME: '/tmp',
    TMPDIR: '/tmp',
    NODE_OPTIONS: '--max-old-space-size=1024',
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    NODE_ENV: 'test'
  };
}

export function buildCandidateRunnerSource() {
  return [
    "import { readFileSync, writeSync, closeSync } from 'node:fs';",
    "import { pathToFileURL } from 'node:url';",
    "const parse = JSON.parse.bind(JSON);",
    "const stringify = JSON.stringify.bind(JSON);",
    "const asString = String;",
    "const input = parse(readFileSync(0, 'utf8'));",
    "closeSync(0);",
    "const marker = input.marker;",
    "const cases = input.cases;",
    "const candidatePath = process.argv[1];",
    "const exportName = process.argv[2];",
    "const candidate = await import(pathToFileURL(candidatePath).href);",
    "const operation = candidate[exportName];",
    "if (typeof operation !== 'function') throw new Error('CANDIDATE_EXPORT_INVALID');",
    "const results = [];",
    "for (const item of cases) {",
    "  try {",
    "    const result = { ok: true, value: await operation(...item.args) };",
    "    stringify(result);",
    "    results.push(result);",
    "  } catch (error) {",
    "    results.push({ ok: false, error: asString(error?.message ?? error).slice(0, 500) });",
    "  }",
    "}",
    "writeSync(1, marker + stringify({ results }) + '\\n');"
  ].join('\n');
}
function probeWrapper(sentinelPath) {
  return [
    "import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';",
    "import { createConnection } from 'node:net';",
    "const sentinel = process.argv[1];",
    "let hostHidden = false;",
    "try { readFileSync(sentinel); } catch (error) { hostHidden = error.code === 'ENOENT'; }",
    "let workspaceReadOnly = false;",
    "try { writeFileSync('/workspace/.nyaninja-write-probe', 'blocked'); } catch (error) { workspaceReadOnly = error.code === 'EROFS'; }",
    "const networkBlocked = await new Promise(resolve => {",
    "  const socket = createConnection({ host: '1.1.1.1', port: 80 });",
    "  const timer = setTimeout(() => { socket.destroy(); resolve(true); }, 1200);",
    "  socket.once('connect', () => { clearTimeout(timer); socket.destroy(); resolve(false); });",
    "  socket.once('error', () => { clearTimeout(timer); resolve(true); });",
    "});",
    "try { unlinkSync('/workspace/.nyaninja-write-probe'); } catch {}",
    "const result = { hostHidden, workspaceReadOnly, networkBlocked };",
    "process.stdout.write('\\n" + PROBE_MARKER + "' + JSON.stringify(result) + '\\n');"
  ].join('\n');
}
function bindHostNodeBinary(argv) {
  const execPath = process.execPath;
  if (typeof execPath !== 'string' || !execPath.startsWith('/')) return;
  const standardRoots = ['/usr', '/bin', '/lib', '/lib64', '/opt'];
  if (standardRoots.some(root => execPath === root || execPath.startsWith(root + '/'))) return;
  const parts = execPath.split('/').filter(Boolean);
  let dir = '';
  for (const part of parts.slice(0, -1)) {
    dir += '/' + part;
    argv.push('--dir', dir);
  }
  argv.push('--ro-bind', execPath, execPath);
}

function buildBubblewrapArgs({ workspacePath, code, args = [], nodeArgs = null, frozenIntrinsics = true, instructionsPath = null }) {
  const argv = [
    '--die-with-parent',
    '--new-session',
    '--unshare-user',
    '--unshare-pid',
    '--unshare-net',
    '--unshare-ipc',
    '--unshare-uts',
    '--disable-userns',
    '--uid', '65534',
    '--gid', '65534',
    '--cap-drop', 'ALL',
    '--clearenv'
  ];
  for (const mount of ['/usr', '/bin', '/lib']) argv.push('--ro-bind', mount, mount);
  for (const mount of ['/lib64', '/opt']) argv.push('--ro-bind-try', mount, mount);
  argv.push('--dir', '/etc', '--dir', '/etc/ssl');
  for (const mount of ['/etc/ld.so.cache', '/etc/localtime', '/etc/nsswitch.conf', '/etc/passwd', '/etc/group', '/etc/ssl/certs']) argv.push('--ro-bind-try', mount, mount);
  // Keep isolation intact when the host Node binary lives outside the standard
  // runtime mounts. Bind only that executable, read-only, at the same path.
  bindHostNodeBinary(argv);
  argv.push(
    '--dev', '/dev',
    '--proc', '/proc',
    '--perms', '1777',
    '--size', '67108864',
    '--tmpfs', '/tmp',
    '--ro-bind', workspacePath, '/workspace',
    '--chdir', '/workspace');
  if (typeof instructionsPath === 'string' && instructionsPath.startsWith('/')) {
    argv.push('--dir', '/run', '--ro-bind', instructionsPath, '/run/nyaninja-task-instructions.txt');
  }
  argv.push(
    '--setenv', 'PATH', cleanEnvironment().PATH,
    '--setenv', 'HOME', '/tmp',
    '--setenv', 'TMPDIR', '/tmp',
    '--setenv', 'NODE_OPTIONS', '--max-old-space-size=1024',
    '--setenv', 'LANG', 'C.UTF-8',
    '--setenv', 'LC_ALL', 'C.UTF-8',
    '--setenv', 'NODE_ENV', 'test',
    '--',
    '/usr/bin/prlimit',
    '--cpu=10',
    '--as=8589934592',
    '--fsize=1048576',
    '--nproc=64',
    '--nofile=128',
    '--',
    process.execPath,
    ...(frozenIntrinsics ? ['--frozen-intrinsics'] : []),
    ...(Array.isArray(nodeArgs) ? nodeArgs : ['--input-type=module', '-e', code, ...args])
  );
  return argv;
}

function runProcess(command, args, { input = '', timeoutMs = 15_000, maxOutputBytes = 256 * 1024, signal = null } = {}) {
  return new Promise(resolvePromise => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let overflow = false;
    let aborted = false;
    let settled = false;
    let timer;
    const child = spawn(command, args, {
      cwd: process.cwd(),
      env: cleanEnvironment(),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true
    });
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      resolvePromise({ ...result, aborted, stdout: stdout.slice(-maxOutputBytes), stderr: stderr.slice(-maxOutputBytes) });
    };
    const kill = () => {
      let groupKilled = false;
      if (child.pid && process.platform !== 'win32') {
        try {
          process.kill(-child.pid, 'SIGKILL');
          groupKilled = true;
        } catch {}
      }
      if (!groupKilled) {
        try { child.kill('SIGKILL'); } catch {}
      }
    };
    const abort = () => { aborted = true; kill(); };
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf8');
      if (Buffer.byteLength(stdout) > maxOutputBytes) {
        overflow = true;
        kill();
      }
    });
    child.stderr.on('data', chunk => {
      stderr += chunk.toString('utf8');
      if (Buffer.byteLength(stderr) > maxOutputBytes) {
        overflow = true;
        kill();
      }
    });
    child.on('error', error => finish({
      exitCode: null,
      signal: null,
      timedOut,
      overflow,
      errorCode: ['EAGAIN', 'ENOMEM', 'EMFILE', 'ENFILE'].includes(error.code) ? 'SANDBOX_INFRA_LIMIT' :
        error.code === 'ENOENT' ? 'SANDBOX_INFRA_RUNTIME_UNAVAILABLE' :
        error.code === 'EACCES' ? 'SANDBOX_INFRA_RUNTIME_DENIED' : 'SANDBOX_INFRA_SPAWN_FAILED'
    }));
    child.on('close', (code, signal) => finish({
      exitCode: Number.isInteger(code) ? code : null,
      signal,
      timedOut,
      overflow,
      errorCode: timedOut ? 'SANDBOX_TIMEOUT' : overflow ? 'SANDBOX_OUTPUT_LIMIT' :
        !Number.isInteger(code) && signal === 'SIGKILL' ? 'SANDBOX_TERMINATED_UNCLASSIFIED' : null
    }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function ensureReadable(path) {
  try {
    await access(path);
  } catch {
    throw new Error('REPAIR_SANDBOX_RUNTIME_PATH_MISSING:' + path);
  }
}

async function listWorkspaceFiles(root, current = root, output = []) {
  const entries = await readdir(current, { withFileTypes: true });
  for (const entry of entries) {
    const absolute = join(current, entry.name);
    const stat = await lstat(absolute);
    if (stat.isSymbolicLink()) throw new Error('REPAIR_SANDBOX_SYMLINK_DENIED');
    if (stat.isDirectory()) await listWorkspaceFiles(root, absolute, output);
    else if (stat.isFile()) output.push(relative(root, absolute).split(sep).join('/'));
    else throw new Error('REPAIR_SANDBOX_SPECIAL_FILE_DENIED');
  }
  return output.sort();
}

async function verifyWorkspaceManifest(workspacePath, candidateFiles) {
  if (!Array.isArray(candidateFiles) || !candidateFiles.length) throw new Error('REPAIR_SANDBOX_MANIFEST_INVALID');
  const actualPaths = await listWorkspaceFiles(workspacePath);
  const expectedPaths = candidateFiles.map(file => file.path).sort();
  if (JSON.stringify(actualPaths) !== JSON.stringify(expectedPaths)) throw new Error('REPAIR_SANDBOX_MANIFEST_PATH_MISMATCH');
  for (const file of candidateFiles) {
    const absolute = resolve(workspacePath, file.path);
    const bytes = await readFile(absolute);
    if (sha256(bytes) !== file.sha256) throw new Error('REPAIR_SANDBOX_MANIFEST_DIGEST_MISMATCH');
  }
}

/** Keep frozen project tests in one isolated process; the candidate already ran in a separate sandbox process. */
export function buildProjectTestRunnerArgs(testFiles) {
  if (!Array.isArray(testFiles) || testFiles.length < 1 || testFiles.length > 100 ||
      testFiles.some(path => typeof path !== 'string' || !path || path.startsWith('/') || path.includes('..'))) {
    throw new Error('REPAIR_SANDBOX_PROJECT_TEST_ARGS_INVALID');
  }
  return ['--experimental-test-isolation=none', '--test', ...testFiles];
}

function parseMarkedJson(stdout, marker) {
  const lines = stdout.split(/\r?\n/).filter(value => value.startsWith(marker));
  if (lines.length === 0) throw new Error('REPAIR_SANDBOX_RESULT_MISSING');
  if (lines.length !== 1) throw new Error('REPAIR_SANDBOX_RESULT_DUPLICATE');
  try { return JSON.parse(lines[0].slice(marker.length)); }
  catch { throw new Error('REPAIR_SANDBOX_RESULT_INVALID_JSON'); }
}

/**
 * Linux user/mount/PID/network namespace executor for ephemeral GitHub-hosted VMs.
 * The workspace is read-only, /tmp is a fresh tmpfs, host home directories are
 * not mounted, and the candidate receives an allowlisted empty environment.
 * A missing or unavailable bwrap runtime fails closed; there is no host fallback.
 */
export function createBubblewrapRepairExecutor({
  evaluatorPath,
  timeoutMs = 60_000,
  maxOutputBytes = 256 * 1024,
  bwrapPath = 'bwrap'
} = {}) {
  if (typeof evaluatorPath !== 'string' || !evaluatorPath.trim()) throw new Error('REPAIR_SANDBOX_EVALUATOR_REQUIRED');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60_000) throw new Error('REPAIR_SANDBOX_TIMEOUT_INVALID');
  if (!Number.isInteger(maxOutputBytes) || maxOutputBytes < 1024 || maxOutputBytes > 2 * 1024 * 1024) throw new Error('REPAIR_SANDBOX_OUTPUT_LIMIT_INVALID');

  const environment = Object.freeze({
    kind: 'bubblewrap-linux-userns-v1',
    filesystem: 'read-only candidate workspace; read-only system mounts; 64 MiB tmpfs /tmp; host home not mounted',
    network: 'unshared network namespace; no outbound network route',
    processes: 'isolated PID namespace; uid/gid 65534; nested user namespaces disabled; all capabilities dropped; CPU, address-space, file-size, process-count and descriptor limits; hard timeout',
    credentials: 'cleared environment with explicit allowlist; no model, GitHub, or Cloudflare secrets',
    evaluator: 'trusted host-side evaluator; candidate runs in a separate sandbox process'
  });

  async function runSandbox(workspacePath, code, args = [], input = '', limit = timeoutMs, { frozenIntrinsics = true } = {}) {
    const argv = buildBubblewrapArgs({ workspacePath, code, args, frozenIntrinsics });
    return runProcess(bwrapPath, argv, { input, timeoutMs: limit, maxOutputBytes });
  }

  async function runSandboxNode(workspacePath, nodeArgs, limit = timeoutMs, frozenIntrinsics = true, signal = null, instructionsPath = null) {
    const argv = buildBubblewrapArgs({ workspacePath, nodeArgs, frozenIntrinsics, instructionsPath });
    return runProcess(bwrapPath, argv, { timeoutMs: limit, maxOutputBytes, signal });
  }

  async function runBoundaryProbe(workspacePath, sentinelPath, limit = timeoutMs) {
    const workspaceStat = await stat(workspacePath);
    await chmod(workspacePath, 0o777);
    try {
      const probe = await runSandbox(workspacePath, probeWrapper(sentinelPath), [sentinelPath], '', Math.min(limit, 5000));
      if (probe.exitCode !== 0 || probe.timedOut || probe.overflow) throw new Error('REPAIR_SANDBOX_PREFLIGHT_FAILED');
      const boundary = parseMarkedJson(probe.stdout, PROBE_MARKER);
      if (boundary.hostHidden !== true || boundary.workspaceReadOnly !== true || boundary.networkBlocked !== true) {
        throw new Error('REPAIR_SANDBOX_BOUNDARY_PROBE_FAILED');
      }
      return boundary;
    } finally {
      await chmod(workspacePath, workspaceStat.mode & 0o777);
    }
  }

  async function probeBoundary() {
    const workspacePath = await mkdtemp(join(tmpdir(), 'nyaninja-conformance-workspace-'));
    const sentinelPath = join(tmpdir(), 'nyaninja-conformance-host-sentinel-' + randomUUID());
    await writeFile(sentinelPath, 'host-only-conformance-sentinel', { flag: 'wx', mode: 0o600 });
    try {
      const version = await runProcess(bwrapPath, ['--version'], { timeoutMs: 3000, maxOutputBytes: 4096 });
      if (version.exitCode !== 0 || version.timedOut || version.overflow) throw new Error('REPAIR_SANDBOX_RUNNER_VERSION_UNAVAILABLE');
      return {
        runnerId: 'bubblewrap-linux-userns-v1',
        runnerVersion: version.stdout.trim().slice(0, 160),
        hostPlatform: process.platform,
        hostArchitecture: process.arch,
        nodeVersion: process.version,
        boundaryProbe: await runBoundaryProbe(workspacePath, sentinelPath)
      };
    } finally {
      await rm(sentinelPath, { force: true });
      await rm(workspacePath, { recursive: true, force: true });
    }
  }

  return Object.freeze({
    id: 'bubblewrap-linux-userns-v1',
    environment,
    supportsBoundedDiagnostics: true,
    probeBoundary,
    async executeCommand({ workspacePath, argv, signal = null, instructionsPath = null } = {}) {
      if (typeof workspacePath !== 'string' || !workspacePath ||
          !Array.isArray(argv) || argv.length < 2 || argv.length > 24 ||
          !['node', process.execPath].includes(argv[0]) ||
          !argv.every(arg => typeof arg === 'string' && arg.length <= 500) ||
          argv.slice(1).some(arg => ['-e', '--eval', '-p', '--print', '-r', '--require', '--import', '--loader', '--experimental-loader'].includes(arg) ||
            arg.startsWith('--inspect') || arg.startsWith('--debug'))) {
        throw new Error('REPAIR_SANDBOX_COMMAND_INVALID');
      }
      if (instructionsPath != null) {
        if (typeof instructionsPath !== 'string' || !instructionsPath.startsWith('/') ||
            instructionsPath === workspacePath || instructionsPath.startsWith(workspacePath + '/')) {
          throw new Error('REPAIR_SANDBOX_INSTRUCTIONS_PATH_INVALID');
        }
        const info = await lstat(instructionsPath);
        if (!info.isFile() || info.isSymbolicLink() || info.size > 16 * 1024) {
          throw new Error('REPAIR_SANDBOX_INSTRUCTIONS_PATH_INVALID');
        }
      }
      const startedAt = new Date().toISOString();
      const execution = await runSandboxNode(workspacePath, argv.slice(1), timeoutMs, true, signal, instructionsPath);
      return {
        ...execution,
        argv: [...argv],
        startedAt,
        finishedAt: new Date().toISOString(),
        executed: Number.isInteger(execution.exitCode)
      };
    },
    async evaluate({ workspacePath, evaluator, candidate, diagnostic = null } = {}) {
      if (!evaluator || typeof evaluator.sha256 !== 'string' || !candidate) throw new Error('REPAIR_SANDBOX_EVALUATION_INPUT_INVALID');
      let executionTimeoutMs = timeoutMs;
      if (diagnostic !== null) {
        const operationId = diagnostic?.operationId;
        const registered = typeof operationId === 'string' && Object.hasOwn(REPAIR_DIAGNOSTIC_OPERATIONS, operationId)
          ? REPAIR_DIAGNOSTIC_OPERATIONS[operationId] : null;
        if (diagnostic?.schema !== REPAIR_DIAGNOSTIC_EXECUTOR_SCHEMA || !registered ||
            registered.mode !== 'baseline_evaluator' || diagnostic.budgetMs !== registered.budgetMs) {
          throw new Error('REPAIR_SANDBOX_DIAGNOSTIC_OPERATION_DENIED');
        }
        executionTimeoutMs = Math.min(timeoutMs, registered.budgetMs);
      }
      await ensureReadable(evaluatorPath);
      const evaluatorBytes = await readFile(evaluatorPath);
      const evaluatorDigest = sha256(evaluatorBytes);
      if (evaluatorDigest !== evaluator.sha256) throw new Error('REPAIR_SANDBOX_EVALUATOR_DIGEST_MISMATCH');
      // Import the exact bytes that were hashed. Relative imports are intentionally
      // unsupported so an evaluator cannot pull in unpinned host-side code.
      const evaluatorModule = await import('data:text/javascript;base64,' + evaluatorBytes.toString('base64'));
      const contract = evaluatorModule.candidateContract;
      const validWorkspacePath = value => typeof value === 'string' && !value.startsWith('/') &&
        !value.includes(String.fromCharCode(92)) && value.split('/').every(part => part && part !== '.' && part !== '..');
      const testFiles = contract?.testFiles ?? [];
      if (!contract || !validWorkspacePath(contract.file) ||
          typeof contract.exportName !== 'string' || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(contract.exportName) ||
          !Array.isArray(testFiles) || testFiles.length > 100 ||
          new Set(testFiles).size !== testFiles.length || testFiles.some(path => !validWorkspacePath(path)) ||
          (contract.frozenIntrinsics != null && typeof contract.frozenIntrinsics !== 'boolean') ||
          typeof evaluatorModule.createCases !== 'function' || typeof evaluatorModule.verifyResults !== 'function') {
        throw new Error('REPAIR_SANDBOX_EVALUATOR_CONTRACT_INVALID');
      }
      await verifyWorkspaceManifest(workspacePath, candidate.files);
      if (!candidate.files.some(file => file.path === contract.file)) {
        throw new Error('REPAIR_SANDBOX_CANDIDATE_ENTRYPOINT_MISSING');
      }
      if (testFiles.some(path => !candidate.files.some(file => file.path === path))) {
        throw new Error('REPAIR_SANDBOX_PROJECT_TEST_FILE_MISSING');
      }
      const cases = await evaluatorModule.createCases();
      if (!Array.isArray(cases) || !cases.length || cases.length > 2000 ||
          cases.some(item => !item || !Array.isArray(item.args))) {
        throw new Error('REPAIR_SANDBOX_EVALUATOR_CASES_INVALID');
      }
      const casesJson = JSON.stringify(cases);
      const resultMarker = '__NYANINJA_' + randomUUID() + '__';
      const frozenIntrinsics = contract.frozenIntrinsics !== false;
      if (Buffer.byteLength(casesJson, 'utf8') > 1024 * 1024) {
        throw new Error('REPAIR_SANDBOX_EVALUATOR_CASES_TOO_LARGE');
      }

      const sentinelPath = join(tmpdir(), 'nyaninja-host-sentinel-' + randomUUID());
      await writeFile(sentinelPath, 'host-only-secret-marker', { flag: 'wx', mode: 0o600 });
      const executionDeadline = Date.now() + executionTimeoutMs;
      const remainingExecutionMs = () => {
        const remaining = executionDeadline - Date.now();
        if (remaining <= 0) throw new Error('REPAIR_SANDBOX_DIAGNOSTIC_BUDGET_EXHAUSTED');
        return remaining;
      };
      try {
        const probeResult = await runBoundaryProbe(workspacePath, sentinelPath, remainingExecutionMs());

        const execution = await runSandbox(
          workspacePath,
          buildCandidateRunnerSource(),
          ['/workspace/' + contract.file, contract.exportName],
          JSON.stringify({ marker: resultMarker, cases }),
          remainingExecutionMs(),
          { frozenIntrinsics }
        );
        if (execution.exitCode !== 0 || execution.timedOut || execution.overflow) {
          return {
            status: 'failed',
            exitCode: execution.exitCode,
            testsPassed: false,
            evaluatorSha256: evaluator.sha256,
            errorCode: execution.errorCode ?? 'REPAIR_SANDBOX_CANDIDATE_FAILED',
            sandbox: {
              ...environment,
              boundaryProbe: probeResult,
              candidateExitCode: execution.exitCode,
              candidateSignal: execution.signal,
              candidateTimedOut: execution.timedOut,
              candidateStderr: execution.stderr.slice(-1200),
              candidateStdout: execution.stdout.slice(-1200)
            }
          };
        }
        let payload;
        try { payload = parseMarkedJson(execution.stdout, resultMarker); }
        catch (error) {
          return { status: 'failed', exitCode: execution.exitCode, testsPassed: false, evaluatorSha256: evaluator.sha256, errorCode: error.message, sandbox: { ...environment, boundaryProbe: probeResult, candidateExitCode: execution.exitCode, candidateSignal: execution.signal, candidateTimedOut: execution.timedOut, candidateStderr: execution.stderr.slice(-1200), candidateStdout: execution.stdout.slice(-1200) } };
        }
        const results = payload?.results;
        if (!Array.isArray(results) || results.length !== cases.length) {
          return { status: 'failed', exitCode: execution.exitCode, testsPassed: false, evaluatorSha256: evaluator.sha256, errorCode: 'REPAIR_SANDBOX_RESULT_COUNT_MISMATCH', sandbox: { ...environment, boundaryProbe: probeResult, candidateExitCode: execution.exitCode, candidateStderr: execution.stderr.slice(-1200), candidateStdout: execution.stdout.slice(-1200) } };
        }
        let testSuite = null;
        if (testFiles.length) {
          const projectTestRun = await runSandboxNode(workspacePath, buildProjectTestRunnerArgs(testFiles), remainingExecutionMs(), frozenIntrinsics);
          testSuite = {
            exitCode: projectTestRun.exitCode,
            errorCode: projectTestRun.errorCode,
            stdout: projectTestRun.stdout,
            stderr: projectTestRun.stderr
          };
        }
        const verification = await evaluatorModule.verifyResults(cases, results);
        if (!verification || typeof verification.passed !== 'boolean') {
          throw new Error('REPAIR_SANDBOX_EVALUATOR_RESULT_INVALID');
        }
        const projectTestsPassed = testFiles.length === 0 ||
          (testSuite?.exitCode === 0 && !testSuite?.errorCode);
        const allChecksPassed = verification.passed && projectTestsPassed;
        return {
          status: allChecksPassed ? 'completed' : 'failed',
          exitCode: allChecksPassed ? 0 : 1,
          testsPassed: allChecksPassed,
          evaluatorSha256: evaluator.sha256,
          artifactDigest: sha256(JSON.stringify(candidate.files)),
          logsDigest: sha256(execution.stdout + '\n' + execution.stderr + '\n' + (testSuite?.stdout ?? '') + '\n' + (testSuite?.stderr ?? '')),
          errorCode: !verification.passed ? (verification.reason ?? 'HIDDEN_HOLDOUT_FAILED') :
            !projectTestsPassed ? 'PROJECT_TEST_SUITE_FAILED' : null,
          sandbox: {
            ...environment,
            boundaryProbe: probeResult,
            holdoutPassed: verification.passedCases,
            holdoutTotal: verification.totalCases,
            holdoutFailures: verification.failures ?? [],
            testSuite: testSuite ? {
              passed: projectTestsPassed,
              exitCode: testSuite.exitCode,
              errorCode: testSuite.errorCode,
              files: testFiles,
              stdout: testSuite.stdout,
              stderr: testSuite.stderr
            } : null
          }
        };
      } finally {
        await rm(sentinelPath, { force: true });
      }
    }
  });
}

export { buildBubblewrapArgs };
