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
  // Simulate an explicit, current budget check. Missing coordinator budget
  // authority is now fail-closed rather than silently admitting the Mission.
  coordinator.observationBudgetAvailable = async ({ projectId: queried }) => queried === projectId;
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

function failedCheck(deliveryId = 'delivery-check-commit', sender = 'octocat', extras = {}) {
  return observeGitHubWebhook({
    event: 'check_run', deliveryId, receivedAt: 20,
    payload: {
      action: 'completed',
      check_run: {
        id: 9, head_sha: commitSha, status: 'completed', conclusion: 'failure',
        ...(extras.headBranch ? { check_suite: { head_branch: extras.headBranch } } : {})
      },
      repository: { id: 1, full_name: 'Neuralwiz/nyaninja', default_branch: 'main' },
      installation: { id: 7 }, sender: { login: sender }
    }
  });
}

function failedWorkflow(deliveryId = 'delivery-workflow-commit', sender = 'octocat', extras = {}) {
  return observeGitHubWebhook({
    event: 'workflow_run', deliveryId, receivedAt: 30,
    payload: {
      action: 'completed',
      workflow_run: {
        id: 21, head_sha: extras.headSha ?? commitSha, status: 'completed', conclusion: 'failure',
        ...(extras.headBranch ? { head_branch: extras.headBranch } : {})
      },
      repository: { id: 1, full_name: 'Neuralwiz/nyaninja', default_branch: 'main' },
      installation: { id: 7 }, sender: { login: sender }
    }
  });
}

function stewardPush(deliveryId, sender = 'nyaninja[bot]') {
  return observeGitHubWebhook({
    event: 'push', deliveryId, receivedAt: 10,
    payload: {
      ref: 'refs/heads/main', before: 'a'.repeat(40), after: commitSha, commits: [],
      repository: { id: 1, full_name: 'Neuralwiz/nyaninja', default_branch: 'main' },
      installation: { id: 7 }, sender: { login: sender }
    }
  });
}

function stewardPull(deliveryId, sender = 'nyaninja[bot]') {
  return observeGitHubWebhook({
    event: 'pull_request', deliveryId, receivedAt: 10,
    payload: {
      action: 'opened',
      number: 1,
      pull_request: {
        number: 1,
        head: { sha: commitSha, ref: 'nyaninja/repair-1' },
        base: { sha: 'a'.repeat(40), ref: 'main' }
      },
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
  assert.equal(authorizeStewardTool({
    tool: { name: 'verification_rules_write', risk: 'write', capabilities: ['verification.rules.write'] },
    autonomyLevel: 2
  }).allowed, false);
  assert.equal(authorizeStewardTool({
    tool: { name: 'verification_rules_write', risk: 'write', capabilities: ['verification.rules.write'] },
    autonomyLevel: 2
  }).reason, 'STEWARD_TOOL_FORBIDDEN');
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

test('nyaninja[bot] push plus a github-actions check_run never admits a Mission', async () => {
  const coordinator = await harness();
  await coordinator.admitGitHubEvent({
    projectId, deliveryId: 'delivery-bot-push', observation: stewardPush('delivery-bot-push')
  });
  await coordinator.admitGitHubEvent({
    projectId,
    deliveryId: 'delivery-actions-check',
    observation: failedCheck('delivery-actions-check', 'github-actions[bot]')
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

test('nyaninja[bot] repair PR plus a github-actions workflow_run never admits a Mission', async () => {
  const coordinator = await harness();
  await coordinator.admitGitHubEvent({
    projectId, deliveryId: 'delivery-bot-pr', observation: stewardPull('delivery-bot-pr')
  });
  await coordinator.admitGitHubEvent({
    projectId,
    deliveryId: 'delivery-actions-workflow',
    observation: failedWorkflow('delivery-actions-workflow', 'github-actions[bot]')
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

test('a later workflow_run for the same failed check still admits only one Mission', async () => {
  const coordinator = await harness();
  await coordinator.admitGitHubEvent({
    projectId, deliveryId: 'delivery-main-dup', observation: pushObservation('delivery-main-dup')
  });
  await coordinator.admitGitHubEvent({
    projectId, deliveryId: 'delivery-check-dup', observation: failedCheck('delivery-check-dup')
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => githubFetch(url);
  try {
    const first = await coordinator.processGitHubEventAdmissions({ projectId });
    assert.equal(first.admitted, 1, JSON.stringify(first));
    await coordinator.admitGitHubEvent({
      projectId,
      deliveryId: 'delivery-workflow-dup',
      observation: failedWorkflow('delivery-workflow-dup', 'octocat', { headBranch: 'main' })
    });
    const second = await coordinator.processGitHubEventAdmissions({ projectId });
    assert.equal(second.admitted, 0, JSON.stringify(second));
    assert.equal(coordinator.githubEventAdmissionStore.listAdmissionIds({ projectId }).length, 1);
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
