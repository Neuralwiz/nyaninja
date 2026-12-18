import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolRegistry, toolContractDigest } from '../src/core/tool-registry.mjs';

const definition = overrides => ({
 name: 'read_page',
 description: 'Read the current page',
 risk: 'read',
 capabilities: ['browser.read'],
 effects: ['observe'],
 inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'], additionalProperties: false },
 outputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'], additionalProperties: false },
 execute: async () => ({ title: 'Example' }),
 ...overrides
});

test('tool contract digest is stable and independent of runtime availability', () => {
 const first = toolContractDigest(definition());
 const second = toolContractDigest(definition());
 assert.match(first, /^[a-f0-9]{64}$/);
 assert.equal(first, second);
 assert.equal(first, toolContractDigest(definition({ availability: false })));
 const schemaA = { type: 'object', properties: { alpha: { type: 'string' }, beta: { type: 'integer' } } };
 const schemaB = { properties: { beta: { type: 'integer' }, alpha: { type: 'string' } }, type: 'object' };
 assert.equal(toolContractDigest(definition({ inputSchema: schemaA })), toolContractDigest(definition({ inputSchema: schemaB })));
});

test('tool contract digest changes when executable semantics or schemas change', () => {
 const baseline = toolContractDigest(definition());
 assert.notEqual(baseline, toolContractDigest(definition({ risk: 'write' })));
 assert.notEqual(baseline, toolContractDigest(definition({ version: '2.0.0' })));
 assert.notEqual(baseline, toolContractDigest(definition({
  inputSchema: { type: 'object', required: ['url', 'tabId'] }
 })));
 assert.notEqual(baseline, toolContractDigest(definition({ approvalPolicy: 'always' })));
});

test('registry exposes the exact contract fingerprint to model-facing tool descriptors', () => {
 const registry = new ToolRegistry();
 registry.register(definition());
 const registered = registry.get('read_page');
 const [descriptor] = registry.listForModel();
 assert.equal(descriptor.contractDigest, registered.contractDigest);
 assert.equal(descriptor.contractDigest, toolContractDigest(definition()));
 registry.setAvailability('read_page', false);
 assert.equal(registry.get('read_page').contractDigest, descriptor.contractDigest);
 assert.deepEqual(registry.listForModel(), []);
 assert.equal(registry.listForModel({ includeUnavailable: true })[0].contractDigest, descriptor.contractDigest);
});
