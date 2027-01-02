import test from 'node:test';
import assert from 'node:assert/strict';

import {
  authorizeOAuthMcpCall,
  filterOAuthMcpTools
} from '../src/runner/mcp-oauth-policy.mjs';

const projectId = 'a'.repeat(32);
const auth = {
  scope: ['mcp:read'],
  props: { projectId }
};

const call = (overrides = {}) =>
  authorizeOAuthMcpCall({
    auth,
    tool: 'nyaninja.workspace.read',
    args: { projectId },
    ...overrides
  });

test('OAuth permits bound project reads', () => {
  assert.equal(call().authorized, true);
});

test('OAuth rejects cross-project access', () => {
  assert.equal(call({
    args: { projectId: 'b'.repeat(32) }
  }).authorized, false);
});

test('OAuth rejects missing scope', () => {
  assert.equal(call({
    auth: { ...auth, scope: [] }
  }).authorized, false);
});

test('OAuth rejects missing project identity', () => {
  assert.equal(call({
    auth: { ...auth, props: {} }
  }).authorized, false);
});

test('Read authorization cannot execute or write', () => {
  for (const tool of [
    'nyaninja.chat',
    'nyaninja.mission.continue',
    'terminal_exec',
    'nyaninja.friction.submit'
  ]) {
    assert.equal(call({ tool }).authorized, false);
  }
});

test('Tool discovery exposes only authorized read tools', () => {
  const tools = filterOAuthMcpTools([
    { name: 'nyaninja.workspace.read' },
    { name: 'nyaninja.chat' }
  ], auth);

  assert.deepEqual(tools, [
    { name: 'nyaninja.workspace.read' }
  ]);
});

test('Tool discovery fails closed without authorization', () => {
  const tools = [{ name: 'nyaninja.workspace.read' }];
  assert.deepEqual(filterOAuthMcpTools(tools), []);
  assert.deepEqual(filterOAuthMcpTools(tools, {
    ...auth, scope: []
  }), []);
  assert.deepEqual(filterOAuthMcpTools(tools, {
    ...auth, props: {}
  }), []);
});

test('Computer observation discovery requires explicit consent', () => {
  const tools = [{ name: 'nyaninja.computer.observe' }];
  assert.deepEqual(filterOAuthMcpTools(tools, auth), []);
  assert.deepEqual(filterOAuthMcpTools(tools, {
    ...auth, props: { projectId, computerObserve: true }
  }), tools);
});

test('Terminal execute requires explicit terminalExecute consent', () => {
  const tools = [{ name: 'nyaninja.terminal.execute' }];
  assert.deepEqual(filterOAuthMcpTools(tools, auth), []);
  const withConsent = { ...auth, props: { ...auth.props, terminalExecute: true } };
  assert.equal(authorizeOAuthMcpCall({
    auth: withConsent, tool: 'nyaninja.terminal.execute', args: { projectId }
  }).authorized, true);
  assert.deepEqual(filterOAuthMcpTools(tools, withConsent), tools);
});

test('Terminal execute denied without the prop even if scope present', () => {
  assert.equal(authorizeOAuthMcpCall({
    auth, tool: 'nyaninja.terminal.execute', args: { projectId }
  }).authorized, false);
});


test('terminal and computer consent do not implicitly authorize browser execution', () => {
  const delegated = { ...auth, props: { projectId, terminalExecute: true, computerObserve: true } };
  const names = ['nyaninja.browser.open', 'nyaninja.browser.observe', 'nyaninja.browser.execute'];
  for (const name of names) {
    assert.equal(call({ auth: delegated, tool: name }).authorized, false);
  }
  assert.deepEqual(filterOAuthMcpTools(names.map(name => ({ name })), delegated), []);
});
