import test from 'node:test';
import assert from 'node:assert/strict';
import { observeGitHubWebhook } from '../src/core/github-event-observation.mjs';

const payload = {
  ref: 'refs/heads/main',
  before: 'a'.repeat(40),
  after: 'b'.repeat(40),
  repository: { id: 11, full_name: 'Neuralwiz/nyaninja', default_branch: 'main' },
  installation: { id: 99 },
  sender: { login: 'octocat' },
  commits: [{ id: 'b'.repeat(40), message: 'fix ci' }]
};

test('push webhooks become revision-bound observations', () => {
  const observation = observeGitHubWebhook({
    event: 'push', deliveryId: 'delivery-0001', payload, receivedAt: 10
  });
  assert.equal(observation.schema, 'nyaninja/github-event-observation/v1');
  assert.equal(observation.afterSha, 'b'.repeat(40));
  assert.equal(observation.repository, 'Neuralwiz/nyaninja');
  assert.equal(observation.selfGenerated, false);
  assert.equal(typeof observation.observationId, 'string');
});

test('steward writeback branches stay observable and causally marked', () => {
  const observation = observeGitHubWebhook({
    event: 'push',
    deliveryId: 'delivery-0002',
    receivedAt: 11,
    payload: {
      ...payload,
      ref: 'refs/heads/nyaninja/abc123def456',
      commits: [{ id: 'c'.repeat(40), message: 'repair\n\nNyaNinja-Causal-Id: mission-1' }]
    }
  });
  assert.equal(observation.selfGenerated, false);
  assert.equal(observation.writebackBranch, true);
  assert.equal(observation.causalTrailer, 'mission-1');
  assert.equal(observation.causalId, 'mission-1');
});

test('check_run and workflow_run keep the head branch for causal matching', () => {
  const check = observeGitHubWebhook({
    event: 'check_run',
    deliveryId: 'delivery-check-branch',
    receivedAt: 13,
    payload: {
      action: 'completed',
      check_run: {
        id: 9, head_sha: 'b'.repeat(40), status: 'completed', conclusion: 'failure',
        check_suite: { head_branch: 'nyaninja/repair-1' }
      },
      repository: { id: 11, full_name: 'Neuralwiz/nyaninja', default_branch: 'main' },
      installation: { id: 99 },
      sender: { login: 'github-actions[bot]' }
    }
  });
  assert.equal(check.branch, 'nyaninja/repair-1');
  assert.equal(check.headRef, 'nyaninja/repair-1');
  assert.equal(check.selfGenerated, false);
  assert.equal(check.writebackBranch, true);

  const workflow = observeGitHubWebhook({
    event: 'workflow_run',
    deliveryId: 'delivery-workflow-branch',
    receivedAt: 14,
    payload: {
      action: 'completed',
      workflow_run: {
        id: 21, head_sha: 'b'.repeat(40), head_branch: 'nyaninja/repair-1',
        status: 'completed', conclusion: 'failure'
      },
      repository: { id: 11, full_name: 'Neuralwiz/nyaninja', default_branch: 'main' },
      installation: { id: 99 },
      sender: { login: 'github-actions[bot]' }
    }
  });
  assert.equal(workflow.branch, 'nyaninja/repair-1');
  assert.equal(workflow.selfGenerated, false);
  assert.equal(workflow.writebackBranch, true);
});

test('check_suite extracts branch and revision metadata', () => {
  const observation = observeGitHubWebhook({
    event: 'check_suite',
    deliveryId: 'delivery-suite-branch',
    receivedAt: 16,
    payload: {
      action: 'completed',
      check_suite: {
        id: 31, head_sha: 'b'.repeat(40), head_branch: 'feature/login',
        status: 'completed', conclusion: 'failure'
      },
      repository: { id: 11, full_name: 'Neuralwiz/nyaninja', default_branch: 'main' },
      installation: { id: 99 },
      sender: { login: 'octocat' }
    }
  });
  assert.equal(observation.branch, 'feature/login');
  assert.equal(observation.afterSha, 'b'.repeat(40));
  assert.equal(observation.checkSuiteId, 31);
  assert.equal(observation.causalId, null);
});

test('hyphenated branch names are not treated as causal identities', () => {
  const observation = observeGitHubWebhook({
    event: 'push',
    deliveryId: 'delivery-hyphen-branch',
    receivedAt: 17,
    payload: { ...payload, ref: 'refs/heads/cursor/autonomous-loop-continuation-7d22' }
  });
  assert.equal(observation.branch, 'cursor/autonomous-loop-continuation-7d22');
  assert.equal(observation.causalId, null);
  assert.equal(observation.selfGenerated, false);
});

test('NyaNinja bot sender matching is case-insensitive', () => {
  const observation = observeGitHubWebhook({
    event: 'push',
    deliveryId: 'delivery-case-bot',
    receivedAt: 15,
    payload: { ...payload, sender: { login: 'NyaNinja[bot]' } }
  });
  assert.equal(observation.selfGenerated, true);
});

test('unsupported or unbound identities fail closed', () => {
  assert.throws(() => observeGitHubWebhook({
    event: 'issues', deliveryId: 'delivery-0003', payload, receivedAt: 12
  }), /GITHUB_EVENT_UNSUPPORTED/);
  assert.throws(() => observeGitHubWebhook({
    event: 'push', deliveryId: 'delivery-0004', receivedAt: 12,
    payload: { ...payload, installation: {} }
  }), /GITHUB_INSTALLATION_INVALID/);
});
