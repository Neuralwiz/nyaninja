/**
 * Trusted runtime capability snapshot composed from an existing computer
 * observation. This is not a second memory store, not permission and not proof
 * of rendering or simulation conformance.
 */
import { composeEnvironmentGenome } from './environment-genome.mjs';

export const RUNTIME_CAPABILITY_SNAPSHOT_SCHEMA = 'nyaninja/runtime-capability-snapshot/v1';
const SHA256 = /^[a-f0-9]{64}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clip = (value, max = 80) => typeof value === 'string' ? value.trim().slice(0, max) : null;

const EXECUTABLE_ALIASES = Object.freeze({
  blender: 'blender',
  python: 'python3',
  python3: 'python3',
  ffmpeg: 'ffmpeg',
  mujoco: 'mujoco',
  numpy: 'numpy',
  node: 'node',
  npm: 'npm',
  git: 'git',
  godot: 'godot',
  blenderPython: 'blenderPython',
  blenderNumpy: 'blenderNumpy',
  mujocoPython: 'mujocoPython'
});

function toolchainRows(observation) {
  const rows = Array.isArray(observation?.toolchain) ? observation.toolchain.slice(0, 12) : [];
  const tools = {};
  for (const row of rows) {
    if (!isRecord(row) || typeof row.name !== 'string' || !row.name) continue;
    const name = row.name.slice(0, 32);
    tools[name] = {
      name,
      available: row.available === true,
      version: clip(row.version, 80),
      path: clip(row.path, 160)
    };
  }
  return tools;
}

function toolLine(tool) {
  if (!tool) return null;
  if (tool.available !== true) return tool.name + ': not_found';
  return tool.name + ': ' + (tool.version || 'available') + (tool.path ? ' @ ' + tool.path : '');
}

export function composeRuntimeCapabilitySnapshot(observation, {
  lockfileDigest = null,
  workspaceDigest = null,
  snapshotId = null,
  securityProfile = 'execution_internet'
} = {}) {
  if (!isRecord(observation) || observation.schema !== 'nyaninja/linux-computer-observation/v1') {
    throw new Error('RUNTIME_CAPABILITY_OBSERVATION_INVALID');
  }
  const tools = toolchainRows(observation);
  const imageIdentity = SHA256.test(observation.imageIdentity ?? '') ? observation.imageIdentity : null;
  let environmentDigest = null;
  try {
    environmentDigest = composeEnvironmentGenome({
      observation,
      lockfileDigest,
      workspaceDigest,
      snapshotId: snapshotId ?? observation.snapshotId ?? null,
      securityProfile
    }).compatibilityDigest;
  } catch {
    environmentDigest = null;
  }
  const blender = tools.blender ?? null;
  const ffmpeg = tools.ffmpeg ?? null;
  const python3 = tools.python3 ?? null;
  const mujoco = tools.mujoco ?? null;
  const numpy = tools.numpy ?? null;
  const godot = tools.godot ?? null;
  const blenderPython = tools.blenderPython ?? null;
  const blenderNumpy = tools.blenderNumpy ?? null;
  const mujocoPython = tools.mujocoPython ?? null;
  const snapshot = {
    schema: RUNTIME_CAPABILITY_SNAPSHOT_SCHEMA,
    imageIdentity,
    environmentDigest,
    os: clip(observation.os, 80),
    arch: clip(observation.arch, 40),
    toolchainReused: observation.toolchainReused === true,
    restoredFromSnapshot: observation.restoredFromSnapshot === true,
    processesPreserved: observation.processesPreserved === true,
    resourceLimits: {
      cpuSlots: Number.isInteger(observation.cpuSlots) ? observation.cpuSlots : null,
      cpuQuota: clip(observation.cpuQuota, 40),
      availableMemoryBytes: Number.isSafeInteger(observation.availableMemoryBytes) ? observation.availableMemoryBytes : null,
      memoryLimitBytes: Number.isSafeInteger(observation.memoryLimitBytes) ? observation.memoryLimitBytes : null,
      memoryCurrentBytes: Number.isSafeInteger(observation.memoryCurrentBytes) ? observation.memoryCurrentBytes : null,
      diskFreeBytes: Number.isSafeInteger(observation.diskFreeBytes) ? observation.diskFreeBytes : null,
      diskTotalBytes: Number.isSafeInteger(observation.diskTotalBytes) ? observation.diskTotalBytes : null,
      runnerSlots: Number.isInteger(observation.runnerSlots) ? observation.runnerSlots : null
    },
    executables: tools,
    pythonEnvironments: [
      python3?.available === true ? { name: 'system', path: python3.path ?? 'python3', version: python3.version } : null,
      blenderPython?.available === true ? { name: 'blender', path: blenderPython.path ?? blender?.path ?? 'blender', version: blenderPython.version } : null,
      mujocoPython?.available === true ? { name: 'mujoco', path: mujocoPython.path ?? '/opt/mujoco/bin/python', version: mujocoPython.version } : null
    ].filter(Boolean),
    numeric: {
      numpy: numpy?.available === true,
      version: numpy?.version ?? null,
      blenderNumpy: blenderNumpy?.available === true,
      blenderNumpyVersion: blenderNumpy?.version ?? null
    },
    rendering: {
      blender: blender?.available === true,
      ffmpeg: ffmpeg?.available === true,
      blenderVersion: blender?.version ?? null
    },
    physics: {
      mujoco: mujoco?.available === true,
      version: mujoco?.version ?? null
    },
    engines: {
      blender: blender?.available === true,
      python3: python3?.available === true,
      mujoco: mujoco?.available === true,
      godot: godot?.available === true
    },
    supportedFormats: [
      blender?.available === true ? 'glb' : null,
      godot?.available === true ? 'godot-web' : null,
      ffmpeg?.available === true ? 'mp4' : null,
      'png',
      'jpeg'
    ].filter(Boolean),
    observationDigest: SHA256.test(observation.digest ?? '') ? observation.digest : null,
    workerRevision: typeof observation.workerRevision === 'string' ? observation.workerRevision.slice(0, 40) : null,
    containerInstanceId: typeof observation.containerInstanceId === 'string' ? observation.containerInstanceId.slice(0, 80) : null,
    workerContainerMismatch: observation.executionIdentity?.workerContainerMismatch === true,
    blenderAvailable: observation.blenderAvailable === true || blender?.available === true
  };
  return Object.freeze({
    ...snapshot,
    reuseEligible: Boolean(imageIdentity && snapshot.os && snapshot.arch && Object.keys(tools).length > 0)
  });
}

export function capabilitySnapshotStillValid(previous, current) {
  if (!previous || previous.schema !== RUNTIME_CAPABILITY_SNAPSHOT_SCHEMA) {
    return Object.freeze({ valid: false, reason: 'RUNTIME_CAPABILITY_SNAPSHOT_INVALID' });
  }
  if (!current || current.schema !== RUNTIME_CAPABILITY_SNAPSHOT_SCHEMA) {
    return Object.freeze({ valid: false, reason: 'RUNTIME_CAPABILITY_CURRENT_INVALID' });
  }
  if (!SHA256.test(previous.imageIdentity ?? '') || previous.imageIdentity !== current.imageIdentity) {
    return Object.freeze({ valid: false, reason: 'RUNTIME_CAPABILITY_IMAGE_CHANGED' });
  }
  if (previous.environmentDigest && current.environmentDigest && previous.environmentDigest !== current.environmentDigest) {
    return Object.freeze({ valid: false, reason: 'RUNTIME_CAPABILITY_ENVIRONMENT_CHANGED' });
  }
  return Object.freeze({ valid: true, reason: null, imageIdentity: current.imageIdentity });
}

export function engineProbeFromCapabilitySnapshot(snapshot, executable) {
  if (!snapshot || snapshot.schema !== RUNTIME_CAPABILITY_SNAPSHOT_SCHEMA || snapshot.reuseEligible !== true) {
    return null;
  }
  if (typeof executable !== 'string' || !executable) return null;
  if (executable === 'inventory') {
    const engines = ['blender', 'python3', 'mujoco'];
    const confirmed = engines.every(name => snapshot.executables?.[name]);
    if (!confirmed) return null;
    const lines = engines.map(name => toolLine(snapshot.executables[name]));
    lines.push(snapshot.executables.numpy ? toolLine(snapshot.executables.numpy) : 'numpy: unobserved');
    if (snapshot.executables.godot) lines.push(toolLine(snapshot.executables.godot));
    if (snapshot.executables.blenderPython) lines.push(toolLine(snapshot.executables.blenderPython));
    if (snapshot.executables.mujocoPython) lines.push(toolLine(snapshot.executables.mujocoPython));
    const available = engines.some(name => snapshot.executables[name].available === true);
    return {
      executable,
      exitCode: available ? 0 : 1,
      stdout: lines.join('\n'),
      stderr: '',
      runtimeProbe: available ? 'inventory_observed' : 'not_confirmed',
      conformance: 'not_run',
      executionAuthorized: false,
      reused: true,
      imageIdentity: snapshot.imageIdentity,
      capabilitySnapshotDigest: snapshot.observationDigest
    };
  }
  const alias = EXECUTABLE_ALIASES[executable] ?? null;
  if (!alias) return null;
  const tool = snapshot.executables?.[alias];
  if (!tool) return null;
  return {
    executable,
    exitCode: tool.available === true ? 0 : 1,
    stdout: tool.available === true ? String(tool.version ?? tool.name) : '',
    stderr: tool.available === true ? '' : tool.name + ': not_found',
    runtimeProbe: tool.available === true ? 'passed' : 'not_confirmed',
    conformance: 'not_run',
    executionAuthorized: false,
    reused: true,
    imageIdentity: snapshot.imageIdentity,
    capabilitySnapshotDigest: snapshot.observationDigest
  };
}

export function formatRuntimeCapabilitySnapshot(snapshot) {
  if (!snapshot || snapshot.schema !== RUNTIME_CAPABILITY_SNAPSHOT_SCHEMA) return null;
  const tools = Object.values(snapshot.executables ?? {})
    .filter(tool => tool?.available === true)
    .map(tool => tool.name + (tool.version ? '=' + tool.version : ''))
    .slice(0, 12);
  return [
    'RUNTIME CAPABILITY SNAPSHOT (observation only, not permission and not conformance proof):',
    snapshot.imageIdentity ? 'image ' + snapshot.imageIdentity.slice(0, 12) : 'image unknown',
    snapshot.os && snapshot.arch ? snapshot.os + ' ' + snapshot.arch : null,
    tools.length ? 'available ' + tools.join(', ') : 'no verified executables',
    snapshot.rendering?.blender ? 'blender ready' : 'blender unobserved or unavailable',
    snapshot.numeric?.numpy ? 'numpy ready' : 'numpy unobserved or unavailable',
    snapshot.physics?.mujoco ? 'mujoco ready' : 'mujoco unobserved or unavailable',
    snapshot.engines?.godot ? 'godot ready' : 'godot unobserved or unavailable',
    snapshot.pythonEnvironments?.find(env => env.name === 'blender')?.version
      ? 'blender python ' + snapshot.pythonEnvironments.find(env => env.name === 'blender').version
      : 'blender python unobserved',
    snapshot.toolchainReused ? 'toolchain reused' : 'toolchain freshly observed',
    'Reuse this snapshot until the container image, environment identity or a later install changes the computer. Do not repeat blender --version, ffmpeg --version, which, ls or equivalent diagnostics while this snapshot remains valid.'
  ].filter(Boolean).join(' ');
}
