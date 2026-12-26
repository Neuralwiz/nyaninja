/**
 * Convert an untrusted GitHub webhook into a bounded observation.
 * Payload text is data, never authority, a Mission, or a permission grant.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const GITHUB_EVENT_OBSERVATION_SCHEMA = 'nyaninja/github-event-observation/v1';
export const SUPPORTED_GITHUB_EVENTS = Object.freeze([
  'ping', 'push', 'pull_request', 'check_run', 'check_suite', 'workflow_run', 'create', 'delete'
]);

const REPOSITORY = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const SHA1 = /^[a-f0-9]{40}$/i;
const DELIVERY = /^[A-Za-z0-9._:-]{8,80}$/;
const CAUSAL_TRAILER = /NyaNinja-Causal-Id:\s*([A-Za-z0-9._:-]{8,80})/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

function fail(code) { throw new Error(code); }
function clip(value, max) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}
function sha(value) {
  return typeof value === 'string' && SHA1.test(value) ? value.toLowerCase() : null;
}
function intId(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}
function sourceTime(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function normalizeGitHubActor(value) {
  return typeof value === 'string' && value.trim() ? value.trim().toLowerCase().slice(0, 80) : null;
}

export function githubEventSemanticKey(observation) {
  return digest({
    event: observation.event,
    action: observation.action,
    repository: observation.repository,
    installationId: observation.installationId,
    ref: observation.ref,
    afterSha: observation.afterSha,
    beforeSha: observation.beforeSha,
    pullNumber: observation.pullNumber,
    checkRunId: observation.checkRunId,
    checkSuiteId: observation.checkSuiteId,
    workflowRunId: observation.workflowRunId,
    conclusion: observation.conclusion
  });
}

function firstSha(...values) {
  for (const value of values) {
    const resolved = sha(value);
    if (resolved) return resolved;
  }
  return null;
}

function firstText(...values) {
  for (const value of values) {
    const resolved = clip(value, 240);
    if (resolved) return resolved;
  }
  return null;
}

function branchName(value) {
  const text = clip(value, 240);
  return text ? text.replace(/^refs\/heads\//, '') : null;
}

function pullNumbersFrom(payload) {
  const numbers = [];
  const direct = intId(payload.pull_request?.number) ?? intId(payload.number);
  if (direct) numbers.push(direct);
  for (const row of [
    ...(Array.isArray(payload.check_run?.pull_requests) ? payload.check_run.pull_requests : []),
    ...(Array.isArray(payload.check_suite?.pull_requests) ? payload.check_suite.pull_requests : []),
    ...(Array.isArray(payload.workflow_run?.pull_requests) ? payload.workflow_run.pull_requests : [])
  ]) {
    const number = intId(row?.number);
    if (number && !numbers.includes(number)) numbers.push(number);
  }
  return numbers;
}

export function extractGitHubEventIdentity(event, payload) {
  const pullNumbers = pullNumbersFrom(payload);
  const pullNumber = pullNumbers[0] ?? null;
  const checkRun = isRecord(payload.check_run) ? payload.check_run : null;
  const checkSuite = isRecord(payload.check_suite) ? payload.check_suite
    : (isRecord(checkRun?.check_suite) ? checkRun.check_suite : null);
  const workflowRun = isRecord(payload.workflow_run) ? payload.workflow_run : null;
  const pull = isRecord(payload.pull_request) ? payload.pull_request : null;

  const ref = firstText(
    payload.ref,
    pull?.head?.ref,
    checkSuite?.head_branch,
    workflowRun?.head_branch,
    checkRun?.check_suite?.head_branch
  );
  const afterSha = firstSha(
    payload.after,
    pull?.head?.sha,
    checkRun?.head_sha,
    checkSuite?.head_sha,
    workflowRun?.head_sha
  );
  const headRef = branchName(firstText(pull?.head?.ref, checkSuite?.head_branch, workflowRun?.head_branch, ref));
  const baseRef = branchName(pull?.base?.ref);
  const branch = branchName(ref) ?? headRef;
  return {
    ref: ref && !String(ref).startsWith('refs/') && branch ? 'refs/heads/' + branch : ref,
    branch,
    beforeSha: sha(payload.before),
    afterSha,
    baseSha: sha(pull?.base?.sha),
    headRef,
    baseRef,
    pullNumber,
    pullNumbers,
    checkRunId: intId(checkRun?.id),
    checkSuiteId: intId(checkSuite?.id) ?? intId(checkRun?.check_suite?.id),
    workflowRunId: intId(workflowRun?.id),
    runAttempt: intId(workflowRun?.run_attempt) ?? intId(checkRun?.run_attempt) ?? intId(checkSuite?.run_attempt),
    conclusion: clip(checkRun?.conclusion ?? checkSuite?.conclusion ?? workflowRun?.conclusion, 40),
    status: clip(checkRun?.status ?? checkSuite?.status ?? workflowRun?.status, 40),
    // Application identity is taken from the event actor/app object only.
    // installation.app_id is the installed GitHub App, not the human or bot that caused the event.
    appId: intId(checkRun?.app?.id) ?? intId(checkSuite?.app?.id) ?? intId(workflowRun?.app?.id),
    appSlug: normalizeGitHubActor(checkRun?.app?.slug ?? checkSuite?.app?.slug ?? workflowRun?.app?.slug),
    forced: payload.forced === true,
    created: payload.created === true,
    deleted: payload.deleted === true || sha(payload.after) === '0'.repeat(40),
    pullMerged: pull?.merged === true,
    pullState: clip(pull?.state, 40),
    sourceUpdatedAt: sourceTime(
      pull?.updated_at ??
      checkRun?.completed_at ?? checkRun?.started_at ??
      checkSuite?.updated_at ??
      workflowRun?.updated_at ?? workflowRun?.run_started_at ??
      payload.head_commit?.timestamp ??
      payload.repository?.pushed_at
    )
  };
}

function causalTrailer(commits) {
  for (const commit of Array.isArray(commits) ? commits : []) {
    const message = typeof commit?.message === 'string' ? commit.message : '';
    const match = CAUSAL_TRAILER.exec(message);
    if (match) return match[1];
  }
  return null;
}

export function causalIdentity({
  branch, commits, sender, senderId, appId, appSlug, writebackBranches = [], trustedApp = {}
} = {}) {
  const actor = normalizeGitHubActor(sender);
  const slug = normalizeGitHubActor(appSlug);
  const trustedLogins = new Set(
    ['nyaninja[bot]', 'nyaninja-repair-control', ...(trustedApp.logins ?? [])]
      .map(normalizeGitHubActor)
      .filter(Boolean)
  );
  const trustedSenderIds = new Set(
    [trustedApp.senderId, ...(trustedApp.senderIds ?? [])]
      .filter(value => Number.isSafeInteger(value) && value > 0)
  );
  const trustedAppIds = new Set(
    [trustedApp.appId, ...(trustedApp.appIds ?? [])]
      .filter(value => Number.isSafeInteger(value) && value > 0)
  );
  const writeback = typeof branch === 'string' && (
    branch.startsWith('nyaninja/') ||
    (Array.isArray(writebackBranches) && writebackBranches.includes(branch))
  );
  const trailer = causalTrailer(commits);
  const trustedActor = Boolean(
    (actor && trustedLogins.has(actor)) ||
    (slug && trustedLogins.has(slug)) ||
    (Number.isSafeInteger(senderId) && trustedSenderIds.has(senderId)) ||
    (Number.isSafeInteger(appId) && trustedAppIds.has(appId))
  );
  return {
    causalId: trailer ?? (writeback ? 'writeback:' + branch : null),
    causalTrailer: trailer,
    // Branch prefixes and commit trailers are untrusted hints. Only a verified
    // actor identity can mark an observation self-generated at ingest time.
    selfGenerated: trustedActor === true,
    actor,
    trustedActor,
    writebackBranch: writeback === true
  };
}

export function observeGitHubWebhook({
  event, deliveryId, payload, receivedAt = Date.now(), writebackBranches = [], trustedApp = {}
} = {}) {
  if (!SUPPORTED_GITHUB_EVENTS.includes(event)) fail('GITHUB_EVENT_UNSUPPORTED');
  if (typeof deliveryId !== 'string' || !DELIVERY.test(deliveryId)) fail('GITHUB_DELIVERY_ID_INVALID');
  if (!isRecord(payload)) fail('GITHUB_EVENT_PAYLOAD_INVALID');
  if (!Number.isSafeInteger(receivedAt) || receivedAt < 1) fail('GITHUB_EVENT_RECEIVED_AT_INVALID');

  const repository = clip(payload.repository?.full_name, 200);
  if (event !== 'ping' && (!repository || !REPOSITORY.test(repository))) fail('GITHUB_REPOSITORY_INVALID');
  const installationId = intId(payload.installation?.id);
  if (event !== 'ping' && installationId == null) fail('GITHUB_INSTALLATION_INVALID');

  const sender = clip(payload.sender?.login, 80);
  const senderId = intId(payload.sender?.id);
  const senderType = clip(payload.sender?.type, 40);
  const action = clip(payload.action, 40);
  const identity = extractGitHubEventIdentity(event, payload);
  const defaultBranch = clip(payload.repository?.default_branch, 120);
  const commits = Array.isArray(payload.commits) ? payload.commits.slice(0, 20).map(commit => ({
    sha: sha(commit?.id),
    message: clip(commit?.message, 240)
  })).filter(commit => commit.sha) : [];

  if (event === 'create' || event === 'delete') {
    if (!['branch', 'tag'].includes(payload.ref_type)) fail('GITHUB_REF_TYPE_UNSUPPORTED');
    if (payload.ref_type !== 'branch') fail('GITHUB_REF_TYPE_UNSUPPORTED');
  }
  if (event === 'push' && (!identity.afterSha || !identity.ref)) fail('GITHUB_PUSH_IDENTITY_INVALID');
  if (event === 'pull_request' && (identity.pullNumber == null || !identity.afterSha || !identity.baseSha)) {
    fail('GITHUB_PULL_REQUEST_IDENTITY_INVALID');
  }
  if (event === 'check_run' && (identity.checkRunId == null || !identity.afterSha)) fail('GITHUB_CHECK_RUN_IDENTITY_INVALID');
  if (event === 'check_suite' && (identity.checkSuiteId == null || !identity.afterSha)) {
    fail('GITHUB_CHECK_SUITE_IDENTITY_INVALID');
  }
  if (event === 'workflow_run' && (identity.workflowRunId == null || !identity.afterSha)) {
    fail('GITHUB_WORKFLOW_RUN_IDENTITY_INVALID');
  }

  const causal = causalIdentity({
    branch: identity.branch,
    commits,
    sender,
    senderId,
    appId: identity.appId,
    appSlug: identity.appSlug,
    writebackBranches,
    trustedApp
  });
  const observation = {
    schema: GITHUB_EVENT_OBSERVATION_SCHEMA,
    event,
    action,
    deliveryId,
    repository: repository ?? clip(payload.repository?.full_name, 200),
    repositoryId: intId(payload.repository?.id),
    installationId,
    ref: identity.ref,
    branch: identity.branch,
    beforeSha: identity.beforeSha,
    afterSha: identity.afterSha,
    baseSha: identity.baseSha,
    headRef: identity.headRef,
    baseRef: identity.baseRef,
    defaultBranch,
    pullNumber: identity.pullNumber,
    pullNumbers: identity.pullNumbers,
    checkRunId: identity.checkRunId,
    checkSuiteId: identity.checkSuiteId,
    workflowRunId: identity.workflowRunId,
    runAttempt: identity.runAttempt,
    conclusion: identity.conclusion,
    status: identity.status,
    sender,
    senderNormalized: causal.actor,
    senderId,
    senderType,
    appId: identity.appId,
    appSlug: identity.appSlug,
    forced: identity.forced === true,
    created: identity.created === true,
    deleted: identity.deleted === true,
    pullMerged: identity.pullMerged === true,
    pullState: identity.pullState,
    sourceUpdatedAt: identity.sourceUpdatedAt,
    selfGenerated: causal.selfGenerated,
    trustedActor: causal.trustedActor === true,
    writebackBranch: causal.writebackBranch === true,
    causalTrailer: causal.causalTrailer ?? null,
    causalId: causal.causalId,
    receivedAt,
    payloadDigest: digest({
      event, deliveryId, repository, installationId, action, ref: identity.ref,
      afterSha: identity.afterSha, pullNumber: identity.pullNumber,
      checkRunId: identity.checkRunId, checkSuiteId: identity.checkSuiteId,
      workflowRunId: identity.workflowRunId
    })
  };
  observation.semanticKey = githubEventSemanticKey(observation);
  observation.observationId = digest({
    deliveryId, semanticKey: observation.semanticKey, payloadDigest: observation.payloadDigest
  });
  return Object.freeze(observation);
}
