import test from 'node:test';
import assert from 'node:assert/strict';
import { createGitHubEventAdmissionStore } from '../src/runner/github-event-admission-store.mjs';
import { observeGitHubWebhook } from '../src/core/github-event-observation.mjs';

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

const projectId = 'a'.repeat(32);
const observation = observeGitHubWebhook({
  event: 'push',
  deliveryId: 'delivery-dup-1',
  receivedAt: 20,
  payload: {
    ref: 'refs/heads/main',
    before: 'a'.repeat(40),
    after: 'b'.repeat(40),
    repository: { id: 1, full_name: 'Neuralwiz/nyaninja', default_branch: 'main' },
    installation: { id: 7 },
    sender: { login: 'octocat' },
    commits: []
  }
});

test('duplicate GitHub deliveries are durably deduplicated', () => {
  const store = createGitHubEventAdmissionStore({ storage: storageAdapter(), now: () => 50 });
  const first = store.admit({ projectId, deliveryId: observation.deliveryId, observation });
  const second = store.admit({ projectId, deliveryId: observation.deliveryId, observation });
  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal(store.list({ projectId }).length, 1);
  assert.equal(store.metrics({ projectId }).eventsDeduplicated, 1);
});
