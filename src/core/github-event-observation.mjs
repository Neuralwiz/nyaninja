/**
 * Convert an untrusted GitHub webhook into a bounded observation.
 * Payload text is data, never authority, a Mission, or a permission grant.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const GITHUB_EVENT_OBSERVATION_SCHEMA = 'nyaninja/github-event-observation/v1';
export const SUPPORTED_GITHUB_EVENTS = Object.freeze([
  'ping', 'push', 'pull_request', 'check_run', 'workflow_run', 'create', 'delete'
]);

const REPOSITORY = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const SHA1 = /^[a-f0-9]{40}$/i;
const DELIVERY = /^[A-Za-z0-9._:-]{8,80}$/;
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
    workflowRunId: observation.workflowRunId,
    conclusion: observation.conclusion
  });
}

function causalIdentity({ branch, commits, sender, writebackBranches }) {
  const names = [];
  if (typeof branch === 'string') names.push(branch.replace(/^refs\/heads\//, ''));
  for (const commit of Array.isArray(commits) ? commits : []) {
    const message = typeof commit?.message === 'string' ? commit.message : '';
    const match = /NyaNinja-Causal-Id:\s*([A-Za-z0-9._:-]{8,80})/.exec(message);
    if (match) names.push(match[1]);
  }
  const stewardBranch = names.find(name => name.startsWith('nyaninja/') ||
    (Array.isArray(writebackBranches) && writebackBranches.includes(name)));
  const causalId = names.find(name => !name.startsWith('nyaninja/') && name.includes('-')) ??
    (stewardBranch ? 'writeback:' + stewardBranch : null);
  const senderLogin = typeof sender === 'string' ? sender.toLowerCase() : '';
  return {
    causalId,
    selfGenerated: Boolean(stewardBranch) || senderLogin === 'nyaninja[bot]' ||
      senderLogin === 'nyaninja-repair-control'
  };
}

export function observeGitHubWebhook({
  event, deliveryId, payload, receivedAt = Date.now(), writebackBranches = []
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
  const action = clip(payload.action, 40);
  let ref = clip(payload.ref, 240);
  let beforeSha = sha(payload.before);
  let afterSha = sha(payload.after) ?? sha(payload.pull_request?.head?.sha) ??
    sha(payload.check_run?.head_sha) ?? sha(payload.workflow_run?.head_sha);
  let pullNumber = intId(payload.pull_request?.number) ?? intId(payload.number) ??
    intId(payload.check_run?.pull_requests?.[0]?.number) ??
    intId(payload.workflow_run?.pull_requests?.[0]?.number);
  let checkRunId = intId(payload.check_run?.id);
  let workflowRunId = intId(payload.workflow_run?.id);
  let conclusion = clip(payload.check_run?.conclusion ?? payload.workflow_run?.conclusion, 40);
  let status = clip(payload.check_run?.status ?? payload.workflow_run?.status, 40);
  let baseSha = sha(payload.pull_request?.base?.sha);
  let headRef = clip(payload.pull_request?.head?.ref, 240) ??
    clip(payload.check_run?.check_suite?.head_branch, 240) ??
    clip(payload.workflow_run?.head_branch, 240);
  let baseRef = clip(payload.pull_request?.base?.ref, 240);
  let defaultBranch = clip(payload.repository?.default_branch, 120);
  const commits = Array.isArray(payload.commits) ? payload.commits.slice(0, 20).map(commit => ({
    sha: sha(commit?.id),
    message: clip(commit?.message, 240)
  })).filter(commit => commit.sha) : [];

  if (event === 'create' || event === 'delete') {
    if (!['branch', 'tag'].includes(payload.ref_type)) fail('GITHUB_REF_TYPE_UNSUPPORTED');
    ref = clip(payload.ref, 240);
    if (payload.ref_type !== 'branch') fail('GITHUB_REF_TYPE_UNSUPPORTED');
  }
  if (event === 'push' && (!afterSha || !ref)) fail('GITHUB_PUSH_IDENTITY_INVALID');
  if (event === 'pull_request' && (pullNumber == null || !afterSha || !baseSha)) {
    fail('GITHUB_PULL_REQUEST_IDENTITY_INVALID');
  }
  if (event === 'check_run' && (checkRunId == null || !afterSha)) fail('GITHUB_CHECK_RUN_IDENTITY_INVALID');
  if (event === 'workflow_run' && (workflowRunId == null || !afterSha)) fail('GITHUB_WORKFLOW_RUN_IDENTITY_INVALID');

  const branch = (ref ?? headRef ?? '').replace(/^refs\/heads\//, '');
  const causal = causalIdentity({ branch, commits, sender, writebackBranches });
  const observation = {
    schema: GITHUB_EVENT_OBSERVATION_SCHEMA,
    event,
    action,
    deliveryId,
    repository: repository ?? clip(payload.repository?.full_name, 200),
    repositoryId: intId(payload.repository?.id),
    installationId,
    ref,
    branch: branch || null,
    beforeSha,
    afterSha,
    baseSha,
    headRef,
    baseRef,
    defaultBranch,
    pullNumber,
    checkRunId,
    workflowRunId,
    conclusion,
    status,
    sender,
    selfGenerated: causal.selfGenerated,
    causalId: causal.causalId,
    receivedAt,
    payloadDigest: digest({
      event, deliveryId, repository, installationId, action, ref, afterSha, pullNumber, checkRunId, workflowRunId
    })
  };
  observation.semanticKey = githubEventSemanticKey(observation);
  observation.observationId = digest({
    deliveryId, semanticKey: observation.semanticKey, payloadDigest: observation.payloadDigest
  });
  return Object.freeze(observation);
}
