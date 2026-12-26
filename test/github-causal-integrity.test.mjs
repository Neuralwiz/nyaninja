import test from 'node:test';
import assert from 'node:assert/strict';
import './support/cloudflare-stubs.mjs';
import { projectStorage } from './support/project-storage.mjs';
import { observeGitHubWebhook } from '../src/core/github-event-observation.mjs';
import { rebuildRepositoryProjection } from '../src/core/repository-projection.mjs';
import { analyzeRepositoryProjection, coalesceFindings } from '../src/core/repository-deterministic-analysis.mjs';
import {
  correlateCausalProvenance, findingProvenance
} from '../src/core/github-causal-provenance.mjs';
import {
  decideObservationMissionAdmission, findingAdmissionIdentity
} from '../src/core/mission-observation-admission.mjs';
import { createGitHubEventAdmissionStore } from '../src/runner/github-event-admission-store.mjs';
import { authorizeStewardTool } from '../src/policy/steward-capability.mjs';
import { observationVerificationStatus } from '../src/core/observation-verification-status.mjs';

const { RepairCoordinator } = await import('../src/runner/repair-coordinator.mjs');

const projectId = 'a'.repeat(32);
const repo = { id: 1, full_name: 'Neuralwiz/nyaninja', default_branch: 'main' };
const inst = { id: 7 };
const sha = 'b'.repeat(40);
const otherSha = 'c'.repeat(40);
const signingKey = Buffer.alloc(32, 9).toString('base64');

function observe(event, deliveryId, payload, receivedAt = 10) {
  return observeGitHubWebhook({ event, deliveryId, receivedAt, payload: {
    repository: repo, installation: inst, ...payload
  } });
}

function storageAdapter() {
  const values = new Map();
  return {
    transactionSync(callback) { return callback(); },
    kv: {
      get(key) { return structuredClone(values.get(key) ?? null); },
      put(key, value) { values.set(key, structuredClone(value)); },
      list({ prefix = '' } = {}) {
        return [...values].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key, structuredClone(value)]);
      }
    }
  };
}

async function harness() {
  const storage = projectStorage();
  storage.setAlarm = async () => {};
  storage.getAlarm = async () => null;
  storage.deleteAlarm = async () => {};
  return new RepairCoordinator({ storage }, {
    RUNNER_RECEIPT_SIGNING_KEY: signingKey,
    GITHUB_STEWARDSHIP_STAGE: 'engineering',
    GITHUB_STEWARDSHIP_POLICY_JSON: JSON.stringify({ stage: 'engineering', admitMissions: true })
  });
}

function githubFetch(url) {
  const href = String(url);
  const json = body => new Response(JSON.stringify(body), {
    status: 200, headers: { 'content-type': 'application/json' }
  });
  if (/\/repos\/Neuralwiz\/nyaninja\/commits\//.test(href)) {
    return json({ sha, commit: { tree: { sha: 'd'.repeat(40) } } });
  }
  if (href.includes('/git/trees/')) {
    return json({
      sha: 'd'.repeat(40), truncated: false,
      tree: [{ path: 'README.md', type: 'blob', size: 12, sha: 'e'.repeat(40), mode: '100644' }]
    });
  }
  if (/\/repos\/Neuralwiz\/nyaninja\/?$/.test(href.split('?')[0])) {
    return json({ id: 1, full_name: 'Neuralwiz/nyaninja', private: false, visibility: 'public', default_branch: 'main' });
  }
  return new Response('not found', { status: 404 });
}

test('check_run and workflow_run extract branch and revision metadata', () => {
  const check = observe('check_run', 'delivery-check-meta', {
    action: 'completed',
    sender: { login: 'github-actions[bot]' },
    check_run: {
      id: 9, head_sha: sha, status: 'completed', conclusion: 'failure',
      check_suite: { id: 4, head_branch: 'nyaninja/abc123def456', head_sha: sha }
    }
  });
  const workflow = observe('workflow_run', 'delivery-wf-meta', {
    action: 'completed',
    sender: { login: 'octocat' },
    workflow_run: { id: 11, head_sha: sha, head_branch: 'feature/login', status: 'completed', conclusion: 'failure' }
  });
  assert.equal(check.branch, 'nyaninja/abc123def456');
  assert.equal(check.afterSha, sha);
  assert.equal(check.selfGenerated, false);
  assert.equal(check.writebackBranch, true);
  assert.equal(workflow.branch, 'feature/login');
  assert.equal(workflow.afterSha, sha);
});

test('mixed-case bot actors normalize to self-generated provenance', () => {
  const observation = observe('push', 'delivery-mixed', {
    ref: 'refs/heads/main', before: 'a'.repeat(40), after: sha, commits: [],
    sender: { login: 'NyaNinja[bot]' }
  });
  assert.equal(observation.senderNormalized, 'nyaninja[bot]');
  assert.equal(observation.selfGenerated, true);
});

test('bot-generated push followed by failed CI does not admit a Mission', async () => {
  const coordinator = await harness();
  await coordinator.admitGitHubEvent({
    projectId, deliveryId: 'delivery-bot-push',
    observation: observe('push', 'delivery-bot-push', {
      ref: 'refs/heads/main', before: 'a'.repeat(40), after: sha, commits: [],
      sender: { login: 'nyaninja[bot]' }
    }, 10)
  });
  await coordinator.admitGitHubEvent({
    projectId, deliveryId: 'delivery-bot-ci',
    observation: observe('check_run', 'delivery-bot-ci', {
      action: 'completed', sender: { login: 'github-actions[bot]' },
      check_run: { id: 9, head_sha: sha, status: 'completed', conclusion: 'failure' }
    }, 20)
  });
  const result = await coordinator.processGitHubEventAdmissions({ projectId });
  assert.equal(result.admitted, 0, JSON.stringify(result));
  assert.equal(coordinator.listGitHubEventAdmissions({ projectId }).length, 2);
});

test('bot-generated pull request followed by workflow failure does not admit a Mission', async () => {
  const coordinator = await harness();
  await coordinator.admitGitHubEvent({
    projectId, deliveryId: 'delivery-bot-pr',
    observation: observe('pull_request', 'delivery-bot-pr', {
      action: 'opened', number: 12, sender: { login: 'NyaNinja[bot]' },
      pull_request: {
        number: 12, head: { sha, ref: 'nyaninja/repair1' }, base: { sha: 'a'.repeat(40), ref: 'main' }
      }
    }, 10)
  });
  await coordinator.admitGitHubEvent({
    projectId, deliveryId: 'delivery-bot-wf',
    observation: observe('workflow_run', 'delivery-bot-wf', {
      action: 'completed', sender: { login: 'github-actions[bot]' },
      workflow_run: {
        id: 44, head_sha: sha, head_branch: 'nyaninja/repair1',
        status: 'completed', conclusion: 'failure', pull_requests: [{ number: 12 }]
      }
    }, 20)
  });
  const result = await coordinator.processGitHubEventAdmissions({ projectId });
  assert.equal(result.admitted, 0, JSON.stringify(result));
});

test('duplicate check_run and workflow_run findings share one admission identity', () => {
  const push = observe('push', 'delivery-human-main', {
    ref: 'refs/heads/main', before: 'a'.repeat(40), after: sha, commits: [],
    sender: { login: 'octocat' }
  }, 10);
  const check = observe('check_run', 'delivery-check-dup', {
    action: 'completed', sender: { login: 'octocat' },
    check_run: { id: 9, head_sha: sha, status: 'completed', conclusion: 'failure' }
  }, 20);
  const workflow = observe('workflow_run', 'delivery-wf-dup', {
    action: 'completed', sender: { login: 'octocat' },
    workflow_run: { id: 11, head_sha: sha, head_branch: 'main', status: 'completed', conclusion: 'failure' }
  }, 21);
  const observations = [push, check, workflow];
  const projection = rebuildRepositoryProjection({ repository: 'Neuralwiz/nyaninja', observations });
  const finding = coalesceFindings(analyzeRepositoryProjection(projection).findings)
    .find(item => item.kind === 'main_check_failed');
  const provenance = findingProvenance(finding, observations, correlateCausalProvenance({ observations }));
  const first = decideObservationMissionAdmission({
    projectId, observation: check, finding, projection,
    policy: { stage: 'engineering', admitMissions: true }, provenance
  });
  const second = decideObservationMissionAdmission({
    projectId, observation: workflow, finding, projection,
    policy: { stage: 'engineering', admitMissions: true }, provenance,
    admittedIdentities: [first.admissionId]
  });
  assert.equal(first.admissionId, findingAdmissionIdentity({ projectId, finding }));
  assert.equal(first.admissionId, second.admissionId);
  assert.equal(second.decision, 'duplicate');
});

test('distinct revisions remain distinct findings', () => {
  const findingA = { kind: 'main_check_failed', repository: 'Neuralwiz/nyaninja', revision: sha, conclusion: 'failure' };
  const findingB = { kind: 'main_check_failed', repository: 'Neuralwiz/nyaninja', revision: otherSha, conclusion: 'failure' };
  assert.notEqual(
    findingAdmissionIdentity({ projectId, finding: findingA }),
    findingAdmissionIdentity({ projectId, finding: findingB })
  );
});

test('missing branch metadata stays observable and unknown provenance cannot admit', () => {
  const check = observe('check_run', 'delivery-orphan-check', {
    action: 'completed', sender: { login: 'octocat' },
    check_run: { id: 77, head_sha: sha, status: 'completed', conclusion: 'failure' }
  });
  assert.equal(check.branch, null);
  const observations = [check];
  const provenance = correlateCausalProvenance({ observations }).get(check.observationId);
  assert.equal(provenance.status, 'unknown');
  const projection = rebuildRepositoryProjection({ repository: 'Neuralwiz/nyaninja', observations });
  projection.mainRevision = sha;
  projection.checks[sha] = { sha, status: 'completed', conclusion: 'failure' };
  const finding = analyzeRepositoryProjection(projection).findings.find(item => item.kind === 'main_check_failed');
  const decision = decideObservationMissionAdmission({
    projectId, observation: check, finding, projection,
    policy: { stage: 'engineering', admitMissions: true },
    provenance: findingProvenance(finding, observations, correlateCausalProvenance({ observations }))
  });
  assert.equal(decision.decision, 'reject');
  assert.equal(decision.reason, 'GITHUB_PROVENANCE_UNKNOWN');
});

test('concurrent admission claims converge on one identity', () => {
  const store = createGitHubEventAdmissionStore({ storage: storageAdapter(), now: () => 50 });
  const admissionId = 'f'.repeat(64);
  const first = store.claimAdmission({ projectId, admissionId, missionId: 'steward-1', findingId: 'find-1' });
  const second = store.claimAdmission({ projectId, admissionId, missionId: 'steward-2', findingId: 'find-1' });
  assert.equal(first.created, true);
  assert.equal(second.duplicate, true);
  assert.equal(second.record.missionId, 'steward-1');
  store.recordAdmission({ projectId, admissionId, missionId: 'steward-1', findingId: 'find-1' });
  assert.equal(store.listAdmissionIds({ projectId }).length, 1);
});

test('interrupted admission claim is recoverable without a second identity', () => {
  const store = createGitHubEventAdmissionStore({ storage: storageAdapter(), now: () => 80 });
  const admissionId = 'e'.repeat(64);
  store.claimAdmission({ projectId, admissionId, missionId: 'steward-recover', findingId: 'find-2' });
  const recovered = store.getAdmission({ projectId, admissionId });
  assert.equal(recovered.status, 'claimed');
  const retry = store.claimAdmission({ projectId, admissionId, missionId: 'steward-other', findingId: 'find-2' });
  assert.equal(retry.duplicate, true);
  assert.equal(retry.record.missionId, 'steward-recover');
});

test('stale delayed deliveries do not revive a superseded finding', () => {
  const push = observe('push', 'delivery-stale-push', {
    ref: 'refs/heads/main', before: 'a'.repeat(40), after: sha, commits: [],
    sender: { login: 'octocat' }
  }, 10);
  const failed = observe('check_run', 'delivery-stale-fail', {
    action: 'completed', sender: { login: 'octocat' },
    check_run: { id: 1, head_sha: sha, status: 'completed', conclusion: 'failure' }
  }, 20);
  const later = observe('push', 'delivery-stale-later', {
    ref: 'refs/heads/main', before: sha, after: otherSha, commits: [],
    sender: { login: 'octocat' }
  }, 40);
  const delayed = observe('check_run', 'delivery-stale-delay', {
    action: 'completed', sender: { login: 'octocat' },
    check_run: { id: 2, head_sha: sha, status: 'completed', conclusion: 'failure' }
  }, 15);
  const observations = [push, failed, later, delayed];
  const projection = rebuildRepositoryProjection({ repository: 'Neuralwiz/nyaninja', observations });
  const finding = {
    schema: 'nyaninja/repository-finding/v1',
    kind: 'main_check_failed',
    repository: 'Neuralwiz/nyaninja',
    revision: sha,
    conclusion: 'failure',
    problem: 'Default branch checks failed',
    actionable: true,
    findingId: 'x'
  };
  const decision = decideObservationMissionAdmission({
    projectId, observation: delayed, finding, projection,
    policy: { stage: 'engineering', admitMissions: true },
    provenance: { status: 'external' }
  });
  assert.equal(projection.mainRevision, otherSha);
  assert.equal(decision.decision, 'supersede');
});

test('steward tools cannot mutate verification policy', () => {
  assert.equal(authorizeStewardTool({
    tool: { name: 'mission_repository_observe', risk: 'read', capabilities: ['verification.rules.write'] },
    autonomyLevel: 3
  }).allowed, false);
});

test('completed execution without verification evidence stays not_run', () => {
  assert.equal(observationVerificationStatus({
    executed: { status: 'completed', taskStates: { 'observe-revision': { status: 'completed' } } }
  }), 'not_run');
  assert.equal(observationVerificationStatus({
    executed: {
      status: 'completed',
      taskStates: {
        'observe-revision': {
          status: 'completed',
          resultDigest: 'a'.repeat(64),
          verification: { status: 'passed', evaluatorDigest: 'b'.repeat(64) }
        }
      }
    }
  }), 'passed');
});

test('human failure admission still creates one Mission across redelivery', async () => {
  const coordinator = await harness();
  const push = observe('push', 'delivery-human-commit', {
    ref: 'refs/heads/main', before: 'a'.repeat(40), after: sha, commits: [],
    sender: { login: 'octocat' }
  }, 10);
  const check = observe('check_run', 'delivery-human-check', {
    action: 'completed', sender: { login: 'octocat' },
    check_run: { id: 9, head_sha: sha, status: 'completed', conclusion: 'failure' }
  }, 20);
  await coordinator.admitGitHubEvent({ projectId, deliveryId: push.deliveryId, observation: push });
  await coordinator.admitGitHubEvent({ projectId, deliveryId: check.deliveryId, observation: check });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => githubFetch(url);
  try {
    const first = await coordinator.processGitHubEventAdmissions({ projectId });
    const second = await coordinator.processGitHubEventAdmissions({ projectId });
    assert.equal(first.admitted, 1, JSON.stringify(first));
    assert.equal(second.admitted, 0, JSON.stringify(second));
    assert.equal(coordinator.githubEventAdmissionStore.listAdmissionIds({ projectId }).length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('CI-only deliveries stay unknown and cannot admit a Mission', async () => {
  const coordinator = await harness();
  const check = observe('check_run', 'delivery-ci-only', {
    action: 'completed', sender: { login: 'octocat' },
    check_run: { id: 9, head_sha: sha, status: 'completed', conclusion: 'failure' }
  }, 20);
  await coordinator.admitGitHubEvent({ projectId, deliveryId: check.deliveryId, observation: check });
  const result = await coordinator.processGitHubEventAdmissions({ projectId });
  assert.equal(result.admitted, 0, JSON.stringify(result));
  assert.equal(coordinator.githubEventAdmissionStore.listAdmissionIds({ projectId }).length, 0);
});

test('reordered check then push still converges on one finding admission', async () => {
  const coordinator = await harness();
  const check = observe('check_run', 'delivery-reorder-check', {
    action: 'completed', sender: { login: 'github-actions[bot]' },
    check_run: { id: 9, head_sha: sha, status: 'completed', conclusion: 'failure' }
  }, 20);
  const push = observe('push', 'delivery-reorder-push', {
    ref: 'refs/heads/main', before: 'a'.repeat(40), after: sha, commits: [],
    sender: { login: 'octocat' }
  }, 10);
  await coordinator.admitGitHubEvent({ projectId, deliveryId: check.deliveryId, observation: check });
  const early = await coordinator.processGitHubEventAdmissions({ projectId });
  assert.equal(early.admitted, 0, JSON.stringify(early));
  await coordinator.admitGitHubEvent({ projectId, deliveryId: push.deliveryId, observation: push });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => githubFetch(url);
  try {
    const later = await coordinator.processGitHubEventAdmissions({ projectId });
    assert.equal(later.admitted, 1, JSON.stringify(later));
    const retry = await coordinator.processGitHubEventAdmissions({ projectId });
    assert.equal(retry.admitted, 0, JSON.stringify(retry));
    assert.equal(coordinator.githubEventAdmissionStore.listAdmissionIds({ projectId }).length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('distinct pull request failures remain distinct finding identities', () => {
  const findingA = {
    kind: 'pull_request_check_failed', repository: 'Neuralwiz/nyaninja',
    revision: sha, pullNumber: 11, conclusion: 'failure'
  };
  const findingB = {
    kind: 'pull_request_check_failed', repository: 'Neuralwiz/nyaninja',
    revision: sha, pullNumber: 12, conclusion: 'failure'
  };
  assert.notEqual(
    findingAdmissionIdentity({ projectId, finding: findingA }),
    findingAdmissionIdentity({ projectId, finding: findingB })
  );
});

test('trusted application identity marks self-generated observations', () => {
  const observation = observeGitHubWebhook({
    event: 'push', deliveryId: 'delivery-trusted-app', receivedAt: 10,
    trustedApp: { appId: 4242, logins: ['NyaNinja-Repair'] },
    payload: {
      ref: 'refs/heads/main', before: 'a'.repeat(40), after: sha, commits: [],
      repository: repo, installation: { id: 7 },
      sender: { login: 'someone-else', id: 99 }
    }
  });
  assert.equal(observation.selfGenerated, false);
  const trusted = observeGitHubWebhook({
    event: 'check_run', deliveryId: 'delivery-trusted-check', receivedAt: 11,
    trustedApp: { appId: 4242 },
    payload: {
      action: 'completed',
      check_run: {
        id: 3, head_sha: sha, status: 'completed', conclusion: 'failure',
        app: { id: 4242, slug: 'nyaninja-repair' }
      },
      repository: repo, installation: { id: 7 }, sender: { login: 'octocat' }
    }
  });
  assert.equal(trusted.selfGenerated, true);
});

test('alarm retry after a claimed admission recovers the same Mission identity', async () => {
  const coordinator = await harness();
  const push = observe('push', 'delivery-recover-push', {
    ref: 'refs/heads/main', before: 'a'.repeat(40), after: sha, commits: [],
    sender: { login: 'octocat' }
  }, 10);
  const check = observe('check_run', 'delivery-recover-check', {
    action: 'completed', sender: { login: 'octocat' },
    check_run: { id: 9, head_sha: sha, status: 'completed', conclusion: 'failure' }
  }, 20);
  await coordinator.admitGitHubEvent({ projectId, deliveryId: push.deliveryId, observation: push });
  await coordinator.admitGitHubEvent({ projectId, deliveryId: check.deliveryId, observation: check });
  const projection = rebuildRepositoryProjection({
    repository: 'Neuralwiz/nyaninja', observations: [push, check]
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
    assert.equal(coordinator.githubEventAdmissionStore.listAdmissionIds({ projectId }).length, 1);
    const claimed = coordinator.githubEventAdmissionStore.getAdmission({ projectId, admissionId });
    assert.equal(claimed.missionId, 'steward-' + admissionId.slice(0, 24));
    const mission = await coordinator.getMission({ projectId, missionId: claimed.missionId });
    assert.equal(typeof mission.planDigest, 'string');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GitHub admission re-arms projection after an overdue Durable Object alarm', async () => {
  const storage = projectStorage();
  const writes = [];
  let alarmAt = Date.now() - 60_000;
  storage.getAlarm = async () => alarmAt;
  storage.setAlarm = async value => { alarmAt = value; writes.push(value); };
  storage.deleteAlarm = async () => { alarmAt = null; };
  const coordinator = new RepairCoordinator({ storage }, {
    RUNNER_RECEIPT_SIGNING_KEY: signingKey
  });
  const observation = observe('push', 'delivery-overdue-alarm', {
    ref: 'refs/heads/main', before: 'a'.repeat(40), after: sha, commits: [],
    sender: { login: 'octocat' }
  }, 10);
  const before = Date.now();
  await coordinator.admitGitHubEvent({
    projectId, deliveryId: observation.deliveryId, observation
  });
  assert.equal(writes.length, 1);
  assert.equal(writes[0] > before, true);
  assert.equal(coordinator.listGitHubEventAdmissions({ projectId }).length, 1);
});
