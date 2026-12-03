import test from 'node:test';
import assert from 'node:assert/strict';
import { createArenaAdapter } from '../src/reality/arena-adapter.mjs';
import {
  evaluateAdapterConformance, verifyAdapterConformanceReceipt
} from '../src/core/adapter-conformance.mjs';

const pin = (id, char) => ({ id, sha256: char.repeat(64) });
const trusted = {
  runBinding: { runId: 'conformance-test-run', sourceCommitSha: 'e'.repeat(40) },
  adapterSource: pin('arena-adapter-source-v1', '9'),
  runner: pin('core-test-runner-v1', 'd'),
  evaluator: pin('core-capability-evaluator-v1', 'a'),
  probeSuite: pin('core-adapter-probes-v1', 'b'),
  environment: pin('node22-linux-ci', 'c')
};

function httpFixture() {
  return Object.freeze({
    contract: Object.freeze({
      schema: 'nyaninja/adapter-contract/v1',
      adapterId: 'fixture/http-health',
      version: '1.0.0',
      operations: Object.freeze([
        Object.freeze({ id: 'http.request', method: 'request' }),
        Object.freeze({ id: 'http.observe', method: 'observe' })
      ]),
      capabilities: Object.freeze([
        Object.freeze({ id: 'http.response_observation', status: 'supported' })
      ]),
      limitations: Object.freeze(['In-memory HTTP fixture; no real network is used.'])
    }),
    request: async input => Object.freeze({
      status: input.path === '/health' ? 200 : 404,
      body: input.path === '/health' ? 'ok' : 'missing'
    }),
    observe: response => Object.freeze({ status: response.status, body: response.body })
  });
}

test('Core-owned conformance probes verify arena capabilities and preserve unsupported limits', async () => {
  const adapter = createArenaAdapter();
  const receipt = await evaluateAdapterConformance({
    adapter, ...trusted,
    probes: [
      {
        id: 'arena/snapshot-roundtrip-v1',
        capabilityId: 'runtime.snapshot_restore',
        run: candidate => {
          const world = candidate.createWorld({ seed: 19 });
          const snapshot = candidate.snapshot(world);
          const restored = candidate.restore(snapshot);
          return { sameState: JSON.stringify(restored) === JSON.stringify(world), tick: restored.tick };
        },
        assert: evidence => evidence.sameState === true && evidence.tick === 0
      },
      {
        id: 'arena/deterministic-replay-v1',
        capabilityId: 'runtime.deterministic_replay',
        run: candidate => {
          const initial = candidate.createWorld({ seed: 29 });
          const actions = [{ type: 'wait' }, { type: 'wait' }];
          const first = candidate.runScenario({ initialState: initial, actions });
          const second = candidate.runScenario({ initialState: initial, actions });
          return {
            sameTrace: first.traceDigest === second.traceDigest,
            sameFinalTick: first.finalState.tick === second.finalState.tick,
            ticks: first.finalState.tick
          };
        },
        assert: evidence => evidence.sameTrace === true && evidence.sameFinalTick === true && evidence.ticks === 2
      }
    ]
  });

  assert.equal(receipt.schema, 'nyaninja/adapter-conformance-receipt/v2');
  assert.deepEqual(receipt.probes[0].evidence, { sameState: true, tick: 0 });
  assert.equal(verifyAdapterConformanceReceipt(receipt), true);
  assert.equal(receipt.capabilities.find(x => x.id === 'runtime.snapshot_restore').status, 'conformance_verified');
  assert.equal(receipt.capabilities.find(x => x.id === 'runtime.deterministic_replay').status, 'conformance_verified');
  assert.equal(receipt.capabilities.find(x => x.id === 'runtime.seeded_randomness').status, 'declared');
  assert.equal(receipt.capabilities.find(x => x.id === 'runtime.external_io_recording').status, 'unavailable');
  assert.equal(receipt.capabilities.find(x => x.id === 'runtime.continuous_physics').status, 'unavailable');
  assert.equal(verifyAdapterConformanceReceipt(receipt, {
    adapterId: 'nyaninja/discrete-oil-arena',
    adapterVersion: '1.0.0',
    runnerId: trusted.runner.id,
    runnerSha256: trusted.runner.sha256,
    probeSuiteId: trusted.probeSuite.id,
    environmentId: trusted.environment.id,
    evaluatorId: trusted.evaluator.id,
    evaluatorSha256: trusted.evaluator.sha256,
    runId: trusted.runBinding.runId,
    sourceCommitSha: trusted.runBinding.sourceCommitSha,
    probeSuiteSha256: trusted.probeSuite.sha256,
    environmentDigest: trusted.environment.sha256
  }), true);
});

test('same Core conformance evaluator accepts a different HTTP-shaped adapter contract', async () => {
  const adapter = httpFixture();
  const receipt = await evaluateAdapterConformance({
    adapter, ...trusted,
    probes: [{
      id: 'http/health-response-v1',
      capabilityId: 'http.response_observation',
      run: async candidate => {
        const response = await candidate.request({ path: '/health' });
        return candidate.observe(response);
      },
      assert: evidence => evidence.status === 200 && evidence.body === 'ok'
    }]
  });
  assert.equal(receipt.adapter.id, 'fixture/http-health');
  assert.equal(receipt.capabilities[0].status, 'conformance_verified');
  assert.equal(receipt.capabilities[0].assurance, 'verified');
});

test('adapter claims cannot override Core probe assertions', async () => {
  const adapter = httpFixture();
  const receipt = await evaluateAdapterConformance({
    adapter, ...trusted,
    probes: [{
      id: 'http/false-health-v1',
      capabilityId: 'http.response_observation',
      run: async candidate => ({ adapterSaysPassed: true, observedStatus: (await candidate.request({ path: '/missing' })).status }),
      assert: evidence => evidence.observedStatus === 200
    }]
  });
  assert.equal(receipt.capabilities[0].status, 'conformance_failed');
  assert.equal(receipt.capabilities[0].assurance, 'none');
});

test('probe errors and unsafe evidence downgrade capabilities to inconclusive', async () => {
  const adapter = httpFixture();
  const receipt = await evaluateAdapterConformance({
    adapter, ...trusted,
    probes: [{
      id: 'http/throwing-probe-v1',
      capabilityId: 'http.response_observation',
      run: () => { throw new Error('probe environment unavailable'); },
      assert: () => true
    }]
  });
  assert.equal(receipt.capabilities[0].status, 'inconclusive');
  assert.equal(receipt.probes[0].evidence, null);
  assert.equal(verifyAdapterConformanceReceipt(receipt), true);

  const unsafe = await evaluateAdapterConformance({
    adapter, ...trusted,
    probes: [{
      id: 'http/accessor-evidence-v1',
      capabilityId: 'http.response_observation',
      run: () => {
        const evidence = {};
        Object.defineProperty(evidence, 'status', { enumerable: true, get() { throw new Error('getter must not execute'); } });
        return evidence;
      },
      assert: () => true
    }]
  });
  assert.equal(unsafe.capabilities[0].status, 'inconclusive');
  assert.match(unsafe.probes[0].reason, /ACCESSOR/);

  const unsafeArray = await evaluateAdapterConformance({
    adapter, ...trusted,
    probes: [{
      id: 'http/accessor-array-v1',
      capabilityId: 'http.response_observation',
      run: () => {
        const evidence = [];
        Object.defineProperty(evidence, '0', { enumerable: true, get() { throw new Error('array getter must not execute'); } });
        evidence.length = 1;
        return evidence;
      },
      assert: () => true
    }]
  });
  assert.equal(unsafeArray.capabilities[0].status, 'inconclusive');
  assert.match(unsafeArray.probes[0].reason, /ACCESSOR/);
});

test('conformance receipts are tamper-evident and bind runner, evaluator, suite, environment and run identity', async () => {
  const receipt = await evaluateAdapterConformance({
    adapter: httpFixture(), ...trusted,
    probes: [{
      id: 'http/health-response-v1', capabilityId: 'http.response_observation',
      run: async candidate => candidate.observe(await candidate.request({ path: '/health' })),
      assert: evidence => evidence.status === 200
    }]
  });
  assert.equal(verifyAdapterConformanceReceipt(receipt), true);
  assert.equal(verifyAdapterConformanceReceipt(receipt, { evaluatorSha256: 'd'.repeat(64) }), false);
  assert.equal(verifyAdapterConformanceReceipt(receipt, { runnerSha256: 'f'.repeat(64) }), false);
  assert.equal(verifyAdapterConformanceReceipt(receipt, { sourceCommitSha: 'f'.repeat(40) }), false);
  assert.equal(verifyAdapterConformanceReceipt({ ...receipt, environment: { ...receipt.environment, sha256: 'e'.repeat(64) } }), false);
  assert.equal(verifyAdapterConformanceReceipt({ ...receipt, capabilities: [] }), false);
  const alteredEvidence = { ...receipt, probes: receipt.probes.map(probe => ({ ...probe, evidence: { forged: true } })) };
  assert.equal(verifyAdapterConformanceReceipt(alteredEvidence), false);
});

test('missing conformance probes never upgrade a self-declared capability', async () => {
  const receipt = await evaluateAdapterConformance({
    adapter: httpFixture(), ...trusted, probes: []
  });
  assert.equal(receipt.capabilities[0].declaredStatus, 'supported');
  assert.equal(receipt.capabilities[0].status, 'declared');
  assert.equal(receipt.capabilities[0].assurance, 'none');
  await assert.rejects(
    evaluateAdapterConformance({
      adapter: httpFixture(), ...trusted,
      probes: [{
        id: 'http/undeclared-capability-v1', capabilityId: 'runtime.admin_override',
        run: () => ({}), assert: () => true
      }]
    }),
    /ADAPTER_CONFORMANCE_UNDECLARED_CAPABILITY/
  );
});
