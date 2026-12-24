/**
 * Declarative, permission-scoped wake recipes for the Linux execution computer.
 * Recipes restart only authorized required services after a filesystem restore.
 * They never claim that processes or memory survived the snapshot.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const WAKE_RECIPE_SCHEMA = 'nyaninja/wake-recipe/v1';
export const WAKE_PERMISSIONS = Object.freeze(['laboratory.wake.preview', 'laboratory.wake.observe']);
const SHA256 = /^[a-f0-9]{64}$/;
const SERVICE_ID = /^[a-z][a-z0-9_-]{0,31}$/;
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };

const PREVIEW_COMMAND = /^python3 -m http\.server ([1-9][0-9]{0,4}) --bind 0\.0\.0\.0$/;

function allowlistedCommand(service) {
  if (service.kind === 'observe') return { command: null, port: null };
  if (service.kind !== 'preview_http') fail('WAKE_RECIPE_SERVICE_KIND_INVALID');
  if (!Number.isInteger(service.port) || service.port < 1 || service.port > 65535 || service.port === 22) {
    fail('WAKE_RECIPE_PORT_INVALID');
  }
  const command = typeof service.command === 'string' ? service.command.trim() : '';
  const match = PREVIEW_COMMAND.exec(command);
  if (!match || Number(match[1]) !== service.port) fail('WAKE_RECIPE_COMMAND_NOT_ALLOWLISTED');
  return { command, port: service.port };
}

export function createWakeRecipe({
  permissionScope = ['laboratory.wake.observe'],
  services = [],
  sourceRevision,
  environmentGenomeDigest
} = {}) {
  if (!Array.isArray(permissionScope) || permissionScope.length < 1 ||
      permissionScope.some(item => !WAKE_PERMISSIONS.includes(item))) {
    fail('WAKE_RECIPE_PERMISSION_INVALID');
  }
  if (!Array.isArray(services) || services.length > 6) fail('WAKE_RECIPE_SERVICES_INVALID');
  if (typeof sourceRevision !== 'string' || !sourceRevision) fail('WAKE_RECIPE_SOURCE_REVISION_INVALID');
  if (!SHA256.test(environmentGenomeDigest ?? '')) fail('WAKE_RECIPE_GENOME_INVALID');
  const normalized = services.map(service => {
    if (!isRecord(service) || typeof service.id !== 'string' || !SERVICE_ID.test(service.id)) {
      fail('WAKE_RECIPE_SERVICE_INVALID');
    }
    const allowed = allowlistedCommand(service);
    const permission = service.kind === 'preview_http' ? 'laboratory.wake.preview' : 'laboratory.wake.observe';
    if (!permissionScope.includes(permission)) fail('WAKE_RECIPE_PERMISSION_DENIED');
    return Object.freeze({
      id: service.id,
      kind: service.kind,
      required: service.required === true,
      permission,
      port: allowed.port,
      command: allowed.command,
      commandDigest: allowed.command ? digest(allowed.command) : null,
      cwd: '/workspace'
    });
  });
  const ids = new Set(normalized.map(service => service.id));
  if (ids.size !== normalized.length) fail('WAKE_RECIPE_SERVICE_DUPLICATE');
  const body = {
    schema: WAKE_RECIPE_SCHEMA,
    permissionScope: [...new Set(permissionScope)].sort(),
    services: normalized,
    sourceRevision,
    environmentGenomeDigest,
    processesPreserved: false
  };
  return Object.freeze({ ...body, digest: digest(body) });
}

export function verifyWakeRecipe(recipe) {
  if (!isRecord(recipe) || recipe.schema !== WAKE_RECIPE_SCHEMA) return false;
  try {
    return createWakeRecipe(recipe).digest === recipe.digest && recipe.processesPreserved === false;
  } catch {
    return false;
  }
}

export function reconcileWake({
  recipe,
  observation,
  sourceRevision,
  environmentGenomeDigest,
  snapshotStatus = 'present',
  imageCompatible = true,
  interrupted = false
} = {}) {
  if (!verifyWakeRecipe(recipe)) fail('WAKE_RECIPE_INVALID');
  if (interrupted) {
    return Object.freeze({
      status: 'interrupted', reason: 'WAKE_INTERRUPTED', processesPreserved: false,
      restarts: [], lostJobs: [], checks: {}
    });
  }
  if (snapshotStatus === 'expired') {
    return Object.freeze({
      status: 'blocked', reason: 'SNAPSHOT_EXPIRED', processesPreserved: false,
      restarts: [], lostJobs: [], checks: { snapshot: 'expired' }
    });
  }
  if (imageCompatible !== true || snapshotStatus === 'incompatible_image') {
    return Object.freeze({
      status: 'blocked', reason: 'INCOMPATIBLE_IMAGE', processesPreserved: false,
      restarts: [], lostJobs: [], checks: { image: 'incompatible' }
    });
  }
  if (snapshotStatus === 'restore_failed') {
    return Object.freeze({
      status: 'blocked', reason: 'SNAPSHOT_RESTORE_FAILED', processesPreserved: false,
      restarts: [], lostJobs: [], checks: { snapshot: 'restore_failed' }
    });
  }
  if (recipe.sourceRevision !== sourceRevision) {
    return Object.freeze({
      status: 'blocked', reason: 'SOURCE_REVISION_MISMATCH', processesPreserved: false,
      restarts: [], lostJobs: [], checks: { sourceRevision: 'mismatch' }
    });
  }
  if (recipe.environmentGenomeDigest !== environmentGenomeDigest) {
    return Object.freeze({
      status: 'blocked', reason: 'ENVIRONMENT_IDENTITY_MISMATCH', processesPreserved: false,
      restarts: [], lostJobs: [], checks: { environment: 'mismatch' }
    });
  }
  const jobs = Array.isArray(observation?.jobs) ? observation.jobs : [];
  const lostJobs = jobs.filter(job => job?.state === 'lost').map(job => job.jobId).filter(Boolean);
  const runningPorts = new Set(jobs.filter(job => job?.state === 'running' && Number.isInteger(job.port)).map(job => job.port));
  const restarts = [];
  for (const service of recipe.services) {
    if (service.kind !== 'preview_http' || service.required !== true) continue;
    if (!recipe.permissionScope.includes(service.permission)) {
      return Object.freeze({
        status: 'blocked', reason: 'WAKE_PERMISSION_DENIED', processesPreserved: false,
        restarts: [], lostJobs, checks: { permission: service.permission }
      });
    }
    if (!runningPorts.has(service.port)) restarts.push(service);
  }
  return Object.freeze({
    status: restarts.length ? 'restart_required' : 'reconciled',
    reason: null,
    processesPreserved: false,
    lostJobs,
    restarts,
    checks: {
      environment: 'matched',
      sourceRevision: 'matched',
      snapshot: snapshotStatus,
      processOwnership: 'reobserve_required',
      ports: restarts.length ? 'missing' : 'present'
    }
  });
}

export function wakeStartupFailed(reason = 'WAKE_STARTUP_FAILED') {
  return Object.freeze({
    status: 'failed',
    reason,
    processesPreserved: false,
    restarts: [],
    lostJobs: []
  });
}
