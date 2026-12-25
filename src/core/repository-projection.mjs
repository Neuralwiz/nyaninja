/**
 * Disposable repository projection derived from verified observations.
 * GitHub and Git remain authoritative. This is not a second repository database.
 * Webhook arrival time is telemetry only and never decides causal precedence.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
import { GITHUB_EVENT_OBSERVATION_SCHEMA } from './github-event-observation.mjs';

export const REPOSITORY_PROJECTION_SCHEMA = 'nyaninja/repository-projection/v1';
const ZERO_SHA = '0'.repeat(40);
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
    observationIds: [],
    ambiguities: [],
    needsReconciliation: false
  };
}

function branchName(observation) {
  if (typeof observation.branch === 'string' && observation.branch) return observation.branch;
  if (typeof observation.ref === 'string') return observation.ref.replace(/^refs\/heads\//, '');
  return null;
}

function rememberShas(prior, ...shas) {
  const seen = Array.isArray(prior?.seenShas) ? [...prior.seenShas] : [];
  for (const sha of shas) {
    if (typeof sha === 'string' && sha && sha !== ZERO_SHA && !seen.includes(sha)) seen.push(sha);
  }
  return seen.slice(-50);
}

function noteAmbiguity(projection, reason, entity) {
  const entry = { reason, entity };
  if (!projection.ambiguities.some(item => item.reason === reason && item.entity === entity)) {
    projection.ambiguities = [...projection.ambiguities, entry].slice(-50);
  }
  projection.needsReconciliation = true;
}

function sourceLater(prior, observation) {
  return Number.isSafeInteger(observation.sourceUpdatedAt) &&
    Number.isSafeInteger(prior?.sourceUpdatedAt) &&
    observation.sourceUpdatedAt > prior.sourceUpdatedAt;
}

function sourceEarlier(prior, observation) {
  return Number.isSafeInteger(observation.sourceUpdatedAt) &&
    Number.isSafeInteger(prior?.sourceUpdatedAt) &&
    observation.sourceUpdatedAt < prior.sourceUpdatedAt;
}

function branchRecord(observation, prior, sha, deleted) {
  return {
    sha,
    beforeSha: observation.beforeSha ?? prior?.beforeSha ?? null,
    deleted: deleted === true,
    forced: observation.forced === true,
    receivedAt: observation.receivedAt,
    sourceUpdatedAt: observation.sourceUpdatedAt ?? prior?.sourceUpdatedAt ?? null,
    selfGenerated: observation.selfGenerated === true,
    causalId: observation.causalId,
    deliveryId: observation.deliveryId,
    seenShas: rememberShas(prior, prior?.sha, observation.beforeSha, sha)
  };
}

function applyPush(projection, observation, name) {
  const prior = projection.branches[name];
  const deleted = observation.afterSha === ZERO_SHA || observation.deleted === true;
  if (!observation.afterSha && !deleted) return;

  if (!prior?.sha) {
    projection.branches[name] = branchRecord(observation, prior, deleted ? prior?.sha ?? null : observation.afterSha, deleted);
    return;
  }
  if (observation.deliveryId && observation.deliveryId === prior.deliveryId) return;
  if (!deleted && observation.afterSha === prior.sha) {
    projection.branches[name] = {
      ...prior,
      receivedAt: observation.receivedAt,
      seenShas: rememberShas(prior, observation.beforeSha, observation.afterSha)
    };
    return;
  }
  if (observation.beforeSha && observation.beforeSha === prior.sha) {
    projection.branches[name] = branchRecord(
      observation, prior, deleted ? prior.sha : observation.afterSha, deleted
    );
    return;
  }
  const seen = new Set(rememberShas(prior, prior.sha, prior.beforeSha));
  const provenStale = Boolean(
    (observation.afterSha && observation.afterSha !== prior.sha && seen.has(observation.afterSha) &&
      observation.forced !== true) ||
    (observation.beforeSha && observation.beforeSha !== prior.sha && seen.has(observation.beforeSha))
  );
  if (provenStale) {
    projection.branches[name] = {
      ...prior,
      seenShas: rememberShas(prior, observation.beforeSha, observation.afterSha)
    };
    return;
  }
  noteAmbiguity(projection, 'BRANCH_ORDER_AMBIGUOUS', name);
}

function applyPullRequest(projection, observation) {
  const key = String(observation.pullNumber);
  const prior = projection.pullRequests[key];
  const closed = observation.action === 'closed' || observation.pullMerged === true ||
    observation.pullState === 'closed';
  const reopened = observation.action === 'reopened';
  const nextState = closed && !reopened ? 'closed' : 'open';
  const record = {
    number: observation.pullNumber,
    headSha: observation.afterSha,
    baseSha: observation.baseSha,
    headRef: observation.headRef,
    baseRef: observation.baseRef,
    state: nextState,
    merged: observation.pullMerged === true || prior?.merged === true && nextState === 'closed',
    lastAction: observation.action,
    receivedAt: observation.receivedAt,
    sourceUpdatedAt: observation.sourceUpdatedAt ?? prior?.sourceUpdatedAt ?? null,
    deliveryId: observation.deliveryId
  };

  if (!prior) {
    projection.pullRequests[key] = record;
    return;
  }
  if (observation.deliveryId && observation.deliveryId === prior.deliveryId) return;
  if (sourceEarlier(prior, observation)) return;
  if ((prior.state === 'closed' || prior.merged === true) && !reopened && nextState === 'open') {
    return;
  }
  if (prior.state === 'open' && prior.lastAction === 'reopened' && nextState === 'closed' &&
      !sourceLater(prior, observation)) {
    noteAmbiguity(projection, 'PULL_REQUEST_ORDER_AMBIGUOUS', key);
    return;
  }
  if (prior.state === 'closed' && reopened && sourceEarlier(prior, observation)) return;
  projection.pullRequests[key] = {
    ...record,
    merged: nextState === 'closed' ? (observation.pullMerged === true || prior.merged === true) : false
  };
}

function checkIdentity(observation) {
  return observation.checkRunId ?? observation.workflowRunId ?? observation.checkSuiteId ?? 0;
}

function checkKind(observation) {
  return observation.event;
}

function checkRank(check) {
  if (!check) return 0;
  if (check.conclusion || check.status === 'completed') return 2;
  if (check.status === 'in_progress' || check.status === 'queued' || check.status === 'pending') return 1;
  return 0;
}

function sourceEarlierCheck(prior, incoming) {
  return Number.isSafeInteger(incoming?.sourceUpdatedAt) &&
    Number.isSafeInteger(prior?.sourceUpdatedAt) &&
    incoming.sourceUpdatedAt < prior.sourceUpdatedAt;
}

function sourceLaterCheck(prior, incoming) {
  return Number.isSafeInteger(incoming?.sourceUpdatedAt) &&
    Number.isSafeInteger(prior?.sourceUpdatedAt) &&
    incoming.sourceUpdatedAt > prior.sourceUpdatedAt;
}

function sameCheckEntity(prior, incoming) {
  return prior?.kind === incoming.kind && prior?.identity && incoming.identity &&
    prior.identity === incoming.identity;
}

function supersededCheckAttempt(prior, incoming) {
  if (prior?.kind !== incoming.kind) return false;
  if (incoming.identity && prior.identity && incoming.identity < prior.identity) return true;
  return sameCheckEntity(prior, incoming) &&
    Number.isSafeInteger(incoming.runAttempt) && Number.isSafeInteger(prior.runAttempt) &&
    incoming.runAttempt < prior.runAttempt;
}

function newerCheckAttempt(prior, incoming) {
  if (prior?.kind !== incoming.kind) return false;
  if (incoming.identity && prior.identity && incoming.identity > prior.identity) return true;
  return sameCheckEntity(prior, incoming) &&
    Number.isSafeInteger(incoming.runAttempt) && Number.isSafeInteger(prior.runAttempt) &&
    incoming.runAttempt > prior.runAttempt;
}

function conflictingCompletedConclusions(prior, incoming) {
  return checkRank(prior) === 2 && checkRank(incoming) === 2 &&
    prior.conclusion && incoming.conclusion && prior.conclusion !== incoming.conclusion;
}

function applyCheck(projection, observation) {
  const key = observation.afterSha;
  const prior = projection.checks[key];
  const incoming = {
    sha: observation.afterSha,
    status: observation.status,
    conclusion: observation.conclusion,
    checkRunId: observation.checkRunId,
    checkSuiteId: observation.checkSuiteId,
    workflowRunId: observation.workflowRunId,
    runAttempt: observation.runAttempt ?? null,
    kind: checkKind(observation),
    identity: checkIdentity(observation),
    receivedAt: observation.receivedAt,
    sourceUpdatedAt: observation.sourceUpdatedAt ?? null,
    deliveryId: observation.deliveryId
  };
  if (!prior) {
    projection.checks[key] = incoming;
    return;
  }
  if (observation.deliveryId && observation.deliveryId === prior.deliveryId) return;
  if (supersededCheckAttempt(prior, incoming) || sourceEarlierCheck(prior, incoming)) return;
  if (checkRank(prior) > checkRank(incoming) && !sourceLaterCheck(prior, incoming)) return;
  if (newerCheckAttempt(prior, incoming) && !sourceEarlierCheck(prior, incoming)) {
    projection.checks[key] = incoming;
    return;
  }
  if (conflictingCompletedConclusions(prior, incoming) && !sourceLaterCheck(prior, incoming)) {
    noteAmbiguity(projection, 'CHECK_ORDER_AMBIGUOUS', key);
    return;
  }
  if (checkRank(incoming) > checkRank(prior) || sourceLaterCheck(prior, incoming) ||
      (prior.conclusion ?? null) === (incoming.conclusion ?? null)) {
    projection.checks[key] = incoming;
    return;
  }
  if (!sourceLaterCheck(prior, incoming) &&
      ((prior.status ?? null) !== (incoming.status ?? null) ||
       (prior.conclusion ?? null) !== (incoming.conclusion ?? null))) {
    noteAmbiguity(projection, 'CHECK_ORDER_AMBIGUOUS', key);
    return;
  }
  projection.checks[key] = incoming;
}

function applyGitHubState(projection, githubState) {
  if (!githubState || githubState.available !== true) return projection;
  const branches = isRecord(githubState.branches) ? githubState.branches : {};
  for (const [name, branch] of Object.entries(branches)) {
    if (typeof branch?.sha !== 'string' || !branch.sha) continue;
    const prior = projection.branches[name] ?? {};
    projection.branches[name] = {
      ...prior,
      sha: branch.sha,
      deleted: branch.deleted === true,
      seenShas: rememberShas(prior, prior.sha, branch.sha)
    };
    projection.ambiguities = projection.ambiguities.filter(item =>
      !(item.reason === 'BRANCH_ORDER_AMBIGUOUS' && item.entity === name));
  }
  const pulls = isRecord(githubState.pullRequests) ? githubState.pullRequests : {};
  for (const [number, pull] of Object.entries(pulls)) {
    if (!pull || typeof pull !== 'object') continue;
    const prior = projection.pullRequests[number] ?? { number: Number(number) };
    projection.pullRequests[number] = {
      ...prior,
      headSha: pull.headSha ?? prior.headSha ?? null,
      baseSha: pull.baseSha ?? prior.baseSha ?? null,
      state: pull.state === 'closed' || pull.merged === true ? 'closed' : (pull.state ?? prior.state ?? 'open'),
      merged: pull.merged === true
    };
    projection.ambiguities = projection.ambiguities.filter(item =>
      !(item.reason === 'PULL_REQUEST_ORDER_AMBIGUOUS' && item.entity === number));
  }
  const checks = isRecord(githubState.checks) ? githubState.checks : {};
  for (const [sha, check] of Object.entries(checks)) {
    if (!check || typeof check !== 'object') continue;
    const prior = projection.checks[sha] ?? { sha };
    projection.checks[sha] = {
      ...prior,
      sha,
      status: check.status ?? prior.status ?? null,
      conclusion: check.conclusion ?? prior.conclusion ?? null
    };
    projection.ambiguities = projection.ambiguities.filter(item =>
      !(item.reason === 'CHECK_ORDER_AMBIGUOUS' && item.entity === sha));
  }
  projection.needsReconciliation = projection.ambiguities.length > 0;
  if (projection.branches[projection.defaultBranch]?.sha &&
      projection.branches[projection.defaultBranch].deleted !== true) {
    projection.mainRevision = projection.branches[projection.defaultBranch].sha;
  }
  return projection;
}

export function applyObservationToProjection(projection, observation) {
  if (!isRecord(observation) || observation.schema !== GITHUB_EVENT_OBSERVATION_SCHEMA) {
    throw new Error('REPOSITORY_PROJECTION_OBSERVATION_INVALID');
  }
  const next = projection && projection.schema === REPOSITORY_PROJECTION_SCHEMA
    ? structuredClone(projection)
    : emptyProjection(observation.repository);
  if (!Array.isArray(next.ambiguities)) next.ambiguities = [];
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
  if (observation.event === 'push' && name && (observation.afterSha || observation.deleted === true)) {
    applyPush(next, observation, name);
    if (name === next.defaultBranch && next.branches[name]?.deleted !== true && next.branches[name]?.sha) {
      next.mainRevision = next.branches[name].sha;
    }
  }
  if (observation.event === 'create' && name) {
    const prior = next.branches[name];
    if (!prior?.sha || observation.afterSha === prior.sha || !prior.sha) {
      next.branches[name] = branchRecord(observation, prior, observation.afterSha ?? prior?.sha ?? null, false);
    } else if (observation.afterSha && observation.afterSha !== prior.sha) {
      noteAmbiguity(next, 'BRANCH_ORDER_AMBIGUOUS', name);
    }
  }
  if (observation.event === 'delete' && name && next.branches[name]) {
    const prior = next.branches[name];
    if (!observation.afterSha || observation.afterSha === ZERO_SHA || observation.afterSha === prior.sha ||
        observation.beforeSha === prior.sha) {
      next.branches[name] = { ...prior, deleted: true, receivedAt: observation.receivedAt };
      if (name === next.defaultBranch) next.mainRevision = prior.sha;
    } else {
      noteAmbiguity(next, 'BRANCH_ORDER_AMBIGUOUS', name);
    }
  }
  if (observation.event === 'pull_request' && observation.pullNumber) {
    applyPullRequest(next, observation);
  }
  if ((observation.event === 'check_run' || observation.event === 'check_suite' ||
      observation.event === 'workflow_run') && observation.afterSha) {
    applyCheck(next, observation);
  }
  next.projectionDigest = digest({
    repository: next.repository,
    mainRevision: next.mainRevision,
    branches: next.branches,
    pullRequests: next.pullRequests,
    checks: next.checks,
    deploymentRevision: next.deploymentRevision,
    ambiguities: next.ambiguities
  });
  return next;
}

export function rebuildRepositoryProjection({
  repository, observations = [], deploymentRevision = null, githubState = null
} = {}) {
  let projection = emptyProjection(repository);
  const rows = Array.isArray(observations) ? observations : [];
  for (let pass = 0; pass < 2; pass += 1) {
    for (const observation of rows) projection = applyObservationToProjection(projection, observation);
  }
  if (githubState) projection = applyGitHubState(projection, githubState);
  if (typeof deploymentRevision === 'string') projection.deploymentRevision = deploymentRevision;
  projection.projectionDigest = digest({
    repository: projection.repository,
    mainRevision: projection.mainRevision,
    branches: projection.branches,
    pullRequests: projection.pullRequests,
    checks: projection.checks,
    deploymentRevision: projection.deploymentRevision,
    ambiguities: projection.ambiguities
  });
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
