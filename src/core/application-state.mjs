/**
 * Application-state intelligence over existing Cognitive Delta and Observation Batch.
 * A process restart is not a project-content change. Unaffected observations stay reusable.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const APPLICATION_STATE_SCHEMA = 'nyaninja/application-state/v1';
const SHA256 = /^[a-f0-9]{64}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

export function projectApplicationState({
  applicationId,
  environmentDigest = null,
  processGeneration = 0,
  sceneDigest = null,
  blendSha256 = null,
  objects = [],
  artifacts = [],
  workspaceRevision = null
} = {}) {
  if (typeof applicationId !== 'string' || !applicationId) throw new Error('APPLICATION_STATE_ID_INVALID');
  const objectRows = (Array.isArray(objects) ? objects : []).slice(0, 256).map(item => Object.freeze({
    name: String(item?.name ?? '').slice(0, 63),
    type: String(item?.type ?? 'UNKNOWN').slice(0, 32),
    parent: item?.parent ? String(item.parent).slice(0, 63) : null
  }));
  const artifactRows = (Array.isArray(artifacts) ? artifacts : []).slice(0, 16).map(item => Object.freeze({
    kind: String(item?.kind ?? 'artifact').slice(0, 32),
    sha256: SHA256.test(item?.sha256 ?? '') ? item.sha256 : null,
    path: typeof item?.path === 'string' ? item.path.slice(0, 240) : null
  }));
  const content = {
    applicationId,
    sceneDigest: SHA256.test(sceneDigest ?? '') ? sceneDigest : null,
    blendSha256: SHA256.test(blendSha256 ?? '') ? blendSha256 : null,
    objects: objectRows,
    artifacts: artifactRows
  };
  const body = {
    schema: APPLICATION_STATE_SCHEMA,
    ...content,
    environmentDigest: SHA256.test(environmentDigest ?? '') ? environmentDigest : null,
    processGeneration: Number.isSafeInteger(processGeneration) ? processGeneration : 0,
    workspaceRevision: Number.isSafeInteger(workspaceRevision) ? workspaceRevision : null,
    contentDigest: digest(content)
  };
  return Object.freeze({ ...body, digest: digest(body) });
}

export function applicationObservationIdentity(state) {
  if (!isRecord(state) || state.schema !== APPLICATION_STATE_SCHEMA) throw new Error('APPLICATION_STATE_INVALID');
  return [
    state.applicationId,
    state.contentDigest,
    state.environmentDigest ?? 'unpinned',
    Number.isSafeInteger(state.workspaceRevision) ? state.workspaceRevision : 'unpinned'
  ].join('@');
}

export function applyApplicationCognitiveDelta({ previous = null, next = null, observations = [] } = {}) {
  if (!isRecord(next) || next.schema !== APPLICATION_STATE_SCHEMA) {
    return Object.freeze({ status: 'not_run', reason: 'APPLICATION_STATE_MISSING', preserved: [], invalidated: [] });
  }
  const restartOnly = isRecord(previous) && previous.schema === APPLICATION_STATE_SCHEMA &&
    previous.contentDigest === next.contentDigest &&
    previous.processGeneration !== next.processGeneration;
  const contentChanged = !isRecord(previous) || previous.contentDigest !== next.contentDigest;
  const preserved = [];
  const invalidated = [];
  for (const observation of Array.isArray(observations) ? observations : []) {
    const id = typeof observation?.id === 'string' ? observation.id : null;
    if (!id) continue;
    const bound = observation.contentDigest === (previous?.contentDigest ?? next.contentDigest);
    const revisionBound = !Number.isSafeInteger(observation.workspaceRevision) ||
      !Number.isSafeInteger(next.workspaceRevision) ||
      observation.workspaceRevision === next.workspaceRevision;
    if (!contentChanged && bound && revisionBound) preserved.push(id);
    else if (restartOnly && bound && revisionBound) preserved.push(id);
    else invalidated.push(id);
  }
  return Object.freeze({
    status: 'computed',
    restartOnly,
    contentChanged,
    preserved: Object.freeze(preserved.sort()),
    invalidated: Object.freeze(invalidated.sort()),
    reason: restartOnly ? 'PROCESS_RESTART_CONTENT_UNCHANGED' : contentChanged ? 'APPLICATION_CONTENT_CHANGED' : null
  });
}

export function composeApplicationObservationsFromReceipts({ receipts = [] } = {}) {
  const observations = [];
  for (const entry of Array.isArray(receipts) ? receipts : []) {
    if (entry?.kind !== 'tool' || !['application_observe', 'application_invoke', 'application_visual_observe'].includes(entry.name)) continue;
    const output = isRecord(entry.output) ? entry.output : {};
    const state = isRecord(output.applicationState) ? output.applicationState : null;
    if (!state || state.schema !== APPLICATION_STATE_SCHEMA) {
      observations.push(Object.freeze({
        id: entry.id ?? entry.name,
        status: 'incomplete',
        reason: 'APPLICATION_STATE_UNBOUND'
      }));
      continue;
    }
    observations.push(Object.freeze({
      id: entry.id ?? applicationObservationIdentity(state),
      applicationId: state.applicationId,
      contentDigest: state.contentDigest,
      sceneDigest: state.sceneDigest,
      processGeneration: state.processGeneration,
      workspaceRevision: Number.isSafeInteger(state.workspaceRevision) ? state.workspaceRevision : null,
      status: entry.status === 'ok' ? 'observed' : 'incomplete',
      invalidation: 'A later content digest invalidates this observation. A process restart with the same content does not.'
    }));
  }
  return Object.freeze({
    schema: 'nyaninja/application-observation-set/v1',
    observations: Object.freeze(observations.slice(0, 48))
  });
}

export function reconcileUnknownApplicationOutcome({ started = false, terminalResult = null, observation = null } = {}) {
  if (started !== true) return Object.freeze({ status: 'not_run', replay: false, reason: 'OPERATION_NOT_STARTED' });
  if (terminalResult?.status === 'ok' && observation?.sceneDigest) {
    return Object.freeze({ status: 'observed', replay: false, reason: null });
  }
  return Object.freeze({
    status: 'unknown',
    replay: false,
    reason: 'APPLICATION_OUTCOME_UNKNOWN',
    next: 'Re-observe application state before any retry. Do not repeat a side-effecting operation blindly.'
  });
}
