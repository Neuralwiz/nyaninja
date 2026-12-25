import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';

const secret = 'webhook-secret-value';
const projectId = 'a'.repeat(32);
const admitted = [];

function env() {
  return {
    GITHUB_WEBHOOK_SECRET: secret,
    GITHUB_STEWARDSHIP_BINDINGS_JSON: JSON.stringify([
      { projectId, installationId: 7, repository: 'Neuralwiz/nyaninja' }
    ]),
    REPAIR_COORDINATOR: {
      getByName(name) {
        assert.equal(name, projectId);
        return {
          async admitGitHubEvent(input) {
            admitted.push(input);
            return { accepted: true, duplicate: admitted.length > 1, observationId: input.observation.observationId };
          }
        };
      }
    }
  };
}

function signedRequest(payload, { signature = true, event = 'push', delivery = 'delivery-http-1' } = {}) {
  const body = JSON.stringify(payload);
  const headers = {
    'content-type': 'application/json',
    'x-github-event': event,
    'x-github-delivery': delivery
  };
  if (signature) {
    headers['x-hub-signature-256'] = 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
  }
  return new Request('https://nyaninja.cryptchat.chat/api/github/webhook', { method: 'POST', headers, body });
}

const pushPayload = {
  ref: 'refs/heads/main',
  before: 'a'.repeat(40),
  after: 'b'.repeat(40),
  repository: { id: 1, full_name: 'Neuralwiz/nyaninja', default_branch: 'main' },
  installation: { id: 7 },
  sender: { login: 'octocat' },
  commits: []
};

test('webhook rejects unsigned payloads before durable admission', async () => {
  admitted.length = 0;
  const response = await handleRepairControlRequest(signedRequest(pushPayload, { signature: false }), env());
  assert.equal(response.status, 401);
  assert.equal(admitted.length, 0);
});

test('webhook acknowledges only after durable observation admission', async () => {
  admitted.length = 0;
  const response = await handleRepairControlRequest(signedRequest(pushPayload), env());
  const body = await response.json();
  assert.equal(response.status, 202);
  assert.equal(body.accepted, true);
  assert.equal(body.stage, 'observation');
  assert.equal(admitted.length, 1);
  assert.equal(admitted[0].observation.event, 'push');
});

test('webhook rejects invalid signatures and unbound repositories', async () => {
  admitted.length = 0;
  const body = JSON.stringify(pushPayload);
  const denied = await handleRepairControlRequest(new Request('https://nyaninja.cryptchat.chat/api/github/webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': 'push',
      'x-github-delivery': 'delivery-http-bad',
      'x-hub-signature-256': 'sha256=' + 'ab'.repeat(32)
    },
    body
  }), env());
  assert.equal(denied.status, 401);
  const unbound = await handleRepairControlRequest(signedRequest({
    ...pushPayload, installation: { id: 99 }
  }, { delivery: 'delivery-http-unbound' }), env());
  const unboundBody = await unbound.json();
  assert.equal(unbound.status, 202);
  assert.equal(unboundBody.accepted, false);
  assert.equal(unboundBody.reason, 'GITHUB_INSTALLATION_UNBOUND');
  assert.equal(admitted.length, 0);
});

test('duplicate webhook delivery stays idempotent at the admission boundary', async () => {
  admitted.length = 0;
  await handleRepairControlRequest(signedRequest(pushPayload, { delivery: 'delivery-http-2' }), env());
  const second = await handleRepairControlRequest(signedRequest(pushPayload, { delivery: 'delivery-http-2' }), env());
  const body = await second.json();
  assert.equal(second.status, 202);
  assert.equal(body.duplicate, true);
});

test('webhook rejects oversized bodies before signature or admission', async () => {
  admitted.length = 0;
  const oversized = 'x'.repeat(1024 * 1024 + 1);
  const response = await handleRepairControlRequest(new Request('https://nyaninja.cryptchat.chat/api/github/webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'content-length': String(oversized.length),
      'x-github-event': 'push',
      'x-github-delivery': 'delivery-http-oversize',
      'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(oversized).digest('hex')
    },
    body: oversized
  }), env());
  const body = await response.json();
  assert.equal(response.status, 413);
  assert.equal(body.error, 'GITHUB_WEBHOOK_BODY_TOO_LARGE');
  assert.equal(admitted.length, 0);
});

test('webhook responses never echo the configured secret', async () => {
  admitted.length = 0;
  const unsigned = await handleRepairControlRequest(signedRequest(pushPayload, { signature: false }), env());
  const accepted = await handleRepairControlRequest(signedRequest(pushPayload, { delivery: 'delivery-http-secret' }), env());
  const texts = [await unsigned.text(), await accepted.text()];
  for (const text of texts) {
    assert.equal(text.includes(secret), false);
    assert.equal(text.includes('GITHUB_WEBHOOK_SECRET'), false);
  }
});
