import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserWorldState } from '../src/adapters/browser/browser-world-state.mjs';
const snapshot = { url: 'https://example.com/', nodes: [{ ref: 'e1', role: 'button', name: 'Open' }] };
test('newer observations supersede older tickets', () => {
 const state = new BrowserWorldState();
 const old = state.beginObservation();
 const fresh = state.beginObservation();
 assert.ok(state.observe('active', snapshot, 2, fresh));
 assert.equal(state.observe('active', snapshot, 3, old), null);
});
test('pending observations remain bounded even without successful snapshots', () => {
 const state = new BrowserWorldState({maxTabs: 2});
 const old = state.beginObservation('a');
 state.beginObservation('b'); state.beginObservation('c');
 assert.equal(state.latestTicket.size, 2);
 assert.equal(state.observe('a', snapshot, 1, old), null);
});
test('invalidated observations cannot restore stale state', () => {
 const state = new BrowserWorldState();
 const ticket = state.beginObservation(); state.invalidate();
 assert.equal(state.observe('active', snapshot, 1, ticket), null);
});

test('direct observation supersedes pending snapshots', () => {
 const state = new BrowserWorldState();
 const pending = state.beginObservation();
 assert.ok(state.observe('active', snapshot, 2));
 assert.equal(state.observe('active', snapshot, 3, pending), null);
});
