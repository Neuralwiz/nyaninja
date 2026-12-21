import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { parseSie } from '../src/core/finance-sie.mjs';
import { reviewFinanceSources, financeWatchDue, nextFinanceAlarmAt } from '../src/core/finance-review.mjs';
import { FINANCE_SYNTHETIC_SOURCES } from '../src/core/finance-fixtures.mjs';
import { createDurableObjectFinanceStore } from '../src/core/durable-object-finance-store.mjs';
import { createFinanceReviewTool, runProjectFinanceReview } from '../src/tools/finance-review.mjs';
import { ToolRegistry, validateToolArguments } from '../src/core/tool-registry.mjs';

const sha = content => createHash('sha256').update(content).digest('hex');
const sources = () => FINANCE_SYNTHETIC_SOURCES.map(file => ({
  path: file.path, content: file.content, sha256: sha(file.content), kind: file.kind
}));

test('SIE reader keeps exact hundredths and voucher boundaries', () => {
  const parsed = parseSie(FINANCE_SYNTHETIC_SOURCES[0].content);
  assert.equal(parsed.company, 'Exempelbolaget AB');
  assert.equal(parsed.voucherCount, 5);
  assert.equal(parsed.vouchers[0].transactions[0].amount, '2500000');
  assert.throws(() => parseSie('#FLAGGA 0\n#VER A 1 20261102 "x"\n{\n#TRANS 1930 {} 1.005\n}\n'), /AMOUNT/);
});

test('read-only review finds duplicates, imbalance, bank gap and never posts', () => {
  const review = reviewFinanceSources({ sources: sources(), workspaceRevision: 4, reviewedAt: '2026-12-21T12:00:00.000Z' });
  assert.equal(review.mode, 'read_only');
  assert.equal(review.posted, false);
  assert.ok(review.findings.some(item => item.title.includes('Obalanserad')));
  assert.ok(review.findings.some(item => item.title.includes('dubbelbokförd') || item.title.includes('Dubblett')));
  assert.ok(review.findings.some(item => item.title.includes('Bankrad saknas') || item.detail.includes('B4')));
  assert.equal(review.metrics.bankExceptions, 1);
  assert.ok(review.drafts.every(draft => draft.status === 'draft_only'));
  assert.equal(review.specialists.length, 6);
  assert.equal(review.specialists.find(item => item.id === 'client').purpose.includes('Inga mejl'), true);
  assert.match(review.reviewDigest, /^[a-f0-9]{64}$/);
  const stale = sources();
  stale[0].sha256 = 'a'.repeat(64);
  assert.throws(() => reviewFinanceSources({ sources: stale }), /STALE/);
});

test('watch due calculation stays bounded and idle when disabled', () => {
  assert.equal(financeWatchDue({ watch: { enabled: false }, lastReviewedAt: null }), false);
  assert.equal(financeWatchDue({ watch: { enabled: true, intervalMs: 900_000 }, lastReviewedAt: null }), true);
  const next = nextFinanceAlarmAt({ watch: { enabled: true, intervalMs: 900_000 }, lastReviewedAt: '2026-12-21T12:00:00.000Z', now: Date.parse('2026-12-21T12:01:00.000Z') });
  assert.equal(next, Date.parse('2026-12-21T12:15:00.000Z'));
});

test('finance store keeps watch, latest review and bounded history', async () => {
  const rows = new Map();
  const storage = { kv: { get: key => rows.get(key), put: (key, value) => rows.set(key, structuredClone(value)) } };
  const store = createDurableObjectFinanceStore({ storage });
  const review = reviewFinanceSources({ sources: sources(), reviewedAt: '2026-12-21T12:00:00.000Z' });
  await store.setWatch({ enabled: true, now: '2026-12-21T12:00:00.000Z' });
  const saved = await store.saveReview(review);
  assert.equal(saved.watch.enabled, true);
  assert.equal(saved.review.reviewDigest, review.reviewDigest);
  assert.equal(saved.history.length, 1);
});

test('finance_review tool reads complete hashed workspace files', async () => {
  const files = Object.fromEntries(FINANCE_SYNTHETIC_SOURCES.map(file => [file.path, { content: file.content, sha256: sha(file.content), size: file.content.length }]));
  const project = {
    async listWorkspaceFiles() { return Object.entries(files).map(([path, file]) => ({ path, sha256: file.sha256, size: file.size })); },
    async readWorkspaceFile({ path, offset, maxChars }) {
      const file = files[path];
      const content = file.content.slice(offset, offset + maxChars);
      return { path, sha256: file.sha256, size: file.size, content, nextOffset: offset + maxChars < file.content.length ? offset + maxChars : null };
    },
    async getWorkspaceRevision() { return 2; }
  };
  const registry = new ToolRegistry();
  registry.register(createFinanceReviewTool(project));
  assert.equal(registry.listForModel({ capabilities: [] }).length, 0);
  assert.equal(validateToolArguments(registry.get('finance_review').inputSchema, {}).ok, true);
  const review = await runProjectFinanceReview(project);
  assert.equal(review.workspaceRevision, 2);
  assert.ok(review.metrics.findings > 0);
});
