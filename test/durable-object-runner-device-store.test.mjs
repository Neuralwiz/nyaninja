import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createDurableObjectRunnerDeviceStore } from '../src/runner/durable-object-runner-device-store.mjs';

function fakeStorage() {
  let rows = new Map();
  const kv = {
    get(key) {
      const value = rows.get(key);
      return value === undefined ? undefined : structuredClone(value);
    },
    put(key, value) { rows.set(key, structuredClone(value)); },
    delete(key) { return rows.delete(key); },
    list({ prefix = '' } = {}) {
      return [...rows.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
    }
  };
  return {
    kv,
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); }
      catch (error) { rows = before; throw error; }
    }
  };
}

test('Runner pairing is one-time, project-scoped and stores only credential digests', async () => {
  const db = fakeStorage();
  const store = createDurableObjectRunnerDeviceStore({
    storage: db, now: () => new Date('2026-12-12T10:00:00.000Z')
  });
  const pairing = await store.createPairing({ projectId: 'project-a' });
  assert.equal(pairing.pairingCode.length, 43);
  const paired = await store.completePairing({
    projectId: 'project-a', pairingCode: pairing.pairingCode, deviceName: 'Linux workstation'
  });
  assert.equal(paired.device.status, 'active');
  assert.equal(paired.device.lastSeenAt, null);
  assert.equal(typeof paired.credential, 'string');
  assert.equal(paired.credential.length, 43);
  const raw = db.kv.get('nyaninja:runner-devices:device:' + paired.device.runnerId);
  assert.equal(raw.credentialDigest.length, 64);
  assert.equal(raw.credentialDigest.includes(paired.credential), false);
  assert.equal(raw.credential, undefined);
  await assert.rejects(() => store.completePairing({
    projectId: 'project-a', pairingCode: pairing.pairingCode, deviceName: 'Second attempt'
  }), /RUNNER_PAIRING_CODE_USED/);
  await assert.rejects(() => store.completePairing({
    projectId: 'project-b', pairingCode: pairing.pairingCode, deviceName: 'Wrong project'
  }), /RUNNER_PAIRING_CODE_INVALID/);
});

test('Runner authentication refreshes liveness; rotation and revocation invalidate prior credentials', async () => {
  const db = fakeStorage();
  let now = new Date('2026-12-12T10:00:00.000Z');
  const store = createDurableObjectRunnerDeviceStore({ storage: db, now: () => now });
  const pairing = await store.createPairing({ projectId: 'project-a' });
  const paired = await store.completePairing({
    projectId: 'project-a', pairingCode: pairing.pairingCode, deviceName: 'Build host'
  });
  assert.equal(await store.authenticate({ runnerId: paired.device.runnerId, credential: 'wrong-credential' }), null);
  assert.equal((await store.list())[0].lastSeenAt, null);

  now = new Date('2026-12-12T10:01:00.000Z');
  const authenticated = await store.authenticate({
    runnerId: paired.device.runnerId, credential: paired.credential
  });
  assert.equal(authenticated.lastSeenAt, now.toISOString());
  assert.equal((await store.list())[0].lastSeenAt, now.toISOString());

  const rotated = await store.rotateCredential({ runnerId: paired.device.runnerId });
  assert.equal(await store.authenticate({ runnerId: paired.device.runnerId, credential: paired.credential }), null);
  assert.ok(await store.authenticate({ runnerId: paired.device.runnerId, credential: rotated.credential }));

  const revoked = await store.revoke({ runnerId: paired.device.runnerId });
  assert.equal(revoked.status, 'revoked');
  assert.equal(await store.authenticate({ runnerId: paired.device.runnerId, credential: rotated.credential }), null);
  assert.equal((await store.list())[0].status, 'revoked');
});

test('RepairCoordinator persists and exposes the same Runner device store used by authentication', async () => {
  const source = await readFile(new URL('../src/runner/repair-coordinator.mjs', import.meta.url), 'utf8');
  assert.match(source, /import \{ createDurableObjectRunnerDeviceStore \} from '\.\/durable-object-runner-device-store\.mjs'/);
  assert.match(source, /this\.runnerDeviceStore = createDurableObjectRunnerDeviceStore\(\{ storage: ctx\.storage, prefix: 'nyaninja:runner-devices:' \}\)/);
  for (const method of [
    'createRunnerPairing', 'completeRunnerPairing', 'authenticateRunnerDevice',
    'listRunnerDevices', 'rotateRunnerDeviceCredential', 'revokeRunnerDevice'
  ]) {
    assert.match(source, new RegExp('^  ' + method + '\\(', 'm'), method + ' must delegate to the persistent store');
  }
});
