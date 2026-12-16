const ACTION_ROLES = new Set(['button', 'clickable', 'menuitem', 'tab', 'switch']);
const FIELD_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'listbox', 'checkbox', 'radio', 'slider', 'spinbutton']);
const clean = (value, max = 120) => String(value ?? '').replaceAll('\n', ' ').replaceAll('\r', ' ').replaceAll('\t', ' ').trim().slice(0, max);
const labelOf = node => clean(node?.name || node?.tag || node?.role || '');
const hasAny = (value, terms) => terms.some(term => value.includes(term));
function safePageUrl(value, max = 500) {
  try {
    const url = new URL(String(value ?? ''));
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    url.username = ''; url.password = ''; url.search = ''; url.hash = '';
    return url.href.slice(0, max);
  } catch { return ''; }
}

/** Deterministic page affordances and conservative planning hints from a bounded browser observation. */
export function buildWebsiteMap(snapshot = {}) {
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
    .slice(0, 24).map(node => ({ ref: node.ref, role: node.role, label: labelOf(node), submitsForm: node.submitsForm === true, disabled: node.disabled === true, offscreen: node.offscreen === true, covered: Boolean(node.covered) }));
  const fields = nodes.filter(node => FIELD_ROLES.has(node.role) || ['input', 'textarea', 'select'].includes(node.tag))
    .slice(0, 24).map(node => ({
      ref: node.ref, role: node.role, label: labelOf(node), inputType: clean(node.inputType, 32),
      sensitive: node.sensitive === true, disabled: node.disabled === true, required: node.required === true, invalid: node.invalid === true,
      ...(Number.isSafeInteger(node.minLength) && node.minLength >= 0 ? { minLength: node.minLength } : {}),
      ...(Number.isSafeInteger(node.maxLength) && node.maxLength >= 0 ? { maxLength: node.maxLength } : {}),
      ...(Array.isArray(node.options) && node.options.length ? { options: node.options.slice(0, 20).map(option => clean(option, 80)) } : {}),
      offscreen: node.offscreen === true, form: node.form ? { method: clean(node.form.method, 8), search: node.form.search === true, password: node.form.password === true } : null
    }));
  const links = nodes.filter(node => node.role === 'link' && typeof node.href === 'string' && (node.href.startsWith('https://') || node.href.startsWith('http://')))
    .slice(0, 24).map(node => ({ ref: node.ref, label: labelOf(node), href: safePageUrl(node.href, 500), offscreen: node.offscreen === true })).filter(node => node.href);
  const blockers = nodes.filter(node => node.disabled || node.covered || node.sensitive)
    .slice(0, 20).map(node => ({ ref: node.ref, label: labelOf(node), disabled: node.disabled === true, coveredBy: clean(node.covered, 80) || null, sensitive: node.sensitive === true }));
  const text = nodes.map(labelOf).join(' ').toLowerCase();
  const signals = [];
  if (fields.some(field => field.role === 'searchbox' || field.form?.search) || hasAny(text, ['search', 'sök', 'sok', 'find'])) signals.push('search');
  if (fields.some(field => field.sensitive || field.form?.password) || hasAny(text, ['sign in', 'log in', 'login', 'password', 'lösenord'])) signals.push('authentication');
  if (actions.some(action => action.submitsForm) || hasAny(text, ['submit', 'send', 'skicka', 'save', 'spara'])) signals.push('form_submission');
  if (hasAny(text, ['checkout', 'buy', 'purchase', 'payment', 'köp', 'betala', 'varukorg'])) signals.push('commerce');
  const planningHints = ['refresh_snapshot_after_navigation_or_material_change'];
  if (blockers.some(item => item.coveredBy || item.disabled)) planningHints.unshift('resolve_overlays_or_disabled_targets_before_interaction');
  if (fields.some(item => item.sensitive)) planningHints.unshift('use_owner_handoff_for_sensitive_input');
  if (fields.some(item => item.required)) planningHints.unshift('complete_required_fields_before_submission');
  if (fields.some(item => item.invalid)) planningHints.unshift('resolve_field_validation_errors_before_submission');
  if (actions.some(item => item.submitsForm)) planningHints.unshift('verify_form_intent_and_require_owner_approval_before_submission');
  if (signals.includes('commerce')) planningHints.unshift('treat_purchase_and_payment_as_consequential');
  return {
    schema: 'nyaninja/website-map/v1',
    page: { title: clean(snapshot?.title, 160), url: safePageUrl(snapshot?.url) },
    structure: { headings },
    affordances: { actions, fields, navigation: links, signals },
    planningHints: [...new Set(planningHints)],
    blockers,
    frames: frames.slice(0, 12).filter(frame => frame && typeof frame === 'object')
      .map(frame => ({ prefix: clean(frame.prefix, 24), title: clean(frame.title, 100), url: safePageUrl(frame.url, 300), nodeCount: Array.isArray(frame.nodes) ? frame.nodes.length : 0 })),
    counts: { elements: nodes.length, actions: actions.length, fields: fields.length, links: links.length, blockers: blockers.length, frames: frames.length }
  };
}


const PORTAL_QUERY = /\\b(login|log in|sign in|signin|logga in|inloggning|inlogg|portal|självskattning|self.?assessment|account access)\\b/i;
const APP_DIRECTORY_QUERY = /\\b(app store|google play|play store|download app|ladda ner app|ios app|android app)\\b/i;
export const isPortalDiscoveryQuery = query => PORTAL_QUERY.test(String(query ?? ''));
export const isAppDirectoryQuery = query => APP_DIRECTORY_QUERY.test(String(query ?? ''));
const APP_DIRECTORY_HOSTS = new Set(['play.google.com', 'apps.apple.com', 'itunes.apple.com']);
const SEARCH_STOP_WORDS = new Set(['the','and','for','with','from','official','website','webbplats','login','logga','in','inloggning','portal','sverige','sweden','how','where','find','hitta','till','på','och','att','mina','min','mitt']);

/** Keep portal-discovery results tied to the requested service; app listings are not login portals. */
export function filterSearchSourcesForIntent(query, sources = []) {
  const list = Array.isArray(sources) ? sources.filter(source => source && typeof source.url === 'string') : [];
  if (!PORTAL_QUERY.test(String(query ?? '')) || APP_DIRECTORY_QUERY.test(String(query ?? ''))) return list;
  const tokens = String(query ?? '').toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g, '')
    .split(/[^a-z0-9]+/).filter(token => token.length >= 3 && !SEARCH_STOP_WORDS.has(token));
  return list.filter(source => {
    let url;
    try { url = new URL(source.url); } catch { return false; }
    if (!['http:', 'https:'].includes(url.protocol)) return false;
    const host = url.hostname.toLowerCase().replace(/^www\\./, '');
    if (APP_DIRECTORY_HOSTS.has(host)) return false;
    if (!tokens.length) return true;
    const haystack = (String(source.title ?? '') + ' ' + host).toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g, '');
    return tokens.some(token => haystack.includes(token));
  });
}
