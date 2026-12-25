import test from 'node:test';
import assert from 'node:assert/strict';
import './support/cloudflare-stubs.mjs';
import { projectStorage } from './support/project-storage.mjs';
import { observeGitHubWebhook } from '../src/core/github-event-observation.mjs';
import { authorizeStewardTool, assertStewardAction } from '../src/policy/steward-capability.mjs';

const { RepairCoordinator } = await import('../src/runner/repair-coordinator.mjs');

const projectId = 'a'.repeat(32);
const signingKey = Buffer.alloc(32, 9).toString('base64');
const commitSha = 'b'.repeat(40);

function githubFetch(url) {
  const href = String(url);
  const json = body => new Response(JSON.stringify(body), {
    status: 200, headers: { 'content-type': 'application/json' }
  });
  if (/\/repos\/Neuralwiz\/nyaninja\/commits\//.test(href)) {
    return json({ sha: commitSha, commit: { tree: { sha: 'd'.repeat(40) } } });
  }
  if (href.includes('/git/trees/')) {
    return json({
      sha: 'd'.repeat(40),
      truncated: false,
      tree: [{ path: 'README.md', type: 'blob', size: 12, sha: 'e'.repeat(40), mode: '100644' }]
    });
  }
  if (/\/repos\/Neuralwiz\/nyaninja\/?$/.test(href.split('?')[0])) {
    return json({
      id: 1, full_name: 'Neuralwiz/nyaninja', private: false,
      visibility: 'public', default_branch: 'main'
    });
  }
  return new Response('not found', { status: 404 });
}

async function harness(env = {}) {
  const storage = projectStorage();
  storage.setAlarm = async () => {};
  storage.getAlarm = async () => null;
  storage.deleteAlarm = async () => {};
  const coordinator = new RepairCoordinator({ storage }, {
    RUNNER_RECEIPT_SIGNING_KEY: signingKey,
    GITHUB_STEWARDSHIP_STAGE: 'engineering',
    GITHUB_STEWARDSHIP_POLICY_JSON: JSON.stringify({ stage: 'engineering', admitMissions: true }),
    ...env
  });
  return coordinator;
}

function pushObservation(deliveryId = 'delivery-main-commit') {
  return observeGitHubWebhook({
    event: 'push', deliveryId, receivedAt: 10,
    payload: {
      ref: 'refs/heads/main', before: 'a'.repeat(40), after: commitSha, commits: [],
      repository: { id: 1, full_name: 'Neuralwiz/nyaninja', default_branch: 'main' },
      installation: { id: 7 }, sender: { login: 'octocat' }
    }
  });
}

function failedCheck(deliveryId = 'delivery-check-commit', sender = 'octocat') {
  return observeGitHubWebhook({
    event: 'check_run', deliveryId, receivedAt: 20,
    payload: {
      action: 'completed',
      check_run: { id: 9, head_sha: commitSha, status: 'completed', conclusion: 'failure' },
      repository: { id: 1, full_name: 'Neuralwiz/nyaninja', default_branch: 'main' },
      installation: { id: 7 }, sender: { login: sender }
    }
  });
}

test('steward capability cannot change autonomy policy, verification rules or credentials', () => {
  assert.throws(() => assertStewardAction('autonomy.policy.write'), /STEWARD_ACTION_FORBIDDEN/);
  assert.throws(() => assertStewardAction('verification.rules.write'), /STEWARD_ACTION_FORBIDDEN/);
  assert.throws(() => assertStewardAction('credentials.read'), /STEWARD_ACTION_FORBIDDEN/);
  assert.equal(authorizeStewardTool({
    tool: { name: 'workspace_write_file', risk: 'write', capabilities: ['workspace.write'] },
    autonomyLevel: 1
  }).allowed, false);
  assert.equal(authorizeStewardTool({
    tool: { name: 'mission_repository_observe', risk: 'read', capabilities: ['mission.repository.observe'] },
    autonomyLevel: 1
  }).allowed, true);
});

test('engineering admission commits a read-only observation Mission through the existing Commander path', async () => {
  const coordinator = await harness();
  await coordinator.admitGitHubEvent({
    projectId, deliveryId: 'delivery-main-commit', observation: pushObservation()
  });
  await coordinator.admitGitHubEvent({
    projectId, deliveryId: 'delivery-check-commit', observation: failedCheck()
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => githubFetch(url);
  try {
    const result = await coordinator.processGitHubEventAdmissions({ projectId });
    assert.equal(result.admitted, 1, JSON.stringify(result));
    const admissions = coordinator.githubEventAdmissionStore.listAdmissionIds({ projectId });
    assert.equal(admissions.length, 1);
    const missionId = 'steward-' + admissions[0].slice(0, 24);
    const mission = await coordinator.getMission({ projectId, missionId });
    assert.equal(typeof mission.planDigest, 'string');
    assert.equal(mission.compiledPlan.tasks[0].capability.id, 'repository.observe');
    assert.equal(mission.compiledPlan.tasks[0].context.toolArguments.ref, commitSha);
    const authorization = await coordinator.getMissionContinuationAuthorization({
      missionId, now: Date.now()
    });
    assert.equal(authorization.enabled, true);
    assert.equal(authorization.planDigest, mission.planDigest);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('self-generated GitHub events are stored as observations and never admitted as Missions', async () => {
  const coordinator = await harness();
  await coordinator.admitGitHubEvent({
    projectId, deliveryId: 'delivery-main-self', observation: pushObservation('delivery-main-self')
  });
  await coordinator.admitGitHubEvent({
    projectId,
    deliveryId: 'delivery-check-self',
    observation: failedCheck('delivery-check-self', 'nyaninja[bot]')
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => githubFetch(url);
  try {
    const result = await coordinator.processGitHubEventAdmissions({ projectId });
    assert.equal(result.admitted, 0, JSON.stringify(result));
    assert.equal(coordinator.githubEventAdmissionStore.listAdmissionIds({ projectId }).length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
