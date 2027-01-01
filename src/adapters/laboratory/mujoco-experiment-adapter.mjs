/**
 * Read-only Laboratory adapter for the existing MuJoCo experiment script.
 * Missing runtime stays not_run. A replay match is not physical validation
 * and not product verification.
 */
import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';

export const MUJOCO_EXPERIMENT_TOOL = 'laboratory_mujoco_experiment';
export const MUJOCO_EXPERIMENT_VERIFIER = 'laboratory_mujoco_experiment_verify';
export const MUJOCO_PYTHON = '/opt/mujoco/bin/python';
export const MUJOCO_SCRIPT = '/usr/local/bin/mujoco-experiment.py';

const INPUT_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    xml: { type: 'string', minLength: 16, maxLength: 128000 },
    steps: { type: 'integer', minimum: 1, maximum: 5000 },
    sampleEvery: { type: 'integer', minimum: 1, maximum: 5000 },
    controls: { type: 'array', maxItems: 128, items: { type: 'number' } }
  },
  required: ['xml', 'steps'],
  additionalProperties: false
});

const VERIFY_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    xml: { type: 'string', minLength: 16, maxLength: 128000 },
    steps: { type: 'integer', minimum: 1, maximum: 5000 },
    sampleEvery: { type: 'integer', minimum: 1, maximum: 5000 },
    controls: { type: 'array', maxItems: 128, items: { type: 'number' } },
    evidenceSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    modelSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' }
  },
  required: ['xml', 'steps', 'evidenceSha256', 'modelSha256'],
  additionalProperties: false
});

function notRun(reason) {
  return Object.freeze({
    schema: 'nyaninja/laboratory-mujoco-experiment/v1',
    status: 'not_run',
    reason,
    physicalValidation: 'not_run',
    independentVerification: 'not_run',
    productVerification: 'not_run',
    modelCostUsd: 0,
    computeCostUsd: null,
    computeCostStatus: 'not_run'
  });
}

async function runtimeAvailable(python = MUJOCO_PYTHON, script = MUJOCO_SCRIPT) {
  try {
    await access(python, constants.X_OK);
    await access(script, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function readProc(pid) {
  return Promise.all([
    import('node:fs/promises').then(fs => fs.readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '')),
    import('node:fs/promises').then(fs => fs.readFile(`/proc/${pid}/status`, 'utf8').catch(() => ''))
  ]).then(([stat, status]) => {
    const parts = stat.trim().split(/\s+/);
    const ticks = Number(parts[13] || 0) + Number(parts[14] || 0);
    const rss = /VmRSS:\s+(\d+)\s+kB/.exec(status);
    const hwm = /VmHWM:\s+(\d+)\s+kB/.exec(status);
    return {
      cpuTicks: Number.isFinite(ticks) ? ticks : 0,
      rssBytes: rss ? Number(rss[1]) * 1024 : null,
      peakRssBytes: hwm ? Number(hwm[1]) * 1024 : null
    };
  });
}

export async function runMujocoExperimentScript(spec, {
  python = MUJOCO_PYTHON,
  script = MUJOCO_SCRIPT,
  timeoutMs = 30_000
} = {}) {
  if (!(await runtimeAvailable(python, script))) {
    return notRun('MUJOCO_RUNTIME_UNAVAILABLE');
  }
  const started = process.hrtime.bigint();
  const child = spawn(python, ['-I', script], {
    stdio: ['pipe', 'pipe', 'pipe']
  });
  let stdout = '';
  let stderr = '';
  let peakRssBytes = 0;
  let cpuTicks = 0;
  const sample = async () => {
    if (!child.pid) return;
    const usage = await readProc(child.pid);
    cpuTicks = Math.max(cpuTicks, usage.cpuTicks);
    if (usage.peakRssBytes) peakRssBytes = Math.max(peakRssBytes, usage.peakRssBytes);
    else if (usage.rssBytes) peakRssBytes = Math.max(peakRssBytes, usage.rssBytes);
  };
  const timer = setInterval(() => { sample().catch(() => {}); }, 20);
  const timeout = setTimeout(() => { child.kill('SIGKILL'); }, timeoutMs);
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.stdin.end(JSON.stringify(spec));
  const exitCode = await new Promise(resolve => child.on('close', resolve));
  clearInterval(timer);
  clearTimeout(timeout);
  await sample().catch(() => {});
  const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
  let parsed = null;
  try { parsed = JSON.parse(stdout); } catch { parsed = null; }
  if (!parsed || typeof parsed !== 'object') {
    return Object.freeze({
      ...notRun('MUJOCO_EXPERIMENT_OUTPUT_INVALID'),
      status: 'failed',
      reason: 'MUJOCO_EXPERIMENT_OUTPUT_INVALID',
      exitCode,
      durationMs,
      cpuTicks,
      peakRssBytes: peakRssBytes || null,
      stderr: stderr.slice(0, 500)
    });
  }
  const passed = exitCode === 0 && parsed.status === 'passed' && parsed.replayMatches === true;
  return Object.freeze({
    schema: 'nyaninja/laboratory-mujoco-experiment/v1',
    status: passed ? 'passed' : (parsed.status === 'failed' || exitCode !== 0 ? 'failed' : 'not_run'),
    reason: passed ? null : (parsed.reason || 'MUJOCO_EXPERIMENT_FAILED'),
    engineVersion: parsed.engineVersion ?? null,
    modelSha256: parsed.modelSha256 ?? null,
    protocolSha256: parsed.protocolSha256 ?? null,
    evidenceSha256: parsed.evidenceSha256 ?? null,
    replayMatches: parsed.replayMatches === true,
    steps: parsed.steps ?? spec.steps,
    bodyNames: Array.isArray(parsed.bodyNames) ? parsed.bodyNames : [],
    frameCount: Array.isArray(parsed.frames) ? parsed.frames.length : 0,
    physicalValidation: 'not_run',
    independentVerification: 'not_run',
    productVerification: 'not_run',
    modelCostUsd: 0,
    computeCostUsd: null,
    computeCostStatus: 'not_run',
    durationMs,
    cpuTicks,
    peakRssBytes: peakRssBytes || null,
    exitCode
  });
}

export function createMujocoExperimentTools({
  runExperiment = runMujocoExperimentScript
} = {}) {
  if (typeof runExperiment !== 'function') throw new Error('MUJOCO_EXPERIMENT_RUNNER_REQUIRED');

  const adapter = {
    name: MUJOCO_EXPERIMENT_TOOL,
    version: '1.0.0',
    description: 'Run the existing bounded MuJoCo MJCF experiment script in Laboratory. Returns replay-checked simulation observations. This is not physical validation, Godot runtime proof, or product verification.',
    risk: 'read',
    capabilities: ['mission.research'],
    effects: [],
    inputSchema: INPUT_SCHEMA,
    async execute(input) {
      return runExperiment({
        xml: input.xml,
        steps: input.steps,
        ...(input.sampleEvery ? { sampleEvery: input.sampleEvery } : {}),
        ...(input.controls ? { controls: input.controls } : {})
      });
    }
  };

  const verifier = {
    name: MUJOCO_EXPERIMENT_VERIFIER,
    version: '1.0.0',
    description: 'Independently re-run a MuJoCo experiment receipt and compare model and evidence digests. Missing runtime stays not_run. A match is still not product verification.',
    risk: 'read',
    capabilities: ['mission.research'],
    effects: [],
    inputSchema: VERIFY_SCHEMA,
    async execute(input) {
      const observed = await runExperiment({
        xml: input.xml,
        steps: input.steps,
        ...(input.sampleEvery ? { sampleEvery: input.sampleEvery } : {}),
        ...(input.controls ? { controls: input.controls } : {})
      });
      if (observed.status === 'not_run') {
        return Object.freeze({
          ...observed,
          verdict: 'not_run',
          independentVerification: 'not_run'
        });
      }
      const matched = observed.status === 'passed' &&
        observed.evidenceSha256 === input.evidenceSha256 &&
        observed.modelSha256 === input.modelSha256;
      return Object.freeze({
        schema: 'nyaninja/laboratory-mujoco-experiment-verification/v1',
        status: matched ? 'passed' : 'failed',
        verdict: matched ? 'verified' : 'rejected',
        reason: matched ? null : 'MUJOCO_EXPERIMENT_EVIDENCE_MISMATCH',
        evidenceSha256: observed.evidenceSha256 ?? null,
        modelSha256: observed.modelSha256 ?? null,
        physicalValidation: 'not_run',
        independentVerification: matched ? 'passed' : 'failed',
        productVerification: 'not_run',
        modelCostUsd: 0,
        computeCostUsd: null,
        computeCostStatus: 'not_run',
        durationMs: observed.durationMs ?? null,
        cpuTicks: observed.cpuTicks ?? null,
        peakRssBytes: observed.peakRssBytes ?? null
      });
    }
  };

  return Object.freeze([adapter, verifier]);
}
