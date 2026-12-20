import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }', shortCircuit: true };
  return next(specifier, context);
}`));
const { RepairCoordinator } = await import('../src/runner/repair-coordinator.mjs');

function fakeStorage() {
  let rows = new Map();
  const kv = {
    get(key) { return rows.has(key) ? structuredClone(rows.get(key)) : undefined; },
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
    async get(key) { return kv.get(key); },
    async put(key, value) { kv.put(key, value); },
    async delete(key) { return kv.delete(key); },
    async list(options) { return new Map(kv.list(options)); },
    transactionSync(callback) {
      const before = new Map([...rows].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) { rows = before; throw error; }
    }
  };
}

test('a live mission fence check succeeds when the caller omits the clock', async () => {
  const coordinator = new RepairCoordinator({ storage: fakeStorage() }, {
    RUNNER_RECEIPT_SIGNING_KEY: Buffer.alloc(32, 7).toString('base64')
  });
  const claimed = await coordinator.claimMissionRun({
    missionId: 'mission-fence-clock',
    runId: 'chat-run-fence',
    attemptId: 'attempt-fence',
    hostEpoch: 'host-epoch-fence',
    now: Date.now()
  });
  assert.equal(claimed.claimed, true);
  const checked = await coordinator.assertMissionRunFence({
    missionId: 'mission-fence-clock',
    runId: 'chat-run-fence',
    attemptId: 'attempt-fence',
    generation: claimed.generation
  });
  assert.equal(checked.valid, true);
  assert.equal(checked.generation, claimed.generation);
});

test('an explicit stale clock still rejects the mission fence', async () => {
  const coordinator = new RepairCoordinator({ storage: fakeStorage() }, {
    RUNNER_RECEIPT_SIGNING_KEY: Buffer.alloc(32, 7).toString('base64')
  });
  const claimed = await coordinator.claimMissionRun({
    missionId: 'mission-fence-stale',
    runId: 'chat-run-stale',
    attemptId: 'attempt-stale',
    hostEpoch: 'host-epoch-stale',
    now: 1_000
  });
  assert.equal(claimed.claimed, true);
  await assert.rejects(() => coordinator.assertMissionRunFence({
    missionId: 'mission-fence-stale',
    runId: 'chat-run-stale',
    attemptId: 'attempt-stale',
    generation: claimed.generation,
    now: 1_000 + 3 * 60_000
  }), /MISSION_RUN_FENCE_REJECTED/);
});
