import test from 'node:test';
import assert from 'node:assert/strict';
import './support/cloudflare-stubs.mjs';
import { projectStorage } from './support/project-storage.mjs';
import { observeGitHubWebhook } from '../src/core/github-event-observation.mjs';
import {
  applyObservationToProjection, rebuildRepositoryProjection
} from '../src/core/repository-projection.mjs';
import { analyzeRepositoryProjection, coalesceFindings } from '../src/core/repository-deterministic-analysis.mjs';
import { decideObservationMissionAdmission, findingAdmissionIdentity } from '../src/core/mission-observation-admission.mjs';
import { authorizeStewardTool, assertStewardAction } from '../src/policy/steward-capability.mjs';
import { evaluateObservationAdmissionAuthority } from '../src/core/observation-admission-authority.mjs';

const { RepairCoordinator } = await import('../src/runner/repair-coordinator.mjs');

const projectId = 'a'.repeat(32);
const repo = { id: 1, full_name: 'Neuralwiz/nyaninja', default_branch: 'main' };
const inst = { id: 7, app_id: 4242 };
const shaA = 'a'.repeat(40);
const shaB = 'b'.repeat(40);
const shaC = 'c'.repeat(40);
const shaD = 'd'.repeat(40);
const signingKey = Buffer.alloc(32, 9).toString('base64');

function observe(event, deliveryId, payload, receivedAt = 10) {
  return observeGitHubWebhook({
    event, deliveryId, receivedAt,
    payload: { repository: repo, installation: inst, sender: { login: 'octocat' }, ...payload }
  });
}

function githubFetch(url) {
  const href = String(url);
  const json = body => new Response(JSON.stringify(body), {
    status: 200, headers: { 'content-type': 'application/json' }
  });
  if (/\/repos\/Neuralwiz\/nyaninja\/commits\//.test(href)) {
    return json({ sha: shaB, commit: { tree: { sha: shaD } } });
  }
  if (href.includes('/git/trees/')) {
    return json({
      sha: shaD, truncated: false,
      tree: [{ path: 'README.md', type: 'blob', size: 12, sha: 'e'.repeat(40), mode: '100644' }]
    });
  }
  if (/\/repos\/Neuralwiz\/nyaninja\/?$/.test(href.split('?')[0])) {
    return json({ id: 1, full_name: 'Neuralwiz/nyaninja', private: false, visibility: 'public', default_branch: 'main' });
  }
  if (href.includes('/branches/main')) {
    return json({ name: 'main', commit: { sha: shaC } });
  }
  if (href.includes('/pulls/')) {
    return json({ number: 4, state: 'closed', merged: true, head: { sha: shaB }, base: { sha: shaC } });
  }
  return new Response('not found', { status: 404 });
}

async function harness(env = {}) {
  const storage = projectStorage();
  storage.setAlarm = async () => {};
  storage.getAlarm = async () => null;
  storage.deleteAlarm = async () => {};
  return new RepairCoordinator({ storage }, {
    RUNNER_RECEIPT_SIGNING_KEY: signingKey,
    GITHUB_STEWARDSHIP_STAGE: 'engineering',
    GITHUB_STEWARDSHIP_POLICY_JSON: JSON.stringify({ stage: 'engineering', admitMissions: true }),
    ...env
  });
}

test('reversed and delayed pushes with later receivedAt cannot rewind main', () => {
  const pushB = observe('push', 'delivery-order-b', {
    ref: 'refs/heads/main', before: shaA, after: shaB, commits: []
  }, 10);
  const pushC = observe('push', 'delivery-order-c', {
    ref: 'refs/heads/main', before: shaB, after: shaC, commits: []
  }, 20);
  const delayedB = observe('push', 'delivery-order-b-late', {
    ref: 'refs/heads/main', before: shaA, after: shaB, commits: []
  }, 99);
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [pushC, delayedB, pushB]
  });
  assert.equal(projection.mainRevision, shaC);
  assert.equal(projection.lastReceivedAt, 99);
});

test('legitimate force push from the current tip is accepted', () => {
  const pushC = observe('push', 'delivery-force-c', {
    ref: 'refs/heads/main', before: shaB, after: shaC, commits: []
  }, 20);
  const forced = observe('push', 'delivery-force-a', {
    ref: 'refs/heads/main', before: shaC, after: shaA, commits: [], forced: true
  }, 30);
  let projection = applyObservationToProjection(null, pushC);
  projection = applyObservationToProjection(projection, forced);
  assert.equal(projection.mainRevision, shaA);
  assert.equal(projection.branches.main.forced, true);
});

test('stale force-like delivery does not replace the current tip', () => {
  const pushC = observe('push', 'delivery-stale-force-c', {
    ref: 'refs/heads/main', before: shaB, after: shaC, commits: []
  }, 20);
  const stale = observe('push', 'delivery-stale-force-x', {
    ref: 'refs/heads/main', before: shaB, after: shaD, commits: [], forced: true
  }, 99);
  let projection = applyObservationToProjection(null, pushC);
  projection = applyObservationToProjection(projection, stale);
  assert.equal(projection.mainRevision, shaC);
});

test('delayed PR opened with later receivedAt cannot reopen a closed pull request', () => {
  const opened = observe('pull_request', 'delivery-pr-open', {
    action: 'opened', number: 4,
    pull_request: { number: 4, head: { sha: shaB, ref: 'feat' }, base: { sha: shaC, ref: 'main' } }
  }, 10);
  const closed = observe('pull_request', 'delivery-pr-close', {
    action: 'closed', number: 4,
    pull_request: {
      number: 4, merged: true, state: 'closed',
      head: { sha: shaB, ref: 'feat' }, base: { sha: shaC, ref: 'main' }
    }
  }, 20);
  const delayedOpen = observe('pull_request', 'delivery-pr-open-late', {
    action: 'opened', number: 4,
    pull_request: { number: 4, head: { sha: shaB, ref: 'feat' }, base: { sha: shaC, ref: 'main' } }
  }, 99);
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [opened, closed, delayedOpen]
  });
  assert.equal(projection.pullRequests['4'].state, 'closed');
  assert.equal(projection.pullRequests['4'].merged, true);
});

test('stale failed checks on a superseded revision cannot admit a repair Mission', async () => {
  const coordinator = await harness();
  const pushB = observe('push', 'delivery-stale-check-b', {
    ref: 'refs/heads/main', before: shaA, after: shaB, commits: []
  }, 10);
  const failB = observe('check_run', 'delivery-stale-check-fail', {
    action: 'completed',
    check_run: { id: 1, head_sha: shaB, status: 'completed', conclusion: 'failure' }
  }, 15);
  const pushC = observe('push', 'delivery-stale-check-c', {
    ref: 'refs/heads/main', before: shaB, after: shaC, commits: []
  }, 20);
  const delayedB = observe('push', 'delivery-stale-check-b-late', {
    ref: 'refs/heads/main', before: shaA, after: shaB, commits: []
  }, 99);
  const delayedFail = observe('check_run', 'delivery-stale-check-fail-late', {
    action: 'completed',
    check_run: { id: 2, head_sha: shaB, status: 'completed', conclusion: 'failure' }
  }, 100);
  for (const observation of [pushB, failB, pushC, delayedB, delayedFail]) {
    await coordinator.admitGitHubEvent({ projectId, deliveryId: observation.deliveryId, observation });
  }
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => githubFetch(url);
  try {
    const result = await coordinator.processGitHubEventAdmissions({ projectId });
    const projection = coordinator.getGitHubRepositoryProjection({ projectId });
    assert.equal(projection.mainRevision, shaC);
    assert.equal(result.admitted, 0, JSON.stringify(result));
    assert.equal(coordinator.githubEventAdmissionStore.listAdmissionIds({ projectId }).length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('duplicate and concurrent deliveries remain idempotent', async () => {
  const coordinator = await harness();
  const push = observe('push', 'delivery-dup-push', {
    ref: 'refs/heads/main', before: shaA, after: shaB, commits: []
  }, 10);
  const check = observe('check_run', 'delivery-dup-check', {
    action: 'completed',
    check_run: { id: 9, head_sha: shaB, status: 'completed', conclusion: 'failure' }
  }, 20);
  await coordinator.admitGitHubEvent({ projectId, deliveryId: push.deliveryId, observation: push });
  await coordinator.admitGitHubEvent({ projectId, deliveryId: push.deliveryId, observation: push });
  await coordinator.admitGitHubEvent({ projectId, deliveryId: check.deliveryId, observation: check });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => githubFetch(url);
  try {
    const [first, second] = await Promise.all([
      coordinator.processGitHubEventAdmissions({ projectId }),
      coordinator.processGitHubEventAdmissions({ projectId })
    ]);
    assert.equal(coordinator.githubEventAdmissionStore.listAdmissionIds({ projectId }).length, 1);
    assert.equal((first.admitted + second.admitted) >= 1, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('restart between admission claim and plan commitment recovers only while authorized', async () => {
  const coordinator = await harness();
  const push = observe('push', 'delivery-restart-push', {
    ref: 'refs/heads/main', before: shaA, after: shaB, commits: []
  }, 10);
  const check = observe('check_run', 'delivery-restart-check', {
    action: 'completed',
    check_run: { id: 9, head_sha: shaB, status: 'completed', conclusion: 'failure' }
  }, 20);
  await coordinator.admitGitHubEvent({ projectId, deliveryId: push.deliveryId, observation: push });
  await coordinator.admitGitHubEvent({ projectId, deliveryId: check.deliveryId, observation: check });
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [push, check]
  });
  const finding = coalesceFindings(analyzeRepositoryProjection(projection).findings)
    .find(item => item.kind === 'main_check_failed');
  const admissionId = findingAdmissionIdentity({ projectId, finding });
  coordinator.githubEventAdmissionStore.claimAdmission({
    projectId, admissionId, missionId: 'steward-' + admissionId.slice(0, 24), findingId: finding.findingId
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => githubFetch(url);
  try {
    const recovered = await coordinator.processGitHubEventAdmissions({ projectId });
    assert.equal(recovered.admitted, 0, JSON.stringify(recovered));
    const mission = await coordinator.getMission({
      projectId, missionId: 'steward-' + admissionId.slice(0, 24)
    });
    assert.equal(typeof mission.planDigest, 'string');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('recovery after stewardship returns to observation suspends mutation and preserves the claim', async () => {
  const coordinator = await harness({
    GITHUB_STEWARDSHIP_STAGE: 'observation',
    GITHUB_STEWARDSHIP_POLICY_JSON: JSON.stringify({ stage: 'observation', admitMissions: false })
  });
  const push = observe('push', 'delivery-suspend-push', {
    ref: 'refs/heads/main', before: shaA, after: shaB, commits: []
  }, 10);
  const check = observe('check_run', 'delivery-suspend-check', {
    action: 'completed',
    check_run: { id: 9, head_sha: shaB, status: 'completed', conclusion: 'failure' }
  }, 20);
  await coordinator.admitGitHubEvent({ projectId, deliveryId: push.deliveryId, observation: push });
  await coordinator.admitGitHubEvent({ projectId, deliveryId: check.deliveryId, observation: check });
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [push, check]
  });
  const finding = coalesceFindings(analyzeRepositoryProjection(projection).findings)
    .find(item => item.kind === 'main_check_failed');
  const admissionId = findingAdmissionIdentity({ projectId, finding });
  const missionId = 'steward-' + admissionId.slice(0, 24);
  coordinator.githubEventAdmissionStore.claimAdmission({
    projectId, admissionId, missionId, findingId: finding.findingId
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => githubFetch(url);
  try {
    const recovered = await coordinator.processGitHubEventAdmissions({ projectId });
    assert.equal(recovered.admitted, 0, JSON.stringify(recovered));
    const claimed = coordinator.githubEventAdmissionStore.getAdmission({ projectId, admissionId });
    assert.equal(claimed.status, 'claimed');
    assert.equal(claimed.missionId, missionId);
    const mission = await coordinator.getMission({ projectId, missionId });
    assert.equal(mission, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('permission downgrade during an active Mission blocks continuation and task claims', async () => {
  const coordinator = await harness();
  const push = observe('push', 'delivery-downgrade-push', {
    ref: 'refs/heads/main', before: shaA, after: shaB, commits: []
  }, 10);
  const check = observe('check_run', 'delivery-downgrade-check', {
    action: 'completed',
    check_run: { id: 9, head_sha: shaB, status: 'completed', conclusion: 'failure' }
  }, 20);
  await coordinator.admitGitHubEvent({ projectId, deliveryId: push.deliveryId, observation: push });
  await coordinator.admitGitHubEvent({ projectId, deliveryId: check.deliveryId, observation: check });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => githubFetch(url);
  try {
    const admitted = await coordinator.processGitHubEventAdmissions({ projectId });
    assert.equal(admitted.admitted, 1, JSON.stringify(admitted));
    const admissionId = coordinator.githubEventAdmissionStore.listAdmissionIds({ projectId })[0];
    const missionId = 'steward-' + admissionId.slice(0, 24);
    coordinator.env.GITHUB_STEWARDSHIP_STAGE = 'observation';
    coordinator.env.GITHUB_STEWARDSHIP_POLICY_JSON = JSON.stringify({ stage: 'observation' });
    await assert.rejects(
      () => coordinator.claimMissionTask({ projectId, missionId }),
      /STEWARDSHIP_ADMISSION_DISABLED/
    );
    const missionBefore = await coordinator.getMission({ projectId, missionId });
    const continuation = await coordinator.claimMissionContinuation({
      projectId, missionId, planDigest: missionBefore.planDigest,
      previousRunId: 'run', previousAttemptId: 'attempt', previousGeneration: 1
    });
    assert.equal(continuation.claimed, false);
    assert.equal(continuation.reason, 'STEWARDSHIP_ADMISSION_DISABLED');
    const staleGeneration = await coordinator.claimMissionContinuation({
      projectId, missionId, planDigest: missionBefore.planDigest,
      previousRunId: 'run', previousAttemptId: 'attempt', previousGeneration: 0
    });
    assert.equal(staleGeneration.claimed, false);
    const mission = await coordinator.getMission({ projectId, missionId });
    assert.equal(typeof mission.planDigest, 'string');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('budget revocation during recovery suspends plan commitment', async () => {
  const coordinator = await harness();
  coordinator.observationBudgetAvailable = async () => false;
  const push = observe('push', 'delivery-budget-push', {
    ref: 'refs/heads/main', before: shaA, after: shaB, commits: []
  }, 10);
  const check = observe('check_run', 'delivery-budget-check', {
    action: 'completed',
    check_run: { id: 9, head_sha: shaB, status: 'completed', conclusion: 'failure' }
  }, 20);
  await coordinator.admitGitHubEvent({ projectId, deliveryId: push.deliveryId, observation: push });
  await coordinator.admitGitHubEvent({ projectId, deliveryId: check.deliveryId, observation: check });
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [push, check]
  });
  const finding = coalesceFindings(analyzeRepositoryProjection(projection).findings)
    .find(item => item.kind === 'main_check_failed');
  const admissionId = findingAdmissionIdentity({ projectId, finding });
  coordinator.githubEventAdmissionStore.claimAdmission({
    projectId, admissionId, missionId: 'steward-' + admissionId.slice(0, 24), findingId: finding.findingId
  });
  const recovered = await coordinator.processGitHubEventAdmissions({ projectId });
  assert.equal(recovered.admitted, 0, JSON.stringify(recovered));
  const mission = await coordinator.getMission({
    projectId, missionId: 'steward-' + admissionId.slice(0, 24)
  });
  assert.equal(mission, null);
  assert.equal(
    coordinator.githubEventAdmissionStore.getAdmission({ projectId, admissionId }).status,
    'claimed'
  );
});

test('human events through an installed GitHub App are not classified as self-generated', () => {
  const observation = observeGitHubWebhook({
    event: 'push', deliveryId: 'delivery-human-installed-app', receivedAt: 10,
    trustedApp: { appId: 4242, logins: ['nyaninja-repair'] },
    payload: {
      ref: 'refs/heads/main', before: shaA, after: shaB, commits: [],
      repository: repo, installation: inst,
      sender: { login: 'octocat', id: 99, type: 'User' }
    }
  });
  assert.equal(observation.appId, null);
  assert.equal(observation.selfGenerated, false);
});

test('verification.rules root and descendants are forbidden', () => {
  assert.throws(() => assertStewardAction('verification.rules'), /STEWARD_ACTION_FORBIDDEN/);
  assert.throws(() => assertStewardAction('verification.rules.write'), /STEWARD_ACTION_FORBIDDEN/);
  assert.equal(authorizeStewardTool({
    tool: { name: 'mission_repository_observe', risk: 'read', capabilities: ['verification.rules'] },
    autonomyLevel: 3
  }).reason, 'STEWARD_CAPABILITY_FORBIDDEN');
  assert.equal(authorizeStewardTool({
    tool: { name: 'mission_repository_observe', risk: 'read', capabilities: ['verification.rules.write'] },
    autonomyLevel: 3
  }).allowed, false);
});

test('ambiguous branch order without GitHub state fails closed', async () => {
  const coordinator = await harness();
  const first = observe('push', 'delivery-ambig-1', {
    ref: 'refs/heads/main', before: shaA, after: shaB, commits: []
  }, 10);
  const divergent = observe('push', 'delivery-ambig-2', {
    ref: 'refs/heads/main', before: shaD, after: shaC, commits: []
  }, 20);
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [first, divergent]
  });
  assert.equal(projection.needsReconciliation, true);
  const decision = decideObservationMissionAdmission({
    projectId,
    observation: first,
    finding: {
      schema: 'nyaninja/repository-finding/v1', kind: 'main_check_failed',
      repository: repo.full_name, revision: shaB, conclusion: 'failure',
      problem: 'ambiguous', actionable: true, findingId: 'ambig'
    },
    projection: { ...projection, mainRevision: shaB, checks: { [shaB]: { conclusion: 'failure' } } },
    policy: { stage: 'engineering', admitMissions: true },
    provenance: { status: 'external' }
  });
  assert.equal(decision.reason, 'GITHUB_RECONCILIATION_REQUIRED');
  await coordinator.admitGitHubEvent({ projectId, deliveryId: first.deliveryId, observation: first });
  await coordinator.admitGitHubEvent({ projectId, deliveryId: divergent.deliveryId, observation: divergent });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('unavailable', { status: 503 });
  try {
    const result = await coordinator.processGitHubEventAdmissions({ projectId });
    assert.equal(result.admitted, 0, JSON.stringify(result));
    assert.equal(result.needsReconciliation, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('bounded GitHub reconciliation can resolve an ambiguous branch tip', () => {
  const first = observe('push', 'delivery-recon-1', {
    ref: 'refs/heads/main', before: shaA, after: shaB, commits: []
  }, 10);
  const divergent = observe('push', 'delivery-recon-2', {
    ref: 'refs/heads/main', before: shaD, after: shaC, commits: []
  }, 20);
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name,
    observations: [first, divergent],
    githubState: { available: true, branches: { main: { sha: shaC } }, pullRequests: {} }
  });
  assert.equal(projection.mainRevision, shaC);
  assert.equal(projection.needsReconciliation, false);
});

test('stale generation fences remain unauthorized for steward continuation authority', () => {
  const authority = evaluateObservationAdmissionAuthority({
    policy: { stage: 'observation', admitMissions: false },
    budgetAvailable: true
  });
  assert.equal(authority.authorized, false);
  assert.equal(authority.readOnlyRecovery, true);
  assert.equal(authority.reason, 'STEWARDSHIP_ADMISSION_DISABLED');
});

function completedCheck(event, deliveryId, receivedAt, extras) {
  if (event === 'check_run') {
    return observe('check_run', deliveryId, {
      action: extras.conclusion ? 'completed' : extras.status,
      check_run: {
        id: extras.id, head_sha: shaC, status: extras.status, conclusion: extras.conclusion ?? null,
        completed_at: extras.completedAt, started_at: extras.startedAt
      }
    }, receivedAt);
  }
  if (event === 'check_suite') {
    return observe('check_suite', deliveryId, {
      action: extras.conclusion ? 'completed' : extras.status,
      check_suite: {
        id: extras.id, head_sha: shaC, status: extras.status, conclusion: extras.conclusion ?? null,
        updated_at: extras.completedAt
      }
    }, receivedAt);
  }
  return observe('workflow_run', deliveryId, {
    action: extras.conclusion ? 'completed' : extras.status,
    workflow_run: {
      id: extras.id, head_sha: shaC, head_branch: 'main', status: extras.status,
      conclusion: extras.conclusion ?? null, updated_at: extras.completedAt,
      run_attempt: extras.runAttempt ?? 1
    }
  }, receivedAt);
}

test('delayed same-id check failure with later receivedAt cannot overwrite a newer success', async () => {
  const coordinator = await harness();
  const push = observe('push', 'delivery-check-rewrite-push', {
    ref: 'refs/heads/main', before: shaB, after: shaC, commits: []
  }, 10);
  const fail = completedCheck('check_run', 'delivery-check-rewrite-fail', 20, {
    id: 100, status: 'completed', conclusion: 'failure', completedAt: '2026-12-25T10:00:00Z'
  });
  const pass = completedCheck('check_run', 'delivery-check-rewrite-pass', 30, {
    id: 100, status: 'completed', conclusion: 'success', completedAt: '2026-12-25T10:05:00Z'
  });
  const delayedFail = completedCheck('check_run', 'delivery-check-rewrite-fail-late', 99, {
    id: 100, status: 'completed', conclusion: 'failure', completedAt: '2026-12-25T10:00:00Z'
  });
  const afterPass = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [push, fail, pass]
  });
  assert.equal(afterPass.checks[shaC].conclusion, 'success');
  assert.equal(coalesceFindings(analyzeRepositoryProjection(afterPass).findings).length, 0);
  const afterDelay = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [push, fail, pass, delayedFail]
  });
  assert.equal(afterDelay.checks[shaC].conclusion, 'success');
  assert.equal(afterDelay.mainRevision, shaC);
  assert.equal(coalesceFindings(analyzeRepositoryProjection(afterDelay).findings).length, 0);
  for (const observation of [push, fail, pass, delayedFail]) {
    await coordinator.admitGitHubEvent({ projectId, deliveryId: observation.deliveryId, observation });
  }
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => githubFetch(url);
  try {
    const result = await coordinator.processGitHubEventAdmissions({ projectId });
    const projection = coordinator.getGitHubRepositoryProjection({ projectId });
    assert.equal(projection.checks[shaC].conclusion, 'success');
    assert.equal(result.findings, 0, JSON.stringify(result));
    assert.equal(result.admitted, 0, JSON.stringify(result));
    assert.equal(coordinator.githubEventAdmissionStore.listAdmissionIds({ projectId }).length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('delayed check_suite and workflow_run failures cannot overwrite newer completed success', () => {
  const push = observe('push', 'delivery-suite-wf-push', {
    ref: 'refs/heads/main', before: shaB, after: shaC, commits: []
  }, 10);
  for (const event of ['check_suite', 'workflow_run']) {
    const fail = completedCheck(event, 'delivery-' + event + '-fail', 20, {
      id: 44, status: 'completed', conclusion: 'failure', completedAt: '2026-12-25T10:00:00Z', runAttempt: 1
    });
    const pass = completedCheck(event, 'delivery-' + event + '-pass', 30, {
      id: 44, status: 'completed', conclusion: 'success', completedAt: '2026-12-25T10:05:00Z', runAttempt: 1
    });
    const delayed = completedCheck(event, 'delivery-' + event + '-fail-late', 99, {
      id: 44, status: 'completed', conclusion: 'failure', completedAt: '2026-12-25T10:00:00Z', runAttempt: 1
    });
    const projection = rebuildRepositoryProjection({
      repository: repo.full_name, observations: [push, fail, pass, delayed]
    });
    assert.equal(projection.checks[shaC].conclusion, 'success', event);
    assert.equal(coalesceFindings(analyzeRepositoryProjection(projection).findings).length, 0, event);
  }
});

test('superseded workflow run attempts cannot overwrite a newer completed attempt', () => {
  const push = observe('push', 'delivery-attempt-push', {
    ref: 'refs/heads/main', before: shaB, after: shaC, commits: []
  }, 10);
  const first = completedCheck('workflow_run', 'delivery-attempt-1', 20, {
    id: 77, status: 'completed', conclusion: 'failure', completedAt: '2026-12-25T10:00:00Z', runAttempt: 1
  });
  const second = completedCheck('workflow_run', 'delivery-attempt-2', 30, {
    id: 77, status: 'completed', conclusion: 'success', completedAt: '2026-12-25T10:05:00Z', runAttempt: 2
  });
  const delayed = completedCheck('workflow_run', 'delivery-attempt-1-late', 99, {
    id: 77, status: 'completed', conclusion: 'failure', completedAt: '2026-12-25T10:00:00Z', runAttempt: 1
  });
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [push, first, second, delayed]
  });
  assert.equal(projection.checks[shaC].conclusion, 'success');
  assert.equal(projection.checks[shaC].runAttempt, 2);
});

test('conflicting completed check conclusions without reliable timestamps fail closed', async () => {
  const coordinator = await harness();
  const push = observe('push', 'delivery-check-ambig-push', {
    ref: 'refs/heads/main', before: shaB, after: shaC, commits: []
  }, 10);
  const fail = observe('check_run', 'delivery-check-ambig-fail', {
    action: 'completed',
    check_run: { id: 100, head_sha: shaC, status: 'completed', conclusion: 'failure' }
  }, 20);
  const pass = observe('check_run', 'delivery-check-ambig-pass', {
    action: 'completed',
    check_run: { id: 100, head_sha: shaC, status: 'completed', conclusion: 'success' }
  }, 30);
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name, observations: [push, fail, pass]
  });
  assert.equal(projection.needsReconciliation, true);
  assert.equal(projection.ambiguities.some(item => item.reason === 'CHECK_ORDER_AMBIGUOUS'), true);
  assert.equal(analyzeRepositoryProjection(projection).findings.length, 0);
  await coordinator.admitGitHubEvent({ projectId, deliveryId: push.deliveryId, observation: push });
  await coordinator.admitGitHubEvent({ projectId, deliveryId: fail.deliveryId, observation: fail });
  await coordinator.admitGitHubEvent({ projectId, deliveryId: pass.deliveryId, observation: pass });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('unavailable', { status: 503 });
  try {
    const result = await coordinator.processGitHubEventAdmissions({ projectId });
    assert.equal(result.admitted, 0, JSON.stringify(result));
    assert.equal(result.needsReconciliation, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('bounded GitHub reconciliation can resolve an ambiguous check conclusion', () => {
  const push = observe('push', 'delivery-check-recon-push', {
    ref: 'refs/heads/main', before: shaB, after: shaC, commits: []
  }, 10);
  const fail = observe('check_run', 'delivery-check-recon-fail', {
    action: 'completed',
    check_run: { id: 100, head_sha: shaC, status: 'completed', conclusion: 'failure' }
  }, 20);
  const pass = observe('check_run', 'delivery-check-recon-pass', {
    action: 'completed',
    check_run: { id: 100, head_sha: shaC, status: 'completed', conclusion: 'success' }
  }, 30);
  const projection = rebuildRepositoryProjection({
    repository: repo.full_name,
    observations: [push, fail, pass],
    githubState: {
      available: true, branches: {}, pullRequests: {},
      checks: { [shaC]: { status: 'completed', conclusion: 'success' } }
    }
  });
  assert.equal(projection.checks[shaC].conclusion, 'success');
  assert.equal(projection.needsReconciliation, false);
  assert.equal(coalesceFindings(analyzeRepositoryProjection(projection).findings).length, 0);
});
