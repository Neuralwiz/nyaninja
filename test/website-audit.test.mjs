import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWebsiteAuditPlan, normalizeWebsiteAuditUrl, summarizeWebsiteAuditPage } from '../src/adapters/browser/website-audit.mjs';

const snapshot = {
  title: 'Poker home',
  url: 'https://poker.example/?session=secret#top',
  nodes: [
    { ref: 'e1', role: 'heading', tag: 'h1', name: 'Welcome' },
    { ref: 'e2', role: 'link', name: 'Tournaments', href: 'https://poker.example/tournaments?token=private' },
    { ref: 'e3', role: 'link', name: 'Profile', href: 'https://poker.example/account/profile' },
    { ref: 'e4', role: 'link', name: 'Log out', href: 'https://poker.example/logout' },
    { ref: 'e5', role: 'link', name: 'Bet', href: 'https://poker.example/table/bet' },
    { ref: 'e6', role: 'link', name: 'External', href: 'https://other.example/help' },
    { ref: 'e7', role: 'textbox', name: 'Password', sensitive: true }
  ]
};

test('audit URL strips credentials, query and fragment while preserving public route', () => {
  assert.equal(normalizeWebsiteAuditUrl('https://poker.example/table?id=secret#hand'), 'https://poker.example/table');
});

test('audit plan discovers bounded same-origin routes and excludes mutating or external routes', () => {
  const plan = buildWebsiteAuditPlan(snapshot, { maxPages: 4 });
  assert.equal(plan.schema, 'nyaninja/website-audit-plan/v1');
  assert.equal(plan.startUrl, 'https://poker.example/');
  assert.deepEqual(plan.candidates.map(item => item.url), [
    'https://poker.example/tournaments',
    'https://poker.example/account/profile'
  ]);
  assert.equal(plan.excludedLinks, 3);
  assert.match(plan.policy, /no_bets_no_payments/);
});

test('audit plan deduplicates visited links and clamps page budget', () => {
  const plan = buildWebsiteAuditPlan(snapshot, { maxPages: 99, visited: ['https://poker.example/tournaments?x=1'] });
  assert.equal(plan.maxPages, 8);
  assert.deepEqual(plan.candidates.map(item => item.url), ['https://poker.example/account/profile']);
});

test('audit candidates stay pinned to the owner-supplied origin after redirects', () => {
  const plan = buildWebsiteAuditPlan(snapshot, { maxPages: 5, allowedOrigin: 'https://owner.example' });
  assert.equal(plan.candidates.length, 0);
  assert.equal(plan.excludedLinks, 5);
});

test('page summary reports observed structure without field values', () => {
  const summary = summarizeWebsiteAuditPage(snapshot);
  assert.equal(summary.title, 'Poker home');
  assert.deepEqual(summary.headings, ['Welcome']);
  assert.equal(summary.sensitiveFields, 1);
  assert.equal(summary.hasMainContent, true);
  assert.equal(JSON.stringify(summary).includes('secret'), false);
});
