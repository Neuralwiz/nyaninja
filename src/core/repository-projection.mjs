/**
 * Disposable repository projection derived from verified observations.
 * GitHub and Git remain authoritative. This is not a second repository database.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { GITHUB_EVENT_OBSERVATION_SCHEMA } from './github-event-observation.mjs';

export const REPOSITORY_PROJECTION_SCHEMA = 'nyaninja/repository-projection/v1';
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

function emptyProjection(repository) {
  return {
    schema: REPOSITORY_PROJECTION_SCHEMA,
    repository,
    mainRevision: null,
    defaultBranch: 'main',
    branches: {},
    pullRequests: {},
    checks: {},
    deploymentRevision: null,
    lastDeliveryId: null,
    lastReceivedAt: 0,
    observationIds: []
  };
}

function branchName(observation) {
  if (typeof observation.branch === 'string' && observation.branch) return observation.branch;
  if (typeof observation.ref === 'string') return observation.ref.replace(/^refs\/heads\//, '');
  return null;
}

export function applyObservationToProjection(projection, observation) {
  if (!isRecord(observation) || observation.schema !== GITHUB_EVENT_OBSERVATION_SCHEMA) {
    throw new Error('REPOSITORY_PROJECTION_OBSERVATION_INVALID');
  }
  const next = projection && projection.schema === REPOSITORY_PROJECTION_SCHEMA
    ? structuredClone(projection)
    : emptyProjection(observation.repository);
  if (observation.repository && next.repository && observation.repository !== next.repository) {
    throw new Error('REPOSITORY_PROJECTION_IDENTITY_MISMATCH');
  }
  next.repository = observation.repository ?? next.repository;
  if (observation.defaultBranch) next.defaultBranch = observation.defaultBranch;
  next.lastDeliveryId = observation.deliveryId;
  next.lastReceivedAt = Math.max(next.lastReceivedAt ?? 0, observation.receivedAt ?? 0);
  if (!next.observationIds.includes(observation.observationId)) {
    next.observationIds = [...next.observationIds, observation.observationId].slice(-200);
  }

  const name = branchName(observation);
  if (observation.event === 'push' && name && observation.afterSha) {
    const prior = next.branches[name];
    if (!prior || (observation.receivedAt ?? 0) >= (prior.receivedAt ?? 0)) {
      next.branches[name] = {
        sha: observation.afterSha,
        beforeSha: observation.beforeSha,
        deleted: observation.afterSha === '0'.repeat(40),
        receivedAt: observation.receivedAt,
        selfGenerated: observation.selfGenerated === true,
        causalId: observation.causalId
      };
    }
    if (name === next.defaultBranch && observation.afterSha !== '0'.repeat(40) &&
        next.branches[name]?.sha === observation.afterSha) {
      next.mainRevision = observation.afterSha;
    }
  }
  if (observation.event === 'create' && name) {
    next.branches[name] = {
      sha: observation.afterSha ?? next.branches[name]?.sha ?? null,
      beforeSha: null,
      deleted: false,
      receivedAt: observation.receivedAt,
      selfGenerated: observation.selfGenerated === true,
      causalId: observation.causalId
    };
  }
  if (observation.event === 'delete' && name && next.branches[name]) {
    next.branches[name] = { ...next.branches[name], deleted: true, receivedAt: observation.receivedAt };
  }
  if (observation.event === 'pull_request' && observation.pullNumber) {
    const closed = observation.action === 'closed';
    const prior = next.pullRequests[String(observation.pullNumber)];
    if (!prior || (observation.receivedAt ?? 0) >= (prior.receivedAt ?? 0)) {
      next.pullRequests[String(observation.pullNumber)] = {
        number: observation.pullNumber,
        headSha: observation.afterSha,
        baseSha: observation.baseSha,
        headRef: observation.headRef,
        baseRef: observation.baseRef,
        state: closed ? 'closed' : 'open',
        receivedAt: observation.receivedAt
      };
    }
  }
  if ((observation.event === 'check_run' || observation.event === 'check_suite' ||
      observation.event === 'workflow_run') && observation.afterSha) {
    const key = observation.afterSha;
    const prior = next.checks[key];
    const incomingAt = observation.receivedAt ?? 0;
    if (!prior || incomingAt >= (prior.receivedAt ?? 0)) {
      next.checks[key] = {
        sha: observation.afterSha,
        status: observation.status,
        conclusion: observation.conclusion,
        checkRunId: observation.checkRunId,
        workflowRunId: observation.workflowRunId,
        receivedAt: incomingAt
      };
    }
  }
  next.projectionDigest = digest({
    repository: next.repository,
    mainRevision: next.mainRevision,
    branches: next.branches,
    pullRequests: next.pullRequests,
    checks: next.checks,
    deploymentRevision: next.deploymentRevision
  });
  return next;
}

export function rebuildRepositoryProjection({ repository, observations = [], deploymentRevision = null } = {}) {
  let projection = emptyProjection(repository);
  const ordered = [...observations].sort((left, right) =>
    (left.receivedAt - right.receivedAt) || String(left.deliveryId).localeCompare(String(right.deliveryId)));
  for (const observation of ordered) projection = applyObservationToProjection(projection, observation);
  if (typeof deploymentRevision === 'string') projection.deploymentRevision = deploymentRevision;
  return projection;
}

export function invalidateProjectionAssumptions(projection, { mainRevision = null, pullNumber = null, headSha = null } = {}) {
  if (!projection || projection.schema !== REPOSITORY_PROJECTION_SCHEMA) {
    throw new Error('REPOSITORY_PROJECTION_INVALID');
  }
  const stale = [];
  if (mainRevision && projection.mainRevision && projection.mainRevision !== mainRevision) {
    stale.push('main_revision_changed');
  }
  if (pullNumber && headSha) {
    const pull = projection.pullRequests[String(pullNumber)];
    if (pull?.headSha && pull.headSha !== headSha) stale.push('pull_request_head_changed');
  }
  return Object.freeze({
    stale: stale.length > 0,
    reasons: Object.freeze(stale),
    projectionDigest: projection.projectionDigest ?? null
  });
}
