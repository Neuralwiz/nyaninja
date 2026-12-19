import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWebsiteMap, filterSearchSourcesForIntent, constrainPortalSearchQuery } from '../src/adapters/browser/website-intelligence.mjs';

test('website map turns browser observations into bounded semantic affordances', () => {
  const map = buildWebsiteMap({
    title: 'Account checkout',
    url: 'https://shop.example/checkout?session=private',
    totalNodes: 25,
    nodes: [
      { ref: 'e1', role: 'heading', tag: 'h1', name: 'Checkout' },
      { ref: 'e2', role: 'searchbox', tag: 'input', name: 'Search products', box: [10, 20, 200, 30], form: { search: true, method: 'get' } },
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
  assert.deepEqual(map.coverage, { observedElements: 10, totalElements: 25, truncated: true });
  assert.ok(map.planningHints.includes('page_map_is_truncated_expand_snapshot_before_claiming_form_or_navigation_completeness'));
  assert.deepEqual(map.affordances.fields.find(field => field.label === 'Search products').box, [10, 20, 200, 30]);
  assert.deepEqual(map.structure.headings.map(item => item.text), ['Checkout']);
  assert.deepEqual(map.affordances.signals, ['search', 'authentication', 'form_submission']);
  assert.equal(map.affordances.signalBasis, 'observed_structure_only', 'page intent is not guessed from a fixed language lexicon');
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

test('website map links controls, menus, dialogs and form fields into one semantic page model', () => {
  const map = buildWebsiteMap({ nodes: [
    { ref: 'e1', role: 'button', name: 'Account menu', hasPopup: 'menu', expanded: true, controls: 'account-menu', region: { role: 'navigation', label: 'Main navigation' } },
    { ref: 'e2', role: 'menu', name: 'Account actions', region: { role: 'navigation', label: 'Main navigation' } },
    { ref: 'e3', role: 'menuitem', name: 'Profile', region: { role: 'navigation', label: 'Main navigation' } },
    { ref: 'e4', role: 'dialog', name: 'Confirm changes', tag: 'div' },
    { ref: 'e8', role: 'button', name: 'Confirm', box: [30, 40, 100, 36], region: { role: 'dialog', label: 'Confirm changes' } },
    { ref: 'e5', role: 'textbox', tag: 'input', name: 'Email', required: true, box: [10, 100, 180, 32], form: { ref: 'form0', label: 'Profile details', method: 'post', search: false, password: false } },
    { ref: 'e6', role: 'textbox', tag: 'input', name: 'Personal number', sensitive: true, form: { ref: 'form0', label: 'Profile details', method: 'post', search: false, password: false } },
    { ref: 'e7', role: 'button', name: 'Save profile', submitsForm: true, form: { ref: 'form0', label: 'Profile details', method: 'post', search: false, password: false } }
  ] });
  assert.equal(map.structure.landmarks[0].role, 'navigation');
  assert.equal(map.affordances.menus[0].expanded, true);
  assert.equal(map.affordances.menus[0].controls, 'account-menu');
  assert.equal(map.affordances.dialogs[0].label, 'Confirm changes');
  assert.equal(map.affordances.dialogs.length, 1, 'dialog containers and their child controls must not duplicate one dialog');
  assert.equal(map.affordances.forms.length, 1);
  assert.deepEqual(map.affordances.forms[0].fieldRefs, ['e5', 'e6']);
  assert.deepEqual(map.affordances.forms[0].submitRefs, ['e7']);
  assert.equal(map.affordances.forms[0].requiredCount, 1);
  assert.equal(map.affordances.forms[0].sensitiveCount, 1);
  assert.deepEqual(map.affordances.actions.find(action => action.ref === 'e8').box, [30, 40, 100, 36]);
  assert.ok(map.planningHints.includes('inspect_menu_expansion_and_controlled_region_before_navigation'));
  assert.ok(map.planningHints.includes('inspect_active_dialog_and_its_blocking_effect_before_background_actions'));
  assert.ok(map.planningHints.includes('post_form_submission_requires_owner_approval'));
});

test('website map tolerates empty, malformed and oversized observations', () => {
  assert.deepEqual(buildWebsiteMap({}).counts, { elements: 0, actions: 0, fields: 0, links: 0, blockers: 0, frames: 0, landmarks: 0, menus: 0, forms: 0, dialogs: 0 });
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


test('browser task plan ranks only observed non-sensitive affordances and never authorizes actions', async () => {
  const { buildBrowserTaskPlan } = await import('../src/adapters/browser/website-intelligence.mjs');
  const snapshot = {
    title: 'Account',
    url: 'https://example.com/account?session=secret',
    totalNodes: 9,
    nodes: [
      { ref: 'e1', role: 'link', name: 'Profile settings', href: 'https://example.com/profile' },
      { ref: 'e2', role: 'button', name: 'Save profile', submitsForm: true, form: { ref: 'f1', method: 'post', search: false, password: false } },
      { ref: 'e3', role: 'textbox', tag: 'input', name: 'Display name' },
      { ref: 'e4', role: 'textbox', tag: 'input', name: 'BankID code', sensitive: true },
      { ref: 'e5', role: 'button', name: 'Disabled settings', disabled: true },
      { ref: 'e6', role: 'button', name: 'Consent overlay action', covered: 'Consent dialog' },
      { ref: 'e7', role: 'dialog', name: 'Cookie preferences' },
      { ref: 'e8', role: 'textbox', tag: 'input', name: 'Covered profile field', covered: 'Cookie preferences' },
      { ref: 'e9', role: 'link', name: 'Disabled profile link', href: 'https://example.com/disabled-profile', disabled: true }
    ]
  };
  const plan = buildBrowserTaskPlan(snapshot, 'open profile settings and update display name');
  assert.equal(plan.schema, 'nyaninja/browser-task-plan/v1');
  assert.equal(plan.method, 'literal_label_token_overlap_only');
  assert.equal(plan.authority, 'advisory_only');
  assert.equal(plan.status, 'partial_match');
  assert.equal(plan.candidates[0].ref, 'e1');
  assert.ok(plan.candidates.some(item => item.ref === 'e3' && item.kind === 'field'));
  assert.ok(!plan.candidates.some(item => ['e4', 'e5', 'e6', 'e8', 'e9'].includes(item.ref)), 'sensitive, disabled and covered controls are excluded');
  assert.ok(plan.warnings.includes('active_dialogs_may_block_background_controls'));
  assert.ok(plan.candidates.some(item => item.ref === 'e2' && item.ownerApprovalRequired), 'a matched submit control is marked as approval-gated');
  assert.ok(plan.warnings.includes('consequential_submission_requires_explicit_owner_approval'));
  const submit = buildBrowserTaskPlan(snapshot, 'save profile');
  assert.equal(submit.candidates[0].ref, 'e2');
  assert.equal(submit.candidates[0].ownerApprovalRequired, true);
  assert.ok(submit.warnings.includes('consequential_submission_requires_explicit_owner_approval'));
  assert.equal(buildBrowserTaskPlan(snapshot, 'please help me').status, 'insufficient_goal');
  assert.equal(buildBrowserTaskPlan(snapshot, 'download invoices').status, 'no_matches');
  assert.equal(buildBrowserTaskPlan(snapshot, 'click button').status, 'insufficient_goal', 'generic control roles do not count as semantic matches');
});

test('task planning preserves submission approval for overlapping menu and action', async () => {
  const { buildBrowserTaskPlan } = await import('../src/adapters/browser/website-intelligence.mjs');
  const plan = buildBrowserTaskPlan({ nodes: [
    { ref: 'e1', role: 'button', name: 'Publish report', submitsForm: true, hasPopup: 'menu' }
  ] }, 'publish report');
  assert.equal(plan.candidates.length, 1);
  assert.equal(plan.candidates[0].ownerApprovalRequired, true);
});
test('task planning finds relevant observed controls beyond the compact map limit', async () => {
  const { buildBrowserTaskPlan } = await import('../src/adapters/browser/website-intelligence.mjs');
  const nodes = Array.from({length: 40}, (_, i) => ({ref: 'e'+i, role: 'button', name: 'Other control'}));
  nodes.push({ref:'target', role:'button', name:'Download invoices'});
  const snapshot = {nodes, websiteMap: buildWebsiteMap({nodes})};
  assert.equal(snapshot.websiteMap.affordances.actions.length, 24);
  assert.equal(buildBrowserTaskPlan(snapshot, 'download invoices').candidates[0].ref, 'target');
});
