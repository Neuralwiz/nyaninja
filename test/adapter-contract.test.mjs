import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createArenaAdapter } from '../src/reality/arena-adapter.mjs';
import { validateAdapterDeclaration } from '../src/core/adapter-contract.mjs';

test('arena adapter declares a generic contract and explicit unsupported capabilities', () => {
  const declaration = validateAdapterDeclaration(createArenaAdapter());
  assert.equal(declaration.status, 'declaration_validated');
  assert.equal(declaration.trust, 'unverified_self_declaration');
  assert.equal(declaration.adapterId, 'nyaninja/discrete-oil-arena');
  assert.ok(declaration.operations.some(item => item.id === 'runtime.observe' && item.method === 'observe'));
  assert.equal(declaration.capabilities.find(item => item.id === 'runtime.continuous_physics').status, 'unsupported');
  assert.equal(declaration.capabilities.find(item => item.id === 'runtime.external_io_recording').status, 'unsupported');
  assert.ok(declaration.limitations.some(item => item.includes('toy discrete')));
});

test('declared operations must be own methods, not missing or inherited methods', () => {
  const adapter = {
    contract: { schema: 'nyaninja/adapter-contract/v1', adapterId: 'example/adapter', version: '1.0.0',
      operations: [{ id: 'runtime.observe', method: 'observe' }],
      capabilities: [{ id: 'runtime.observe', status: 'supported' }], limitations: [] },
    observe() { return null; }
  };
  assert.equal(validateAdapterDeclaration(adapter).status, 'declaration_validated');
  assert.throws(() => validateAdapterDeclaration({ ...adapter, observe: undefined }), /ADAPTER_OPERATION_METHOD_MISSING/);
  const inherited = Object.create({ observe() { return null; } });
  inherited.contract = adapter.contract;
  assert.throws(() => validateAdapterDeclaration(inherited), /ADAPTER_CONTRACT_REQUIRED/);
  const accessor = { contract: adapter.contract };
  Object.defineProperty(accessor, 'observe', { get() { throw new Error('UNTRUSTED_GETTER_EXECUTED'); } });
  assert.throws(() => validateAdapterDeclaration(accessor), /ADAPTER_OPERATION_METHOD_MISSING/);
  const accessorContract = { ...adapter.contract };
  Object.defineProperty(accessorContract, 'schema', { get() { throw new Error('UNTRUSTED_CONTRACT_GETTER_EXECUTED'); } });
  assert.throws(() => validateAdapterDeclaration({ ...adapter, contract: accessorContract }), /ADAPTER_CONTRACT_SCHEMA_INVALID/);
});

test('duplicate declarations, unknown fields and unsupported capabilities without reasons fail closed', () => {
  const base = () => ({
    contract: { schema: 'nyaninja/adapter-contract/v1', adapterId: 'example/adapter', version: '1.0.0',
      operations: [{ id: 'runtime.observe', method: 'observe' }],
      capabilities: [{ id: 'runtime.observe', status: 'supported' }], limitations: [] },
    observe() { return null; }
  });
  const duplicate = base();
  duplicate.contract.operations.push({ id: 'runtime.observe', method: 'observeAgain' });
  duplicate.observeAgain = () => null;
  assert.throws(() => validateAdapterDeclaration(duplicate), /ADAPTER_OPERATION_DUPLICATE/);
  const unknown = base();
  unknown.contract.secretPolicyOverride = true;
  assert.throws(() => validateAdapterDeclaration(unknown), /ADAPTER_CONTRACT_UNKNOWN_FIELD/);
  const unsupported = base();
  unsupported.contract.capabilities = [{ id: 'runtime.observe', status: 'unsupported' }];
  assert.throws(() => validateAdapterDeclaration(unsupported), /ADAPTER_UNSUPPORTED_REASON_REQUIRED/);
});

test('adapter and operation identifiers reject malformed namespace separators', () => {
  const base = () => ({
    contract: { schema: 'nyaninja/adapter-contract/v1', adapterId: 'example/adapter', version: '1.0.0',
      operations: [{ id: 'runtime.observe', method: 'observe' }],
      capabilities: [{ id: 'runtime.observe', status: 'supported' }], limitations: [] },
    observe() { return null; }
  });
  const badAdapterId = base();
  badAdapterId.contract.adapterId = 'example//adapter';
  assert.throws(() => validateAdapterDeclaration(badAdapterId), /ADAPTER_ID_INVALID/);
  const badOperationId = base();
  badOperationId.contract.operations[0].id = 'runtime..observe';
  assert.throws(() => validateAdapterDeclaration(badOperationId), /ADAPTER_OPERATION_INVALID/);
});

test('adapter schema is versioned and explicitly disclaims capability attestation', async () => {
  const schema = JSON.parse(await readFile(new URL('../schemas/adapter-contract.schema.json', import.meta.url), 'utf8'));
  assert.equal(schema.properties.schema.const, 'nyaninja/adapter-contract/v1');
  assert.equal(schema.additionalProperties, false);
  assert.match(schema.description, /does not attest capability truth or safety/);
  assert.deepEqual(schema.required, ['schema', 'adapterId', 'version', 'operations', 'capabilities', 'limitations']);
});

test('generic adapter contract has no imports or product/domain-specific dependencies', async () => {
  const source = await readFile(new URL('../src/core/adapter-contract.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /^\s*import\s/m);
  assert.doesNotMatch(source, /deterministic-world|playwright|three\.js|route-segment|oil-arena|playerHealth|bossHealth/i);
});


test('arena adapter smoke fixture executes every declared operation against the deterministic world', () => {
  const adapter = createArenaAdapter();
  const declaration = validateAdapterDeclaration(adapter);
  const expectedMethods = ['createWorld', 'snapshot', 'restore', 'act', 'runScenario', 'observe', 'measure'];
  assert.deepEqual(declaration.operations.map(item => item.method).sort(), [...expectedMethods].sort());

  const initial = adapter.createWorld({ seed: 23 });
  const snapshot = adapter.snapshot(initial);
  const restored = adapter.restore(snapshot);
  assert.deepEqual(restored, initial);

  const advanced = adapter.act(restored, { type: 'wait' });
  assert.equal(advanced.tick, 1);
  const replay = adapter.runScenario({ initialState: advanced, actions: [{ type: 'wait' }] });
  assert.equal(replay.finalState.tick, 2);

  const observation = adapter.observe(replay.finalState);
  const metrics = adapter.measure(replay);
  assert.equal(observation.tick, 2);
  assert.equal(metrics.ticksElapsed, 2);
  assert.equal(metrics.playerSurvived, true);
});
