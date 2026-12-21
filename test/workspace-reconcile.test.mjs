import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ToolRegistry, validateToolArguments } from '../src/core/tool-registry.mjs';
import { createWorkspaceReconcileTool } from '../src/tools/workspace-reconcile.mjs';

function fixture(a, b) {
  const files = {};
  function source(path, reference, rows) {
    const content = reference + ';sum;unit\r\n' + rows;
    const sha256 = createHash('sha256').update(content).digest('hex');
    files[path] = { content, sha256 };
    return { path, sha256, delimiter: ';', reference, amount: 'sum', currency: 'unit' };
  }
  const input = { left: source('data/a.txt', 'order', a), right: source('data/b.txt', 'id', b) };
  const registry = new ToolRegistry();
  registry.register(createWorkspaceReconcileTool({ readWorkspaceFile: ({ path }) => files[path] }));
  const tool = registry.get('workspace_reconcile');
  assert.equal(validateToolArguments(tool.inputSchema, input).ok, true);
  return { registry, input, files, run: () => tool.execute(input) };
}

test('discovery respects workspace capability, exact amounts and independent columns', async () => {
  const { registry, run } = fixture('private;9007199254740993,10;SEK\nb;-0.2;SEK',
    'b;-0,20;SEK\nprivate;9007199254740993.1;SEK');
  assert.equal(registry.listForModel({ capabilities: [] }).length, 0);
  assert.equal(registry.listForModel({ capabilities: ['workspace.read'] }).length, 1);
  const out = await run();
  assert.equal(out.candidates, 2);
  assert.equal(out.totals[0].leftHundredths, '900719925474099290');
  assert.ok(!JSON.stringify(out).includes('private'));
});

test('ambiguous and unmatched entries remain unresolved across currencies', async () => {
  const out = await fixture('a;1;USD\na;1;USD\nb;1;USD\nc;1;SEK\nd;1;USD',
    'a;1;USD\nb;1;SEK\nc;2;SEK\ne;1;USD').run();
  assert.equal(out.candidates, 0);
  assert.deepEqual(out.exceptions.map(e => e.reason), ['duplicate_reference', 'currency_mismatch',
    'amount_mismatch', 'missing_right', 'missing_left']);
  assert.deepEqual(out.exceptions[0].left, [2,3]);
  assert.equal(out.totals.length, 2);
});

test('fails closed on stale, incomplete, identical or ambiguous inputs', async () => {
  const f = fixture('a;1;USD', 'a;1;USD');
  const file = f.files[f.input.left.path];
  file.nextOffset = 1;
  await assert.rejects(f.run, /INCOMPLETE/);
  delete file.nextOffset;
  file.content += 'x';
  await assert.rejects(f.run, /STALE/);
  f.input.right = f.input.left;
  await assert.rejects(f.run, /DISTINCT/);
  await assert.rejects(fixture('a;1.005;USD', 'a;1;USD').run, /INVALID_AMOUNT/);
  const bad = fixture('a;1;USD', 'a;1;USD');
  bad.input.left.amount = 'order';
  await assert.rejects(bad.run, /AMBIGUOUS/);
});

test('counts all unresolved groups even when the response is capped', async () => {
  const rows = Array.from({ length: 41 }, (_, i) => i + ';0;SEK').join('\n');
  const result = await fixture(rows, 'z;0;SEK').run();
  assert.equal(result.exceptionCount, 42);
  assert.equal(result.exceptions.length, 40);
  assert.equal(result.truncated, true);
});

test('period analysis groups quoted supplier IDs, preserves currency and supports follow-up', async () => {
  const f = fixture('"a;""b";-10;SEK\n"a;""b";-4;SEK\nz;2;USD', '"a;""b";-19,25;SEK\nz;2;EUR');
  f.input.mode = 'periods';
  const out = await f.run();
  assert.equal(out.groupCount, 3);
  assert.deepEqual(out.changes.map(x => x.observed), ['later_only', 'both', 'earlier_only']);
  assert.equal(out.changes[1].deltaHundredths, '-525');
  assert.deepEqual(out.changes[1].earlierRows, [2,3]);
  assert.ok(!JSON.stringify(out).includes('a;'));
  await assert.rejects(fixture('"bad;1;SEK', 'b;1;SEK').run, /INVALID_QUOTING/);
  const pages = fixture(Array.from({ length: 41 }, (_, i) => i + ';0;SEK').join('\n'), 'z;0;SEK');
  pages.input.offset = (await pages.run()).nextOffset;
  const last = await pages.run();
  assert.equal(last.exceptions.length, 2);
  assert.equal(last.nextOffset, null);
});
