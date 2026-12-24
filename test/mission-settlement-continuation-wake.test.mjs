import test from 'node:test';
import assert from 'node:assert/strict';
import { projectStorage } from './support/project-storage.mjs';
import './support/cloudflare-stubs.mjs';
const { RepairCoordinator } = await import('../src/runner/repair-coordinator.mjs');

const PROJECT_ID = 'a'.repeat(32);
const MISSION_ID = 'mission-settlement-wake';

function fakeStorage() {
  const storage = projectStorage();
  storage.setAlarm = async () => {};
  storage.getAlarm = async () => null;
  storage.deleteAlarm = async () => {};
  return storage;
}

function coordinatorWithHost({ reason = 'RUNNER_SETTLEMENT_NOT_RECONCILED', continued = false, authorized = true } = {}) {
  const fetches = [];
  const storage = fakeStorage();
  const coordinator = new RepairCoordinator({ storage }, {
    RUNNER_RECEIPT_SIGNING_KEY: Buffer.alloc(32, 9).toString('base64'),
    CHAT_RUN_HOST: {
      getByName(name) {
        return {
          async fetch(url, init) {
            fetches.push({ name, url: String(url), method: init?.method ?? 'GET' });
            return new Response(JSON.stringify({ ok: true, continued, reason }), {
              status: 200, headers: { 'content-type': 'application/json' }
            });
          }
        };
      }
    }
  });
  coordinator.getMissionContinuationAuthorization = async () => authorized
    ? { enabled: true, revokedAt: null, effectiveStatus: 'enabled', expiresAt: Date.now() + 60_000 }
    : { enabled: false, revokedAt: null, effectiveStatus: 'disabled', expiresAt: Date.now() + 60_000 };
  return { coordinator, storage, fetches };
}

test('settlement wake asks the existing chat host only for an authorized mission', async () => {
  const { coordinator, fetches } = coordinatorWithHost({ continued: true, reason: 'MISSION_CONTINUATION_STARTED' });
  const result = await coordinator.wakeAuthorizedMissionContinuations([
    { projectId: PROJECT_ID, missionId: MISSION_ID }
  ]);
  assert.equal(result.woken, 1);
  assert.equal(result.pending, 0);
  assert.deepEqual(fetches, [{
    name: PROJECT_ID + ':' + MISSION_ID,
    url: 'https://live-run/wake-continuation',
    method: 'POST'
  }]);
});

test('an unauthorized mission is not woken after settlement', async () => {
  const { coordinator, fetches, storage } = coordinatorWithHost({ authorized: false });
  const result = await coordinator.wakeAuthorizedMissionContinuations([
    { projectId: PROJECT_ID, missionId: MISSION_ID }
  ]);
  assert.equal(result.woken, 0);
  assert.equal(result.pending, 0);
  assert.equal(fetches.length, 0);
  assert.equal(storage.get('nyaninja:mission-continuation-wake:v1'), undefined);
});

test('the public Worker does not expose the internal settlement wake path', async () => {
  const { readFile } = await import('node:fs/promises');
  const api = await readFile(new URL('../src/runner/worker-api.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(api, /wake-continuation/);
});

test('a wake that still sees unsettled Runner evidence stays pending for the next alarm', async () => {
  const { coordinator, storage } = coordinatorWithHost({
    continued: false, reason: 'RUNNER_SETTLEMENT_NOT_RECONCILED'
  });
  const result = await coordinator.wakeAuthorizedMissionContinuations([
    { projectId: PROJECT_ID, missionId: MISSION_ID }
  ]);
  assert.equal(result.woken, 0);
  assert.equal(result.pending, 1);
  assert.deepEqual(storage.get('nyaninja:mission-continuation-wake:v1'), [
    { projectId: PROJECT_ID, missionId: MISSION_ID }
  ]);
});
