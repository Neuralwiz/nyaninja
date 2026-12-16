import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWebsiteMap, filterSearchSourcesForIntent, constrainPortalSearchQuery } from '../src/adapters/browser/website-intelligence.mjs';

test('website map turns browser observations into bounded semantic affordances', () => {
  const map = buildWebsiteMap({
    title: 'Account checkout',
    url: 'https://shop.example/checkout?session=private',
    nodes: [
      { ref: 'e1', role: 'heading', tag: 'h1', name: 'Checkout' },
      { ref: 'e2', role: 'searchbox', tag: 'input', name: 'Search products', form: { search: true, method: 'get' } },
      { ref: 'e3', role: 'textbox', tag: 'input', inputType: 'password', name: 'Password', sensitive: true, form: { password: true, method: 'post' } },
      { ref: 'e4', role: 'button', name: 'Place order', submitsForm: true },
      { ref: 'e5', role: 'link', name: 'Returns', href: 'https://shop.example/returns' },
      { ref: 'e6', role: 'button', name: 'Continue', covered: 'dialog "Consent"' },
      { ref: 'e7', role: 'button', name: 'Disabled', disabled: true },
      { ref: 'e8', role: 'textbox', tag: 'input', name: 'Full name', required: true, invalid: true, minLength: 2, maxLength: 80 },
      { ref: 'e9', role: 'combobox', tag: 'select', name: 'Country', required: true, options: ['Choose', 'Sweden', 'Norway'] }
    ],
    frames: [{ prefix: 'f123', title: 'Payment provider', url: 'https://pay.example/frame?token=private#top', nodes: [{ ref: 'f123e1', role: 'textbox', name: 'Card number', sensitive: true }] }]
  });
  assert.equal(map.schema, 'nyaninja/website-map/v1');
  assert.deepEqual(map.structure.headings.map(item => item.text), ['Checkout']);
  assert.deepEqual(map.affordances.signals, ['search', 'authentication', 'form_submission', 'commerce']);
  assert.equal(map.affordances.fields.length, 5);
  const nameField = map.affordances.fields.find(field => field.label === 'Full name');
  assert.deepEqual({ required: nameField.required, invalid: nameField.invalid, minLength: nameField.minLength, maxLength: nameField.maxLength }, { required: true, invalid: true, minLength: 2, maxLength: 80 });
  const countryField = map.affordances.fields.find(field => field.label === 'Country');
  assert.deepEqual(countryField.options, ['Choose', 'Sweden', 'Norway']);
  assert.ok(map.planningHints.includes('complete_required_fields_before_submission'));
  assert.ok(map.planningHints.includes('resolve_field_validation_errors_before_submission'));
  assert.equal(map.affordances.navigation[0].href, 'https://shop.example/returns');
  assert.equal(map.blockers.length, 4);
  assert.equal(map.frames[0].nodeCount, 1);
  assert.equal(map.frames[0].url, 'https://pay.example/frame');
  assert.equal(map.counts.elements, 10);
});

test('website map tolerates empty, malformed and oversized observations', () => {
  assert.deepEqual(buildWebsiteMap({}).counts, { elements: 0, actions: 0, fields: 0, links: 0, blockers: 0, frames: 0 });
  const nodes = Array.from({ length: 300 }, (_, index) => ({ ref: 'e' + index, role: 'button', name: 'Action ' + index }));
  const map = buildWebsiteMap({ nodes });
  assert.equal(map.affordances.actions.length, 24);
  assert.equal(map.counts.elements, 300);
});

test('portal discovery filters app directories and unrelated pages, but keeps explicit app-download searches', () => {
  const sources = [
    { title: 'Skills Sverige official website', url: 'https://skillssverige.se/' },
    { title: 'Skills Sverige - Apps on Google Play', url: 'https://play.google.com/store/apps/details?id=se.appbolaget.skills' },
    { title: 'Arbete och karriär - Luleå kommun', url: 'https://www.lulea.se/arbete-karriar' },
    { title: 'Login portal', url: 'https://portal.example.org/login' }
  ];
  const filtered = filterSearchSourcesForIntent('Skills Sverige officiell inloggning självskattning', sources);
  assert.deepEqual(filtered.map(source => source.url), ['https://skillssverige.se/']);
  assert.equal(filterSearchSourcesForIntent('Skills Sverige app Google Play', sources).length, 4);
  assert.equal(filterSearchSourcesForIntent('best Swedish productivity apps', sources).length, 4);
});

test('portal search preserves an explicit service domain and rejects unrelated domains', () => {
  const sources = [
    { title: 'Skills Sverige – logga in', url: 'https://skillssverige.se/logga-in' },
    { title: 'Arbete och karriär – Luleå kommun', url: 'https://www.lulea.se/arbete-karriar' },
    { title: 'Skills Sverige app', url: 'https://play.google.com/store/apps/details?id=skills' },
    { title: 'Login portal', url: 'https://portal.example.org/login' }
  ];
  const query = 'kan du logga in på skillssverige.se och fylla i mina självskattningsfrågor';
  assert.deepEqual(filterSearchSourcesForIntent(query, sources).map(source => source.url), ['https://skillssverige.se/logga-in']);
});

test('portal discovery requires the service identity when no exact domain was supplied', () => {
  const sources = [
    { title: 'Skills Sverige – inloggning', url: 'https://skillssverige.se/login' },
    { title: 'Arbete och karriär – Luleå kommun', url: 'https://www.lulea.se/arbete-karriar' },
    { title: 'Generic login portal', url: 'https://portal.example.org/login' }
  ];
  assert.deepEqual(filterSearchSourcesForIntent('Skills Sverige officiell inloggning självskattning', sources).map(source => source.url), ['https://skillssverige.se/login']);
});

test('portal answer sanitizer preserves useful prose and only retains source-backed URLs', async () => {
  const { sanitizePortalSearchAnswer } = await import('../src/adapters/browser/website-intelligence.mjs');
  const answer = 'Skills Sverige har en officiell webbplats: https://skillssverige.se/login. Felaktig länk: https://lulea.se/arbete.';
  const safe = sanitizePortalSearchAnswer('Skills Sverige logga in', answer, [{ url: 'https://skillssverige.se/' }]);
  assert.match(safe, /Skills Sverige har en officiell webbplats/);
  assert.match(safe, /https:\/\/skillssverige\.se\/login/);
  assert.doesNotMatch(safe, /https:\/\/lulea\.se/);
});

test('model search rewrites cannot discard the owner-supplied service domain', () => {
  const query = constrainPortalSearchQuery('official login portal', 'Logga in på skillssverige.se och fyll i självskattningen');
  assert.match(query, /skillssverige\.se/i);
  assert.match(query, /site:skillssverige\.se/i);
  const corrected = constrainPortalSearchQuery('login site:lulea.se', 'Logga in på skillssverige.se och fyll i självskattningen');
  assert.match(corrected, /site:skillssverige\.se/i);
  assert.doesNotMatch(corrected, /lulea\.se/i);
  assert.deepEqual(filterSearchSourcesForIntent(query, [
    { title: 'Skills Sverige login', url: 'https://skillssverige.se/login' },
    { title: 'Unrelated regional work portal', url: 'https://www.lulea.se/arbete' }
  ]).map(source => source.url), ['https://skillssverige.se/login']);
});

test('portal query constraint does not rewrite ordinary research or explicit app searches', () => {
  assert.equal(constrainPortalSearchQuery('best Swedish games', 'What are the best Swedish games?'), 'best Swedish games');
  assert.equal(constrainPortalSearchQuery('Skills Sverige app Google Play', 'Find the Skills Sverige app on Google Play'), 'Skills Sverige app Google Play');
});
