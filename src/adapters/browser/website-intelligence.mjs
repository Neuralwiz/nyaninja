const ACTION_ROLES = new Set(['button', 'clickable', 'menuitem', 'tab', 'switch']);
const FIELD_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'listbox', 'checkbox', 'radio', 'slider', 'spinbutton']);
const clean = (value, max = 120) => String(value ?? '').replaceAll('\n', ' ').replaceAll('\r', ' ').replaceAll('\t', ' ').trim().slice(0, max);
const labelOf = node => clean(node?.name || node?.value || node?.tag || node?.role || '');
const hasAny = (value, terms) => terms.some(term => value.includes(term));

/** Deterministic semantic interpretation of a browser snapshot; page strings remain untrusted data. */
export function buildWebsiteMap(snapshot = {}) {
  const top = Array.isArray(snapshot.nodes) ? snapshot.nodes : [];
  const frames = Array.isArray(snapshot.frames) ? snapshot.frames : [];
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
    .slice(0, 24).map(node => ({ ref: node.ref, role: node.role, label: labelOf(node), inputType: clean(node.inputType, 32), sensitive: node.sensitive === true, disabled: node.disabled === true, offscreen: node.offscreen === true, form: node.form ? { method: clean(node.form.method, 8), search: node.form.search === true, password: node.form.password === true } : null }));
  const links = nodes.filter(node => node.role === 'link' && typeof node.href === 'string' && (node.href.startsWith('https://') || node.href.startsWith('http://')))
    .slice(0, 24).map(node => ({ ref: node.ref, label: labelOf(node), href: node.href, offscreen: node.offscreen === true }));
  const blockers = nodes.filter(node => node.disabled || node.covered || node.sensitive)
    .slice(0, 20).map(node => ({ ref: node.ref, label: labelOf(node), disabled: node.disabled === true, coveredBy: clean(node.covered, 80) || null, sensitive: node.sensitive === true }));
  const text = nodes.map(labelOf).join(' ').toLowerCase();
  const signals = [];
  if (fields.some(field => field.role === 'searchbox' || field.form?.search) || hasAny(text, ['search', 'sök', 'sok', 'find'])) signals.push('search');
  if (fields.some(field => field.sensitive || field.form?.password) || hasAny(text, ['sign in', 'log in', 'login', 'password', 'lösenord'])) signals.push('authentication');
  if (actions.some(action => action.submitsForm) || hasAny(text, ['submit', 'send', 'skicka', 'save', 'spara'])) signals.push('form_submission');
  if (hasAny(text, ['checkout', 'buy', 'purchase', 'payment', 'köp', 'betala', 'varukorg'])) signals.push('commerce');
  return {
    schema: 'nyaninja/website-map/v1',
    page: { title: clean(snapshot.title, 160), url: clean(snapshot.url, 500) },
    structure: { headings },
    affordances: { actions, fields, navigation: links, signals },
    blockers,
    frames: frames.slice(0, 12).map(frame => ({ prefix: clean(frame.prefix, 24), title: clean(frame.title, 100), url: clean(frame.url, 300), nodeCount: Array.isArray(frame.nodes) ? frame.nodes.length : 0 })),
    counts: { elements: nodes.length, actions: actions.length, fields: fields.length, links: links.length, blockers: blockers.length, frames: frames.length }
  };
}
