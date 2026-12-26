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
const TELEMETRY_KEYS = new Set([
  'receivedAt', 'deliveryId', 'lastReceivedAt', 'lastDeliveryId', 'seenDeleteDeliveryIds'
]);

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

function rememberDeleteDeliveries(prior, deliveryId) {
  const seen = Array.isArray(prior?.seenDeleteDeliveryIds) ? [...prior.seenDeleteDeliveryIds] : [];
  if (typeof deliveryId === 'string' && deliveryId && !seen.includes(deliveryId)) seen.push(deliveryId);
  return seen.slice(-50);
}

function alreadyAppliedDelete(prior, observation) {
  return Boolean(
    observation?.deliveryId &&
    Array.isArray(prior?.seenDeleteDeliveryIds) &&
    prior.seenDeleteDeliveryIds.includes(observation.deliveryId)
  );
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

function semanticValue(value) {
  if (Array.isArray(value)) return value.map(semanticValue);
  if (!isRecord(value)) return value;
  const next = {};
  for (const [key, item] of Object.entries(value)) {
    if (TELEMETRY_KEYS.has(key)) continue;
    next[key] = semanticValue(item);
  }
  return next;
}

export function projectionSemanticDigest(projection) {
  return digest({
    repository: projection.repository,
    mainRevision: projection.mainRevision,
    branches: semanticValue(projection.branches),
    pullRequests: semanticValue(projection.pullRequests),
    checks: semanticValue(projection.checks),
    deploymentRevision: projection.deploymentRevision,
    ambiguities: projection.ambiguities
  });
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
    seenShas: rememberShas(prior, prior?.sha, observation.beforeSha, sha),
    seenDeleteDeliveryIds: rememberDeleteDeliveries(prior),
    deletionSourceUpdatedAt: prior?.deletionSourceUpdatedAt ?? null
  };
}

function provenBranchRecreation(observation) {
  return observation.created === true || observation.beforeSha === ZERO_SHA;
}

function recreationOccurredAfterDeletion(prior, observation) {
  if (!provenBranchRecreation(observation) || !observation.afterSha || observation.afterSha === ZERO_SHA) {
    return false;
  }
  if (Number.isSafeInteger(observation.sourceUpdatedAt) &&
      Number.isSafeInteger(prior?.deletionSourceUpdatedAt)) {
    if (observation.sourceUpdatedAt > prior.deletionSourceUpdatedAt) return true;
    if (observation.sourceUpdatedAt < prior.deletionSourceUpdatedAt) return false;
  }
  // A creation-shaped push is a new generation only when its commit was never
  // observed on this branch. A late redelivery of the original create-push
  // reuses a SHA already in seenShas and must not revive the deleted branch.
  return !rememberShas(prior, prior?.sha).includes(observation.afterSha);
}

function keepDeletedBranch(projection, name, prior, observation) {
  projection.branches[name] = {
    ...prior,
    deleted: true,
    seenShas: rememberShas(prior, prior?.sha, observation.beforeSha, observation.afterSha),
    seenDeleteDeliveryIds: rememberDeleteDeliveries(prior, observation.deliveryId),
    deletionSourceUpdatedAt: observation.sourceUpdatedAt ?? prior?.deletionSourceUpdatedAt ?? null
  };
}

function applyPush(projection, observation, name) {
  const prior = projection.branches[name];
  const deleted = observation.afterSha === ZERO_SHA || observation.deleted === true;
  if (!observation.afterSha && !deleted) return;
  if (observation.deliveryId && prior?.deliveryId === observation.deliveryId) return;

  // A deleted branch stays deleted unless this push is a proven recreation
  // that occurred after the deletion. A late redelivery of the original
  // create-push (`before = 0000…0`, `created: true`) is not a new generation.
  if (prior?.deleted === true) {
    if (!deleted && recreationOccurredAfterDeletion(prior, observation)) {
      projection.branches[name] = {
        ...branchRecord(observation, prior, observation.afterSha, false),
        deletionSourceUpdatedAt: prior.deletionSourceUpdatedAt ?? null
      };
      return;
    }
    if (deleted) {
      keepDeletedBranch(projection, name, prior, observation);
      return;
    }
    // A creation-shaped push whose commit was already seen on this branch cannot
    // be distinguished from a late original create-push. Keep the branch deleted
    // and require GitHub state instead of treating the SHA match as stale.
    if (provenBranchRecreation(observation)) {
      noteAmbiguity(projection, 'BRANCH_ORDER_AMBIGUOUS', name);
      keepDeletedBranch(projection, name, prior, observation);
      return;
    }
    const seen = new Set(rememberShas(prior, prior.sha, prior.beforeSha));
    const provenStale = Boolean(
      (observation.afterSha && observation.afterSha === prior.sha) ||
      (observation.afterSha && observation.afterSha !== prior.sha && seen.has(observation.afterSha) &&
        observation.forced !== true) ||
      (observation.beforeSha && observation.beforeSha !== ZERO_SHA &&
        observation.beforeSha !== prior.sha && seen.has(observation.beforeSha))
    );
    if (provenStale) {
      keepDeletedBranch(projection, name, prior, observation);
      return;
    }
    noteAmbiguity(projection, 'BRANCH_ORDER_AMBIGUOUS', name);
    keepDeletedBranch(projection, name, prior, observation);
    return;
  }

  if (!prior?.sha) {
    projection.branches[name] = branchRecord(
      observation, prior, deleted ? prior?.sha ?? null : observation.afterSha, deleted
    );
    return;
  }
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

function applyCreate(projection, observation, name) {
  const prior = projection.branches[name];
  if (observation.deliveryId && prior?.deliveryId === observation.deliveryId) return;
  if (!prior?.sha && !prior?.deleted) {
    projection.branches[name] = branchRecord(observation, prior, observation.afterSha ?? prior?.sha ?? null, false);
    return;
  }
  if (prior.deleted === true) {
    // A late `create` event has no commit SHA. Keep the branch deleted unless a
    // SHA-bearing create is proven newer than the deletion.
    if (observation.afterSha && observation.afterSha !== ZERO_SHA &&
        recreationOccurredAfterDeletion(prior, {
          created: true,
          beforeSha: ZERO_SHA,
          afterSha: observation.afterSha,
          sourceUpdatedAt: observation.sourceUpdatedAt
        })) {
      projection.branches[name] = branchRecord(observation, prior, observation.afterSha, false);
      return;
    }
    noteAmbiguity(projection, 'BRANCH_ORDER_AMBIGUOUS', name);
    return;
  }
  if (!observation.afterSha || observation.afterSha === prior.sha) return;
  if (rememberShas(prior, prior.sha).includes(observation.afterSha)) return;
  noteAmbiguity(projection, 'BRANCH_ORDER_AMBIGUOUS', name);
}

function applyDelete(projection, observation, name) {
  const prior = projection.branches[name];
  if (!prior) {
    projection.branches[name] = {
      ...branchRecord(
        observation, prior, observation.afterSha ?? observation.beforeSha ?? null, true
      ),
      seenDeleteDeliveryIds: rememberDeleteDeliveries(prior, observation.deliveryId),
      deletionSourceUpdatedAt: observation.sourceUpdatedAt ?? null
    };
    return;
  }
  if (observation.deliveryId && observation.deliveryId === prior.deliveryId) return;
  if (alreadyAppliedDelete(prior, observation)) return;
  if (prior.deleted === true) return;
  // Real GitHub delete webhooks carry a ref and ref_type, not a commit SHA.
  const deletedSha = observation.afterSha && observation.afterSha !== ZERO_SHA
    ? observation.afterSha
    : observation.beforeSha;
  const priorDeletes = Array.isArray(prior.seenDeleteDeliveryIds) ? prior.seenDeleteDeliveryIds : [];
  // After a branch has already been deleted once, a later SHA-less delete cannot
  // be distinguished from a delayed earlier delete. Keep the current generation
  // and require GitHub reconciliation.
  if (!deletedSha && priorDeletes.length > 0) {
    noteAmbiguity(projection, 'BRANCH_ORDER_AMBIGUOUS', name);
    return;
  }
  if (!deletedSha || deletedSha === prior.sha) {
    projection.branches[name] = {
      ...prior,
      deleted: true,
      receivedAt: observation.receivedAt,
      seenDeleteDeliveryIds: rememberDeleteDeliveries(prior, observation.deliveryId),
      deletionSourceUpdatedAt: observation.sourceUpdatedAt ?? prior.deletionSourceUpdatedAt ?? null
    };
    if (name === projection.defaultBranch) projection.mainRevision = prior.sha;
    return;
  }
  if (rememberShas(prior, prior.sha).includes(deletedSha)) {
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

function checkRecordKey(kind, identity, deliveryId) {
  return String(kind ?? 'check') + ':' + String(identity || deliveryId || 'unknown');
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
  return sameCheckEntity(prior, incoming) &&
    Number.isSafeInteger(incoming.runAttempt) && Number.isSafeInteger(prior.runAttempt) &&
    incoming.runAttempt < prior.runAttempt;
}

function newerCheckAttempt(prior, incoming) {
  if (prior?.kind !== incoming.kind) return false;
  return sameCheckEntity(prior, incoming) &&
    Number.isSafeInteger(incoming.runAttempt) && Number.isSafeInteger(prior.runAttempt) &&
    incoming.runAttempt > prior.runAttempt;
}

function conflictingCompletedConclusions(prior, incoming) {
  return checkRank(prior) === 2 && checkRank(incoming) === 2 &&
    prior.conclusion && incoming.conclusion && prior.conclusion !== incoming.conclusion;
}

function classifyRollup(check) {
  if (!check) return 'unknown';
  if (['failure', 'timed_out', 'cancelled', 'action_required'].includes(check.conclusion)) return 'failed';
  if (check.status === 'in_progress' || check.status === 'queued' || check.status === 'pending') return 'pending';
  if (check.conclusion === 'success' || check.status === 'passed' || check.status === 'completed') return 'passed';
  return 'unknown';
}

function rollupCheckItems(sha, items) {
  const rows = Object.values(items ?? {});
  const failed = rows.find(item => classifyRollup(item) === 'failed');
  const pending = rows.find(item => classifyRollup(item) === 'pending');
  const chosen = failed ?? pending ?? rows.at(-1) ?? null;
  return {
    sha,
    status: chosen?.status ?? null,
    conclusion: failed ? (failed.conclusion ?? 'failure') : (chosen?.conclusion ?? null),
    checkRunId: chosen?.checkRunId ?? null,
    checkSuiteId: chosen?.checkSuiteId ?? null,
    workflowRunId: chosen?.workflowRunId ?? null,
    runAttempt: chosen?.runAttempt ?? null,
    kind: chosen?.kind ?? null,
    identity: chosen?.identity ?? 0,
    sourceUpdatedAt: chosen?.sourceUpdatedAt ?? null,
    items
  };
}

function existingCheckItems(prior) {
  if (isRecord(prior?.items)) return { ...prior.items };
  if (!prior) return {};
  return {
    [checkRecordKey(prior.kind, prior.identity, prior.deliveryId)]: prior
  };
}

function applyCheck(projection, observation) {
  const sha = observation.afterSha;
  const prior = projection.checks[sha];
  const items = existingCheckItems(prior);
  const key = checkRecordKey(checkKind(observation), checkIdentity(observation), observation.deliveryId);
  const incoming = {
    sha,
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
  const existing = items[key];
  if (existing) {
    if (observation.deliveryId && observation.deliveryId === existing.deliveryId) {
      projection.checks[sha] = rollupCheckItems(sha, items);
      return;
    }
    if (supersededCheckAttempt(existing, incoming) || sourceEarlierCheck(existing, incoming)) {
      projection.checks[sha] = rollupCheckItems(sha, items);
      return;
    }
    if (checkRank(existing) > checkRank(incoming) && !sourceLaterCheck(existing, incoming)) {
      projection.checks[sha] = rollupCheckItems(sha, items);
      return;
    }
    if (newerCheckAttempt(existing, incoming) && !sourceEarlierCheck(existing, incoming)) {
      items[key] = incoming;
      projection.checks[sha] = rollupCheckItems(sha, items);
      return;
    }
    if (conflictingCompletedConclusions(existing, incoming) && !sourceLaterCheck(existing, incoming)) {
      noteAmbiguity(projection, 'CHECK_ORDER_AMBIGUOUS', sha);
      projection.checks[sha] = rollupCheckItems(sha, items);
      return;
    }
    if (checkRank(incoming) > checkRank(existing) || sourceLaterCheck(existing, incoming) ||
        (existing.conclusion ?? null) === (incoming.conclusion ?? null)) {
      items[key] = incoming;
      projection.checks[sha] = rollupCheckItems(sha, items);
      return;
    }
    if (!sourceLaterCheck(existing, incoming) &&
        ((existing.status ?? null) !== (incoming.status ?? null) ||
         (existing.conclusion ?? null) !== (incoming.conclusion ?? null))) {
      noteAmbiguity(projection, 'CHECK_ORDER_AMBIGUOUS', sha);
      projection.checks[sha] = rollupCheckItems(sha, items);
      return;
    }
  }
  items[key] = incoming;
  projection.checks[sha] = rollupCheckItems(sha, items);
}

function applyGitHubState(projection, githubState) {
  if (!githubState || githubState.available !== true) return projection;
  const branches = isRecord(githubState.branches) ? githubState.branches : {};
  for (const [name, branch] of Object.entries(branches)) {
    const prior = projection.branches[name] ?? {};
    if (branch?.deleted === true) {
      projection.branches[name] = {
        ...prior,
        deleted: true,
        seenShas: rememberShas(prior, prior.sha)
      };
    } else if (typeof branch?.sha === 'string' && branch.sha) {
      projection.branches[name] = {
        ...prior,
        sha: branch.sha,
        deleted: false,
        seenShas: rememberShas(prior, prior.sha, branch.sha)
      };
    } else {
      continue;
    }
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
    const items = existingCheckItems(prior);
    const keys = Object.keys(items);
    if (keys.length === 1) {
      items[keys[0]] = {
        ...items[keys[0]],
        status: check.status ?? items[keys[0]].status ?? null,
        conclusion: check.conclusion ?? items[keys[0]].conclusion ?? null
      };
    }
    const rolled = rollupCheckItems(sha, items);
    if (keys.length !== 1 && ['failure', 'timed_out', 'cancelled', 'action_required'].includes(check.conclusion)) {
      rolled.conclusion = check.conclusion;
      rolled.status = check.status ?? rolled.status;
    }
    projection.checks[sha] = rolled;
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
  if (observation.event === 'create' && name) applyCreate(next, observation, name);
  if (observation.event === 'delete' && name) applyDelete(next, observation, name);
  if (observation.event === 'pull_request' && observation.pullNumber) {
    applyPullRequest(next, observation);
  }
  if ((observation.event === 'check_run' || observation.event === 'check_suite' ||
      observation.event === 'workflow_run') && observation.afterSha) {
    applyCheck(next, observation);
  }
  next.projectionDigest = projectionSemanticDigest(next);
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
  projection.projectionDigest = projectionSemanticDigest(projection);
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
