import test from 'node:test';
import assert from 'node:assert/strict';
import { displayUrl, toolCallSubject } from '../src/core/tool-subject.mjs';
import { projectChatActivityFromEvents } from '../src/runner/worker-api.mjs';

test('a tool step names what it works on: the query, the page or the file', () => {
  assert.equal(toolCallSubject('search_web', { query: '  mount   everest höjd ' }), 'mount everest höjd');
  assert.equal(toolCallSubject('web_read', { url: 'https://www.sv.wikipedia.org/wiki/Mount_Everest?utm=1#Höjd' }), 'sv.wikipedia.org/wiki/Mount_Everest');
  assert.equal(toolCallSubject('browser_read', { url: 'https://news.ycombinator.com/' }), 'news.ycombinator.com');
  assert.equal(toolCallSubject('browser_act', { type: 'navigate', url: 'https://docs.example.com/guides/start?token=private#top' }), 'docs.example.com/guides/start');
  assert.equal(toolCallSubject('browser_act_sequence', { steps: [{ type: 'click', ref: 'e12' }, { type: 'navigate', url: 'https://example.com/next' }] }), 'example.com/next');
  assert.equal(toolCallSubject('workspace_write_file', { path: 'src/game.js', content: 'secret' }), 'src/game.js');
  assert.equal(toolCallSubject('github_inspect_public_source', { repository: 'Neuralwiz/nyaninja', path: 'src/core/agent-loop.mjs' }), 'Neuralwiz/nyaninja:src/core/agent-loop.mjs');
  assert.equal(toolCallSubject('github_inspect_public_source', { repository: 'Neuralwiz/nyaninja', query: "pathname === '/health'" }), "Neuralwiz/nyaninja:pathname === '/health'");
  assert.equal(toolCallSubject('github_diagnose_source', { repository: 'Neuralwiz/nyaninja' }), 'Neuralwiz/nyaninja');
  assert.equal(toolCallSubject('project_build', { anything: 1 }), null);
});

test('a subject never carries typed text, credentials, commands or unsafe URLs', () => {
  assert.equal(toolCallSubject('browser_act', { type: 'type', text: 'hunter2', ref: 'e12' }), null);
  assert.equal(toolCallSubject('browser_act_sequence', { steps: [{ type: 'type', text: 'secret form value', ref: 'e12' }] }), null);
  assert.equal(toolCallSubject('browser_act', { type: 'navigate', url: 'javascript:alert(1)' }), null);
  assert.equal(toolCallSubject('browser_act', { type: 'click', ref: 'e12', url: 'https://spoofed.example/' }), null);
  assert.equal(toolCallSubject('terminal_exec', { command: 'export API_KEY=abc && npm test' }), null);
  assert.equal(toolCallSubject('search_web', { query: 'my password is hunter2' }), null);
  assert.equal(toolCallSubject('web_read', { url: 'https://user:pass@example.com/private' }), 'example.com/private');
  assert.equal(toolCallSubject('web_read', { url: 'javascript:alert(1)' }), null);
  assert.equal(toolCallSubject('workspace_read_file', { path: '../../etc/passwd' }), null);
  assert.equal(toolCallSubject('search_web', 'not an object'), null);
  assert.equal(displayUrl('https://example.com/' + 'a'.repeat(300)).length, 96);
});

test('the saved step list keeps the subject so a reloaded chat reads the same as the live one', () => {
  const activity = projectChatActivityFromEvents([{
    eventId: 'e1', type: 'mission.agent_activity', occurredAt: '2026-12-06T20:00:00.000Z',
    payload: { items: [{ index: 0, activityType: 'agent.tool_started', label: 'Läser en webbsida', tone: 'working',
      details: { toolName: 'web_read', subject: 'sv.wikipedia.org/wiki/Mount_Everest' } }] }
  }]);
  assert.equal(activity[0].kind, 'agent.tool_started');
  assert.equal(activity[0].details.toolName, 'web_read');
  assert.equal(activity[0].details.subject, 'sv.wikipedia.org/wiki/Mount_Everest');
});
