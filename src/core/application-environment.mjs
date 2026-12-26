/**
 * Application environment identity for the existing Laboratory world model.
 * Filesystem persistence only. Processes and public control ports are not preserved.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const SHA256 = /^[a-f0-9]{64}$/;
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

export function createApplicationEnvironment({
  projectId,
  applicationId,
  toolchainVersion = null,
  sourceRevision = null,
  blendSha256 = null,
  sceneDigest = null,
  environmentDigest = null,
  artifacts = []
} = {}) {
  if (typeof projectId !== 'string' || !projectId) throw new Error('APPLICATION_ENVIRONMENT_PROJECT_INVALID');
  if (typeof applicationId !== 'string' || !applicationId) throw new Error('APPLICATION_ENVIRONMENT_APP_INVALID');
  const body = {
    schema: 'nyaninja/application-environment/v1',
    projectId,
    applicationId,
    toolchainVersion: typeof toolchainVersion === 'string' ? toolchainVersion.slice(0, 80) : null,
    sourceRevision: typeof sourceRevision === 'string' ? sourceRevision.slice(0, 80) : null,
    blendSha256: SHA256.test(blendSha256 ?? '') ? blendSha256 : null,
    sceneDigest: SHA256.test(sceneDigest ?? '') ? sceneDigest : null,
    environmentDigest: SHA256.test(environmentDigest ?? '') ? environmentDigest : null,
    artifacts: (Array.isArray(artifacts) ? artifacts : []).slice(0, 16),
    processesPreserved: false,
    publicControlPorts: false,
    wake: 'reopen_native_project',
    reuseUnchangedDependencies: true
  };
  return Object.freeze({ ...body, digest: digest(body) });
}

export function applicationWakeRecipe(environment) {
  if (!environment || environment.schema !== 'nyaninja/application-environment/v1') {
    throw new Error('APPLICATION_ENVIRONMENT_INVALID');
  }
  return Object.freeze({
    schema: 'nyaninja/application-wake/v1',
    applicationId: environment.applicationId,
    blendSha256: environment.blendSha256,
    action: environment.blendSha256 ? 'open_blend' : 'reset_scene',
    publicControlPorts: false,
    processesPreserved: false
  });
}

export function shouldReuseApplicationEnvironment(previous, next) {
  if (!previous || !next) return false;
  return previous.environmentDigest && previous.environmentDigest === next.environmentDigest &&
    previous.toolchainVersion === next.toolchainVersion &&
    previous.blendSha256 === next.blendSha256;
}
