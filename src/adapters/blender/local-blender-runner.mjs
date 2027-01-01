/**
 * Local headless Blender runner for tests and acceptance on this machine.
 * Production chat uses the existing execution computer, not this helper.
 */
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { redactSensitiveText } from '../../core/secret-redaction.mjs';
import { blenderResultBoundToRequest } from '../../core/blender-operations.mjs';

const DIAGNOSTIC_LIMIT = 6000;

function tailText(value, limit) {
  const text = String(value || '');
  return text.length <= limit ? text : text.slice(-limit);
}

export function formatBlenderFailureDiagnostic({ stdout = '', stderr = '' } = {}) {
  const err = redactSensitiveText(stderr).trim();
  const out = redactSensitiveText(stdout);
  const traceAt = out.lastIndexOf('Traceback (most recent call last)');
  const relevant = traceAt >= 0 ? out.slice(Math.max(0, traceAt - 240)) : tailText(out, 3000);
  const parts = [];
  if (err) parts.push(tailText(err, 2000));
  if (relevant.trim()) parts.push(tailText(relevant, 4000));
  const diagnostic = parts.join('\n');
  return diagnostic.length <= DIAGNOSTIC_LIMIT ? diagnostic : diagnostic.slice(-DIAGNOSTIC_LIMIT);
}

async function exists(file) {
  try {
    await access(file, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

export function createLocalBlenderRunner({
  workspace,
  blenderBin = 'blender',
  scriptPath
} = {}) {
  if (typeof workspace !== 'string' || !workspace) throw new Error('BLENDER_WORKSPACE_REQUIRED');
  if (typeof scriptPath !== 'string' || !scriptPath) throw new Error('BLENDER_SCRIPT_REQUIRED');
  const root = path.resolve(workspace);
  let cachedObservation = null;

  const runProcess = (command, args, timeoutMs) => new Promise((resolve) => {
    const child = spawn(command, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({ timedOut: true, exitCode: 124, stdout, stderr });
    }, timeoutMs);
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => {
      finish({
        timedOut: false,
        exitCode: 127,
        stdout,
        stderr: String(error?.message || error),
        spawnError: error?.code || 'SPAWN_ERROR'
      });
    });
    child.on('close', exitCode => {
      finish({ timedOut: false, exitCode, stdout, stderr });
    });
  });

  return {
    workspace: root,
    async observe() {
      if (cachedObservation) return { ...cachedObservation, toolchainReused: true };
      const version = await runProcess(blenderBin, ['--background', '--factory-startup', '--version'], 15000);
      const available = version.exitCode === 0;
      const numpy = await runProcess('python3', ['-I', '-c', 'import numpy; print(numpy.__version__)'], 8000);
      cachedObservation = {
        schema: 'nyaninja/computer-observation/v1',
        blenderAvailable: available,
        toolchainReused: false,
        toolchain: [
          { name: 'blender', available, version: available ? String(version.stdout).split('\n')[0].trim() : null },
          { name: 'python3', available: true, version: process.version },
          { name: 'numpy', available: numpy.exitCode === 0, version: numpy.exitCode === 0 ? String(numpy.stdout).trim() : null }
        ]
      };
      return { ...cachedObservation };
    },
    async run(request, { timeoutMs = 180000 } = {}) {
      await mkdir(path.join(root, 'assets/application'), { recursive: true });
      const geomLib = path.join(path.dirname(scriptPath), 'blender_geom_lib.py');
      if (await exists(geomLib)) {
        const destination = path.join(root, 'assets/application/blender_geom_lib.py');
        const source = await readFile(geomLib);
        const current = await exists(destination) ? await readFile(destination) : null;
        if (!current || !current.equals(source)) await writeFile(destination, source);
      }
      const requestPath = path.join(root, 'assets/application/request.json');
      const resultPath = path.join(root, 'assets/application/result.json');
      const requestId = typeof request?.requestId === 'string' && request.requestId ? request.requestId : randomUUID();
      const boundRequest = { ...request, requestId };
      const encoded = JSON.stringify(boundRequest);
      const requestSha256 = createHash('sha256').update(encoded).digest('hex');
      await writeFile(requestPath, encoded);
      await writeFile(resultPath, '');
      const ran = await runProcess(blenderBin, [
        '--background', '--factory-startup', '--python-exit-code', '1',
        '--python', scriptPath, '--',
        '--request', requestPath, '--result', resultPath, '--workspace', root
      ], timeoutMs);
      if (ran.timedOut) return { status: 'unknown', reason: 'BLENDER_TIMEOUT', terminal: ran };
      if (ran.exitCode !== 0) {
        return {
          status: 'failed',
          reason: 'BLENDER_EXECUTION_FAILED',
          diagnostic: formatBlenderFailureDiagnostic(ran),
          terminal: ran
        };
      }
      if (!(await exists(resultPath))) {
        return { status: 'unknown', reason: 'BLENDER_RESULT_UNBOUND', terminal: ran };
      }
      let parsed = null;
      try { parsed = JSON.parse(await readFile(resultPath, 'utf8')); } catch { parsed = null; }
      if (!blenderResultBoundToRequest(parsed, { requestId, requestSha256 })) {
        return { status: 'unknown', reason: 'BLENDER_RESULT_UNBOUND', terminal: ran };
      }
      return { status: 'ok', result: parsed, terminal: ran };
    },
    async readBytes(relativePath) {
      const target = path.resolve(root, relativePath);
      if (!target.startsWith(root + path.sep) && target !== root) throw new Error('BLENDER_PATH_INVALID');
      if (!(await exists(target))) return null;
      return readFile(target);
    },
    async blendExists(relativePath = 'assets/application/scene.blend') {
      return (await exists(path.join(root, relativePath))) ||
        (await exists(path.join(root, 'assets/application/persist/blend-manifest.json')));
    }
  };
}
