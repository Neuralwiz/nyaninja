import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWebsiteAuditPlan, normalizeWebsiteAuditUrl, summarizeWebsiteAuditPage, websiteAuditOriginMatches } from '../src/adapters/browser/website-audit.mjs';

const snapshot = {
  title: 'Poker home',
  url: 'https://poker.example.com/?session=secret#top',
  nodes: [
    { ref: 'e1', role: 'heading', tag: 'h1', name: 'Welcome' },
    { ref: 'e2', role: 'link', name: 'Tournaments', href: 'https://poker.example.com/tournaments?token=private' },
    { ref: 'e3', role: 'link', name: 'Profile', href: 'https://poker.example.com/account/profile' },
    { ref: 'e4', role: 'link', name: 'Log out', href: 'https://poker.example.com/logout' },
    { ref: 'e5', role: 'link', name: 'Bet', href: 'https://poker.example.com/table/bet' },
    { ref: 'e6', role: 'link', name: 'External', href: 'https://other.example.net/help' },
    { ref: 'e7', role: 'textbox', name: 'Password', sensitive: true }
  ]
};

test('audit URL rejects embedded credentials and strips query and fragment', () => {
  assert.throws(() => normalizeWebsiteAuditUrl('https://user:pass@poker.example.com/table?id=secret#hand'), /BROWSER_ACTION_URL_CREDENTIALS_BLOCKED/);
  assert.equal(normalizeWebsiteAuditUrl('https://poker.example.com/table?id=secret#hand'), 'https://poker.example.com/table');
});

test('audit plan discovers bounded same-origin routes and excludes mutating or external routes', () => {
  const plan = buildWebsiteAuditPlan(snapshot, { maxPages: 4 });
  assert.equal(plan.schema, 'nyaninja/website-audit-plan/v1');
  assert.equal(plan.startUrl, 'https://poker.example.com/');
  assert.deepEqual(plan.candidates.map(item => item.url), [
    'https://poker.example.com/tournaments',
    'https://poker.example.com/account/profile'
  ]);
  assert.equal(plan.excludedLinks, 3);
  assert.match(plan.policy, /no_bets_no_payments/);
});

test('audit plan deduplicates visited links and clamps page budget', () => {
  const plan = buildWebsiteAuditPlan(snapshot, { maxPages: 99, visited: ['https://poker.example.com/tournaments?x=1'] });
  assert.equal(plan.maxPages, 8);
  assert.deepEqual(plan.candidates.map(item => item.url), ['https://poker.example.com/account/profile']);
});

test('audit candidates stay pinned to the owner-supplied origin after redirects', () => {
  const plan = buildWebsiteAuditPlan(snapshot, { maxPages: 5, allowedOrigin: 'https://owner.example.com' });
  assert.equal(plan.candidates.length, 0);
  assert.equal(plan.excludedLinks, 5);
});

test('audit snapshots must remain on the explicitly requested origin', () => {
  assert.equal(websiteAuditOriginMatches({ url: 'https://poker.example.com/table' }, 'https://poker.example.com'), true);
  assert.equal(websiteAuditOriginMatches({ url: 'https://auth.example.net/login' }, 'https://poker.example.com'), false);
  assert.equal(websiteAuditOriginMatches({ url: 'not a URL' }, 'https://poker.example.com'), false);
});

test('page summary reports observed structure without field values', () => {
  const summary = summarizeWebsiteAuditPage(snapshot);
  assert.equal(summary.title, 'Poker home');
  assert.deepEqual(summary.headings, ['Welcome']);
  assert.equal(summary.sensitiveFields, 1);
  assert.equal(summary.hasMainContent, true);
  assert.equal(JSON.stringify(summary).includes('secret'), false);
});
