const ACTION_ROLES = new Set(['button', 'clickable', 'menuitem', 'tab', 'switch']);
const FIELD_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'listbox', 'checkbox', 'radio', 'slider', 'spinbutton']);
const clean = (value, max = 120) => String(value ?? '').replaceAll('\n', ' ').replaceAll('\r', ' ').replaceAll('\t', ' ').trim().slice(0, max);
const labelOf = node => clean(node?.name || node?.tag || node?.role || '');
const boxOf = node => Array.isArray(node?.box) && node.box.length === 4 && node.box.every(Number.isFinite)
  ? node.box.map(value => Math.round(value)) : null;
function safePageUrl(value, max = 500) {
  try {
    const url = new URL(String(value ?? ''));
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    url.username = ''; url.password = ''; url.search = ''; url.hash = '';
    return url.href.slice(0, max);
  } catch { return ''; }
}

/** Deterministic page affordances and conservative planning hints from a bounded browser observation. */
export function buildWebsiteMap(snapshot = {}, { affordanceLimit = 24 } = {}) {
  const limit = Math.max(24, Math.min(512, Number.isSafeInteger(affordanceLimit) ? affordanceLimit : 24));
  const top = Array.isArray(snapshot?.nodes) ? snapshot.nodes : [];
  const frames = Array.isArray(snapshot?.frames) ? snapshot.frames : [];
  const all = [...top, ...frames.flatMap(frame => Array.isArray(frame?.nodes) ? frame.nodes : [])];
  const seen = new Set();
  const nodes = all.filter(node => {
    if (!node || typeof node !== 'object' || typeof node.ref !== 'string' || seen.has(node.ref)) return false;
    seen.add(node.ref); return true;
  });
  const headings = nodes.filter(node => node.role === 'heading' || ['h1', 'h2', 'h3'].includes(String(node.tag ?? '').toLowerCase()))
    .slice(0, 12).map(node => ({ level: /^h[1-6]$/i.test(node.tag ?? '') ? Number(node.tag[1]) : null, text: labelOf(node), ref: node.ref }));
  const actions = nodes.filter(node => ACTION_ROLES.has(node.role) || node.submitsForm === true)
    .slice(0, limit).map(node => ({
      ref: node.ref, role: node.role, label: labelOf(node), box: boxOf(node), submitsForm: node.submitsForm === true,
      disabled: node.disabled === true, expanded: typeof node.expanded === 'boolean' ? node.expanded : null,
      hasPopup: clean(node.hasPopup, 24) || null, controls: clean(node.controls, 100) || null,
      selected: node.selected === true, current: clean(node.current, 24) || null,
      region: node.region && typeof node.region === 'object' ? { role: clean(node.region.role, 32), label: clean(node.region.label, 80) || null } : null,
      offscreen: node.offscreen === true, covered: Boolean(node.covered)
    }));
  const fields = nodes.filter(node => FIELD_ROLES.has(node.role) || ['input', 'textarea', 'select'].includes(node.tag))
    .slice(0, limit).map(node => ({
      ref: node.ref, role: node.role, label: labelOf(node), box: boxOf(node), inputType: clean(node.inputType, 32),
      sensitive: node.sensitive === true, disabled: node.disabled === true, covered: Boolean(node.covered), required: node.required === true, invalid: node.invalid === true,
      ...(Number.isSafeInteger(node.minLength) && node.minLength >= 0 ? { minLength: node.minLength } : {}),
      ...(Number.isSafeInteger(node.maxLength) && node.maxLength >= 0 ? { maxLength: node.maxLength } : {}),
      ...(Array.isArray(node.options) && node.options.length ? { options: node.options.slice(0, 20).map(option => clean(option, 80)) } : {}),
      offscreen: node.offscreen === true, form: node.form ? {
        ref: clean(node.form.ref, 48), label: clean(node.form.label, 80) || null,
        method: clean(node.form.method, 8), search: node.form.search === true, password: node.form.password === true
      } : null
    }));
  const links = nodes.filter(node => node.role === 'link' && typeof node.href === 'string' && (node.href.startsWith('https://') || node.href.startsWith('http://')))
    .slice(0, limit).map(node => ({ ref: node.ref, label: labelOf(node), href: safePageUrl(node.href, 500), disabled: node.disabled === true, covered: Boolean(node.covered), offscreen: node.offscreen === true })).filter(node => node.href);
  const blockers = nodes.filter(node => node.disabled || node.covered || node.sensitive)
    .slice(0, 20).map(node => ({ ref: node.ref, label: labelOf(node), disabled: node.disabled === true, coveredBy: clean(node.covered, 80) || null, sensitive: node.sensitive === true }));
  const landmarks = [...new Map(nodes.filter(node => node.region?.role)
    .map(node => [node.region.role + ':' + (node.region.label || ''), { role: clean(node.region.role, 32), label: clean(node.region.label, 80) || null }])).values()].slice(0, 16);
  const menus = nodes.filter(node => ['menu', 'menubar', 'menuitem'].includes(node.role) || node.hasPopup)
    .slice(0, 20).map(node => ({
      ref: node.ref, role: node.role, label: labelOf(node), hasPopup: clean(node.hasPopup, 24) || null,
      expanded: typeof node.expanded === 'boolean' ? node.expanded : null,
      controls: clean(node.controls, 100) || null, region: node.region?.role || null,
      disabled: node.disabled === true, covered: Boolean(node.covered), offscreen: node.offscreen === true
    }));
  const dialogGroups = new Map();
  for (const node of nodes) {
    const direct = ['dialog', 'alertdialog'].includes(node.role) || String(node.tag || '').toLowerCase() === 'dialog';
    const inDialog = node.region?.role === 'dialog';
    if (!direct && !inDialog) continue;
    const label = direct ? labelOf(node) : clean(node.region?.label, 80);
    const key = label || node.ref;
    if (!dialogGroups.has(key)) dialogGroups.set(key, {
      ref: direct ? node.ref : null, role: direct ? node.role : 'dialog',
      label: label || 'Unnamed dialog', box: boxOf(node), offscreen: node.offscreen === true, covered: Boolean(node.covered)
    });
  }
  const dialogs = [...dialogGroups.values()].slice(0, 12);
  const formGroups = new Map();
  for (const node of nodes) {
    if (!node.form?.ref) continue;
    let group = formGroups.get(node.form.ref);
    if (!group) {
      group = { ref: clean(node.form.ref, 48), label: clean(node.form.label, 80) || null, method: clean(node.form.method, 8), search: node.form.search === true, password: node.form.password === true, fieldRefs: [], submitRefs: [], requiredCount: 0, invalidCount: 0, sensitiveCount: 0 };
      formGroups.set(node.form.ref, group);
    }
    if (FIELD_ROLES.has(node.role) || ['input', 'textarea', 'select'].includes(node.tag)) {
      group.fieldRefs.push(node.ref);
      if (node.required) group.requiredCount++;
      if (node.invalid) group.invalidCount++;
      if (node.sensitive) group.sensitiveCount++;
    }
    if (node.submitsForm) group.submitRefs.push(node.ref);
  }
  const forms = [...formGroups.values()].slice(0, 12).map(group => ({
    ...group, fieldRefs: group.fieldRefs.slice(0, 24), submitRefs: group.submitRefs.slice(0, 8)
  }));
  // These are observed structural affordances, not guesses derived from English/Swedish labels.
  // The model receives the actual headings, labels, forms and screenshot separately and infers page intent.
  const signals = [];
  if (fields.some(field => field.role === 'searchbox' || field.form?.search)) signals.push('search');
  if (fields.some(field => field.sensitive || field.form?.password)) signals.push('authentication');
  if (actions.some(action => action.submitsForm)) signals.push('form_submission');
  const planningHints = ['refresh_snapshot_after_navigation_or_material_change'];
  if (blockers.some(item => item.coveredBy || item.disabled)) planningHints.unshift('resolve_overlays_or_disabled_targets_before_interaction');
  if (fields.some(item => item.sensitive)) planningHints.unshift('use_owner_handoff_for_sensitive_input');
  if (fields.some(item => item.required)) planningHints.unshift('complete_required_fields_before_submission');
  if (fields.some(item => item.invalid)) planningHints.unshift('resolve_field_validation_errors_before_submission');
  if (actions.some(item => item.submitsForm)) planningHints.unshift('verify_form_intent_and_require_owner_approval_before_submission');
  if (Number.isSafeInteger(snapshot?.totalNodes) && snapshot.totalNodes > nodes.length) planningHints.unshift('page_map_is_truncated_expand_snapshot_before_claiming_form_or_navigation_completeness');
  if (menus.some(menu => menu.hasPopup || menu.expanded === true)) planningHints.unshift('inspect_menu_expansion_and_controlled_region_before_navigation');
  if (dialogs.length) planningHints.unshift('inspect_active_dialog_and_its_blocking_effect_before_background_actions');
  if (forms.some(form => form.invalidCount > 0)) planningHints.unshift('resolve_invalid_fields_in_their_own_form_before_submission');
  if (forms.some(form => form.submitRefs.length > 0 && form.method === 'post' && !form.password && !form.search)) {
    planningHints.unshift('post_form_submission_requires_owner_approval');
  }
  return {
    schema: 'nyaninja/website-map/v1',
    page: { title: clean(snapshot?.title, 160), url: safePageUrl(snapshot?.url) },
    coverage: { observedElements: nodes.length, totalElements: Number.isSafeInteger(snapshot?.totalNodes) ? snapshot.totalNodes : nodes.length, truncated: Number.isSafeInteger(snapshot?.totalNodes) && snapshot.totalNodes > nodes.length },
    structure: { headings, landmarks },
    affordances: { actions, fields, navigation: links, menus, forms, dialogs, signals, signalBasis: 'observed_structure_only' },
    planningHints: [...new Set(planningHints)],
    blockers,
    frames: frames.slice(0, 12).filter(frame => frame && typeof frame === 'object')
      .map(frame => ({ prefix: clean(frame.prefix, 24), title: clean(frame.title, 100), url: safePageUrl(frame.url, 300), nodeCount: Array.isArray(frame.nodes) ? frame.nodes.length : 0 })),
    counts: { elements: nodes.length, actions: actions.length, fields: fields.length, links: links.length, blockers: blockers.length, frames: frames.length, landmarks: landmarks.length, menus: menus.length, forms: forms.length, dialogs: dialogs.length }
  };
}


const PORTAL_QUERY = /\b(login|log in|sign in|signin|logga in|inloggning|inlogg|portal|självskattning|self.?assessment|account access)\b/i;
const APP_DIRECTORY_QUERY = /\b(app store|google play|play store|download app|ladda ner app|ios app|android app)\b/i;
const APP_DIRECTORY_HOSTS = new Set(['play.google.com', 'apps.apple.com', 'itunes.apple.com']);
const SEARCH_STOP_WORDS = new Set([
  'the','and','for','with','from','official','officiell','officiella','website','webbplats','site','login','logga','loggar','inloggning','inlogg','portal',
  'how','where','find','hitta','till','pa','och','att','mina','min','mitt','kan','du','fylla','fyll',
  'fragor','fraga','jag','om','det','behovs','behövs','självskattning','sjalvskattning','sjalvskattningsfragor','self','assessment','questions',
  'question','fill','out','complete','my','me','please','could','would','need','to','a','an','is','on','at','in'
]);
const normalizeSearchText = value => String(value ?? '').toLowerCase().normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const hostFromHint = value => {
  try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : 'https://' + value).hostname.toLowerCase().replace(/^www\./, ''); }
  catch { return ''; }
};
function portalDomainHints(query) {
  return [...String(query ?? '').matchAll(/(?:https?:\/\/)?(?:www\.)?((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})(?:\/[^\s]*)?/gi)]
    .map(match => hostFromHint(match[1])).filter(Boolean);
}
function portalIdentityTokens(query) {
  const withoutDomains = String(query ?? '').replace(/(?:https?:\/\/)?(?:www\.)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s]*)?/gi, ' ');
  return normalizeSearchText(withoutDomains).split(/\s+/)
    .filter(token => token.length >= 3 && !SEARCH_STOP_WORDS.has(token) && !token.startsWith('sjalvskattning') && !token.startsWith('inlogg'));
}
export const isPortalDiscoveryQuery = query => PORTAL_QUERY.test(String(query ?? ''));
export const isAppDirectoryQuery = query => APP_DIRECTORY_QUERY.test(String(query ?? ''));

/** Keep the original owner goal as a hard constraint when the model reformulates a portal search. */
export function constrainPortalSearchQuery(query, ownerGoal = '') {
  const proposed = String(query ?? '').trim();
  const goal = String(ownerGoal ?? '').trim();
  if (!isPortalDiscoveryQuery(goal) || isAppDirectoryQuery(goal)) return proposed.slice(0, 400);
  const domains = portalDomainHints(goal);
  const identity = portalIdentityTokens(goal);
  // Remove model-suggested domains first: only an exact domain supplied by the owner may constrain this search.
  const ownerScopedProposal = domains.length
    ? proposed.replace(/(?:https?:\/\/)?(?:www\.)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s]*)?/gi, ' ').trim()
    : proposed;
  const normalizedProposed = normalizeSearchText(ownerScopedProposal);
  const missingIdentity = identity.filter(token => !normalizedProposed.includes(token));
  const suffix = (domains.length ? ' site:' + domains[0] : '') +
    (missingIdentity.length ? ' ' + missingIdentity.join(' ') : '');
  if (ownerScopedProposal.length + suffix.length <= 400) return (ownerScopedProposal + suffix).trim();
  return (ownerScopedProposal.slice(0, Math.max(0, 399 - suffix.length)) + suffix).trim().slice(0, 400);
}
/**
 * Return only plausible first-party candidates for portal discovery.
 * A search result is never itself proof that a domain is official: callers must inspect it.
 */
export function rankSearchSourcesForIntent(query, sources = []) {
  const list = Array.isArray(sources) ? sources.filter(source => source && typeof source.url === 'string') : [];
  if (!isPortalDiscoveryQuery(query) || isAppDirectoryQuery(query)) return list.slice(0, 12);
  const domainHints = portalDomainHints(query);
  const identityTokens = portalIdentityTokens(query);
  const ranked = [];
  for (let index = 0; index < list.length; index++) {
    const source = list[index];
    let url;
    try { url = new URL(source.url); } catch { continue; }
    if (!['http:', 'https:'].includes(url.protocol)) continue;
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (APP_DIRECTORY_HOSTS.has(host)) continue;
    if (domainHints.length && !domainHints.some(domain => host === domain || host.endsWith('.' + domain))) continue;
    const title = normalizeSearchText(source.title);
    const searchable = normalizeSearchText(title + ' ' + host);
    const matchedTokens = identityTokens.filter(token => searchable.includes(token));
    if (identityTokens.length && matchedTokens.length !== identityTokens.length) continue;
    const score = (domainHints.length ? 100 : 0) + matchedTokens.length * 10 +
      (title.includes(identityTokens.join(' ')) && identityTokens.length ? 8 : 0) +
      (host.split('.').length <= 3 ? 2 : 0);
    ranked.push({ source: { title: String(source.title || source.url).slice(0, 180), url: url.href }, score, index });
  }
  ranked.sort((a, b) => b.score - a.score || a.index - b.index);
  const seen = new Set();
  return ranked.filter(item => {
    const key = item.source.url.replace(/#.*$/, '');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 8).map(item => item.source);
}

/** Compatibility name retained for existing callers and tests. */
export function filterSearchSourcesForIntent(query, sources = []) {
  return rankSearchSourcesForIntent(query, sources);
}

/** Keep only URLs backed by the returned search-source set without discarding useful prose. */
export function sanitizePortalSearchAnswer(query, answer, sources = []) {
  const text = String(answer ?? '');
  if (!isPortalDiscoveryQuery(query) || isAppDirectoryQuery(query)) return text;
  const allowedHosts = new Set((Array.isArray(sources) ? sources : []).map(source => {
    try { return new URL(source.url).hostname.toLowerCase(); } catch { return ''; }
  }).filter(Boolean));
  return text.replace(/https?:\/\/[^\s<>"']+/gi, candidate => {
    const clean = candidate.replace(/[),.;!?]+$/, '');
    try {
      const host = new URL(clean).hostname.toLowerCase();
      return [...allowedHosts].some(allowed => host === allowed || host.endsWith('.' + allowed)) ? candidate : '[URL utelämnad: ej matchande sökresultat]';
    } catch { return '[URL utelämnad: ogiltig adress]'; }
  });
}


const TASK_STOP_WORDS = new Set([
  'the','and','for','with','from','please','could','would','should','want','need','help','find','open','go','click','visit',
  'can','you','me','my','to','a','an','is','on','at','in','of','it','this','that','then','next',
  'button','link','field','form','menu','tab','page','website','site','element','control','input','textbox','searchbox',
  'och','att','kan','du','mig','min','mitt','mina','till','på','pa','i','en','ett','den','det','de','som','för','med',
  'hitta','öppna','oppna','gå','ga','till','besök','besok','klicka','visa','leta','efter','vill','behöver','behover','ska','sedan','sen'
]);

function taskGoalTokens(value) {
  return [...new Set(normalizeSearchText(value).split(/\s+/)
    .filter(token => token.length >= 3 && !TASK_STOP_WORDS.has(token)))].slice(0, 24);
}

/**
 * Rank observed page affordances against the owner's current task.
 * This is transparent lexical evidence only: it never guesses intent, authorizes or executes actions.
 */
export function buildBrowserTaskPlan(snapshot = {}, goal = '') {
  const tokens = taskGoalTokens(goal);
  const hasRawObservation = Array.isArray(snapshot?.nodes) || Array.isArray(snapshot?.frames);
  const map = hasRawObservation ? buildWebsiteMap(snapshot, { affordanceLimit: 512 })
    : snapshot?.websiteMap?.schema === 'nyaninja/website-map/v1' ? snapshot.websiteMap : buildWebsiteMap(snapshot);
  const empty = {
    schema: 'nyaninja/browser-task-plan/v1',
    status: tokens.length ? 'no_matches' : 'insufficient_goal',
    method: 'literal_label_token_overlap_only',
    authority: 'advisory_only',
    goalTermCount: tokens.length,
    candidateCount: 0,
    candidates: [],
    warnings: []
  };
  if (!tokens.length) return empty;

  const candidates = [];
  const add = (kind, item, extra = {}) => {
    const searchable = normalizeSearchText([
      item.label, item.href ? (() => { try { return new URL(item.href).pathname; } catch { return ''; } })() : '',
      extra.formLabel
    ].filter(Boolean).join(' '));
    const matches = tokens.filter(token => searchable.split(/\s+/).includes(token));
    if (!matches.length) return;
    const score = matches.length / tokens.length;
    candidates.push({
      kind, ref: item.ref, role: item.role ?? null,
      label: clean(item.label, 120), score: Number(score.toFixed(3)),
      matchedTermCount: matches.length,
      disabled: item.disabled === true,
      offscreen: item.offscreen === true,
      ownerApprovalRequired: extra.ownerApprovalRequired === true,
      ...(extra.reason ? { reason: extra.reason } : {})
    });
  };

  for (const action of map.affordances?.actions ?? []) {
    if (action.disabled || action.covered) continue;
    add('action', action, {
      ownerApprovalRequired: action.submitsForm === true,
      reason: action.submitsForm ? 'form_submission_requires_owner_approval' : undefined
    });
  }
  for (const link of map.affordances?.navigation ?? []) {
    if (link.disabled || link.covered) continue;
    add('navigation', { ...link, role: 'link' });
  }
  for (const field of map.affordances?.fields ?? []) {
    if (field.sensitive || field.disabled || field.covered) continue;
    add('field', field, { formLabel: field.form?.label });
  }
  for (const menu of map.affordances?.menus ?? []) {
    if (menu.disabled || menu.covered) continue;
    if (menu.role === 'menuitem' || menu.hasPopup) {
      const action = (map.affordances?.actions ?? []).find(item => item.ref === menu.ref);
      if (action) continue; // The action representation carries submission policy.
      add('menu', menu);
    }
  }

  candidates.sort((a, b) => b.score - a.score || b.matchedTermCount - a.matchedTermCount ||
    ({ navigation: 0, menu: 1, field: 2, action: 3 }[a.kind] - ({ navigation: 0, menu: 1, field: 2, action: 3 }[b.kind])) ||
    String(a.ref).localeCompare(String(b.ref)));

  const warnings = [];
  if (map.coverage?.truncated) warnings.push('page_observation_is_truncated_refresh_or_expand_before_claiming_completeness');
  if (map.affordances?.dialogs?.length) warnings.push('active_dialogs_may_block_background_controls');
  if ((map.affordances?.fields ?? []).some(field => field.sensitive)) warnings.push('sensitive_fields_exist_use_owner_handoff_never_type_credentials');
  if ((map.affordances?.forms ?? []).some(form => form.invalidCount > 0)) warnings.push('observed_form_contains_invalid_fields');
  if (candidates.some(candidate => candidate.ownerApprovalRequired)) warnings.push('consequential_submission_requires_explicit_owner_approval');

  const ranked = candidates.slice(0, 8);
  return {
    ...empty,
    status: ranked.length ? (ranked[0].score >= 0.6 ? 'matched' : 'partial_match') : 'no_matches',
    candidateCount: ranked.length,
    candidates: ranked,
    warnings
  };
}
