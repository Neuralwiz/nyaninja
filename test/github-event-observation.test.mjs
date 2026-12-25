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
  assert.equal(observation.selfGenerated, true);
  assert.equal(observation.causalId, 'mission-1');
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
