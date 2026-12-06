import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
const allow = async () => ({ allowed: true });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function harness({ readDelayMs = 120, failOn = null } = {}) {
  const timeline = [];
  let active = 0, maxActive = 0;
  const registry = new ToolRegistry()
    .register({
      name: 'page_read', description: 'Read one page', risk: 'read', concurrency: 'parallel',
      inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'], additionalProperties: false },
      execute: async ({ url }) => {
        active++; maxActive = Math.max(maxActive, active); timeline.push('start:' + url);
        await sleep(readDelayMs);
        active--; timeline.push('end:' + url);
        if (url === failOn) throw new Error('WEB_FETCH_FAILED');
        return { url, words: url.length };
      }
    })
    .register({
      name: 'note_write', description: 'Write a note', risk: 'write',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
      execute: async ({ text }) => { timeline.push('write:' + text + ':active=' + active); return { saved: text }; }
    });
  return { registry, timeline, stats: () => ({ maxActive }) };
}

test('read tools marked parallel overlap within one step and every call still gets an ordered, verified receipt', async () => {
  const { registry, timeline, stats } = harness();
  const urls = ['https://a.example/', 'https://b.example/', 'https://c.example/', 'https://d.example/'];
  let turn = 0;
  const model = { complete: async ({ messages }) => {
    turn++;
    if (turn === 1) return { kind: 'tool_calls', calls: urls.map((url, index) => ({ id: 'r' + index, name: 'page_read', arguments: { url } })) };
    const outputs = messages.filter(message => message.role === 'tool').map(message => message.toolCallId);
    assert.deepEqual(outputs, ['r0', 'r1', 'r2', 'r3'], 'tool results return to the model in call order');
    return { kind: 'final', text: 'Read four pages.' };
  } };
  const started = Date.now();
  const result = await runAgent({ runId: 'parallel-reads', goal: 'Read four pages', model, registry, authorizeTool: allow, answerPolicy });
  const elapsed = Date.now() - started;
  assert.equal(result.status, 'completed');
  assert.equal(stats().maxActive, 4, 'all four reads were in flight together');
  assert.ok(elapsed < 4 * 120, 'four 120 ms reads finished in ' + elapsed + ' ms, i.e. not one after another');
  const reads = result.receipts.filter(receipt => receipt.kind === 'tool' && receipt.name === 'page_read');
  assert.deepEqual(reads.map(receipt => receipt.input.url), urls);
  assert.ok(reads.every(receipt => receipt.status === 'ok'));
  assert.equal(await result.journal.verify(), true);
  assert.equal(timeline.filter(entry => entry.startsWith('start:')).length, 4);
});

test('a write in the same step waits for every in-flight read, and one failed read does not affect the others', async () => {
  const { registry, timeline } = harness({ failOn: 'https://b.example/' });
  let turn = 0;
  const model = { complete: async () => ++turn === 1
    ? { kind: 'tool_calls', calls: [
        { id: 'r1', name: 'page_read', arguments: { url: 'https://a.example/' } },
        { id: 'r2', name: 'page_read', arguments: { url: 'https://b.example/' } },
        { id: 'w1', name: 'note_write', arguments: { text: 'summary' } },
        { id: 'r3', name: 'page_read', arguments: { url: 'https://c.example/' } }
      ] }
    : { kind: 'final', text: 'Done.' } };
  const result = await runAgent({ runId: 'parallel-then-write', goal: 'Read and write', model, registry, authorizeTool: allow, answerPolicy });
  assert.equal(result.status, 'completed');
  const writeIndex = timeline.findIndex(entry => entry.startsWith('write:'));
  assert.equal(timeline[writeIndex], 'write:summary:active=0', 'no read was still running when the write executed');
  assert.ok(timeline.indexOf('end:https://a.example/') < writeIndex && timeline.indexOf('end:https://b.example/') < writeIndex);
  assert.ok(timeline.indexOf('start:https://c.example/') > writeIndex, 'a read after the write starts only after it');
  const byUrl = Object.fromEntries(result.receipts.filter(receipt => receipt.name === 'page_read').map(receipt => [receipt.input.url, receipt.status]));
  assert.deepEqual(byUrl, { 'https://a.example/': 'ok', 'https://b.example/': 'failed', 'https://c.example/': 'ok' });
  assert.equal(await result.journal.verify(), true);
});

test('only read tools may declare parallel execution', () => {
  assert.throws(() => new ToolRegistry().register({ name: 'risky', description: 'x', risk: 'write', concurrency: 'parallel', execute: async () => ({}) }), /TOOL_CONCURRENCY_REQUIRES_READ_RISK/);
  assert.throws(() => new ToolRegistry().register({ name: 'odd', description: 'x', risk: 'read', concurrency: 'turbo', execute: async () => ({}) }), /TOOL_CONCURRENCY_INVALID/);
  assert.equal(new ToolRegistry().register({ name: 'plain', description: 'x', risk: 'read', execute: async () => ({}) }).get('plain').concurrency, 'serial');
});

test('owner cancellation during parallel reads settles every in-flight read as cancelled', async () => {
  const controller = new AbortController();
  const registry = new ToolRegistry().register({
    name: 'slow_read', description: 'Slow read', risk: 'read', concurrency: 'parallel',
    inputSchema: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'], additionalProperties: false },
    execute: async (args, { signal }) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
  });
  const model = { complete: async () => ({ kind: 'tool_calls', calls: [1, 2, 3].map(n => ({ id: 's' + n, name: 'slow_read', arguments: { n } })) }) };
  setTimeout(() => controller.abort(), 40);
  const result = await runAgent({ runId: 'parallel-cancel', goal: 'Read slowly', model, registry, authorizeTool: allow, answerPolicy, signal: controller.signal });
  assert.equal(result.status, 'cancelled');
  const statuses = result.receipts.filter(receipt => receipt.name === 'slow_read').map(receipt => receipt.status);
  assert.deepEqual(statuses, ['cancelled', 'cancelled', 'cancelled'], 'no read is left without a terminal receipt');
  assert.equal(await result.journal.verify(), true);
});
