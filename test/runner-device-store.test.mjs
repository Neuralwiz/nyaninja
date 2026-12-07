import test from 'node:test';
import assert from 'node:assert/strict';
import { createDurableObjectRunnerDeviceStore } from '../src/runner/durable-object-runner-device-store.mjs';

function fakeStorage() {
  let rows = new Map();
  const kv = {
    get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
    put(key, value) { rows.set(key, structuredClone(value)); },
    delete(key) { return rows.delete(key); },
    list({ prefix = '' } = {}) {
      return [...rows.entries()].filter(([key]) => key.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
    }
  };
  return {
    kv,
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    }
  };
}

test('one-time pairing atomically creates a device and consumes the code', async () => {
  const storage = fakeStorage();
  const devices = createDurableObjectRunnerDeviceStore({ storage });
  const pairing = await devices.createPairing({ projectId: 'project-1' });
  const paired = await devices.completePairing({
    projectId: 'project-1', pairingCode: pairing.pairingCode,
    deviceName: 'Linux workstation', platform: 'linux', capabilities: ['source-repair']
  });
  assert.equal(paired.device.status, 'active');
  assert.match(paired.device.runnerId, /^local-[a-f0-9]{24}$/);
  assert.equal(paired.credential.length, 43);
  assert.equal('credentialDigest' in paired.device, false);
  assert.deepEqual(await devices.authenticate({ runnerId: paired.device.runnerId, credential: paired.credential }), paired.device);
  await assert.rejects(() => devices.completePairing({
    projectId: 'project-1', pairingCode: pairing.pairingCode,
    deviceName: 'Second device', platform: 'linux'
  }), /RUNNER_PAIRING_CODE_USED/);
});

test('pairing codes are project-bound, expiring and reject unsupported local capabilities', async () => {
  let clock = new Date('2026-12-07T10:00:00.000Z');
  const devices = createDurableObjectRunnerDeviceStore({ storage: fakeStorage(), now: () => clock });
  const pairing = await devices.createPairing({ projectId: 'project-1', ttlMs: 60_000 });
  await assert.rejects(() => devices.completePairing({
    projectId: 'project-2', pairingCode: pairing.pairingCode,
    deviceName: 'Wrong project', platform: 'linux'
  }), /RUNNER_PAIRING_CODE_INVALID/);
  await assert.rejects(() => devices.completePairing({
    projectId: 'project-1', pairingCode: pairing.pairingCode,
    deviceName: 'Unsupported', platform: 'linux', capabilities: ['terminal-root']
  }), /RUNNER_DEVICE_CAPABILITIES_INVALID/);
  clock = new Date('2026-12-07T10:01:01.000Z');
  await assert.rejects(() => devices.completePairing({
    projectId: 'project-1', pairingCode: pairing.pairingCode,
    deviceName: 'Expired', platform: 'linux'
  }), /RUNNER_PAIRING_CODE_EXPIRED/);
});

test('credential rotation invalidates the old token and revocation immediately disables the device', async () => {
  const devices = createDurableObjectRunnerDeviceStore({ storage: fakeStorage() });
  const pairing = await devices.createPairing({ projectId: 'project-1' });
  const paired = await devices.completePairing({
    projectId: 'project-1', pairingCode: pairing.pairingCode,
    deviceName: 'Linux workstation', platform: 'linux'
  });
  const rotated = await devices.rotateCredential({ runnerId: paired.device.runnerId });
  assert.equal(rotated.device.credentialVersion, 2);
  assert.equal(await devices.authenticate({ runnerId: paired.device.runnerId, credential: paired.credential }), null);
  assert.equal((await devices.authenticate({ runnerId: paired.device.runnerId, credential: rotated.credential })).status, 'active');
  const revoked = await devices.revoke({ runnerId: paired.device.runnerId });
  assert.equal(revoked.status, 'revoked');
  assert.equal(await devices.authenticate({ runnerId: paired.device.runnerId, credential: rotated.credential }), null);
  await assert.rejects(() => devices.rotateCredential({ runnerId: paired.device.runnerId }), /RUNNER_DEVICE_REVOKED/);
  const listed = await devices.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].status, 'revoked');
  assert.equal('credentialDigest' in listed[0], false);
});
