/**
 * A short, human-readable subject for a tool call, shown next to the step in the chat
 * ("Söker: everest höjd", "Läser sv.wikipedia.org/wiki/Mount_Everest", "Skriver src/game.js").
 *
 * Only safe display metadata is read: search queries, page URLs, navigation destinations and project paths.
 * Typed text, form values, selectors, commands, headers and anything credential-like are never
 * used, so a subject cannot leak what the agent typed into a page or ran in a terminal.
 */
const QUERY_TOOLS = new Set(['search_web', 'x_search', 'workspace_search']);
const PATH_TOOL = /^workspace_(?:read|write|edit|delete|append|restore)/;
const MAX_SUBJECT = 96;

function clean(value, max = MAX_SUBJECT) {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text;
}

/** host + path of an http(s) URL without query string, fragment or credentials. */
export function displayUrl(raw, max = MAX_SUBJECT) {
  try {
    const url = new URL(String(raw ?? ''));
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    const path = url.pathname && url.pathname !== '/' ? decodeURIComponent(url.pathname).replace(/\/$/, '') : '';
    return clean(url.hostname.replace(/^www\./, '') + path, max);
  } catch {
    return null;
  }
}

function looksSecret(text) {
  return /(?:password|passwd|secret|token|api[_-]?key|authorization|bearer\s)/i.test(text);
}

export function toolCallSubject(name, args) {
  const tool = String(name ?? '');
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  if (QUERY_TOOLS.has(tool)) {
    const query = clean(args.query ?? args.q, 80);
    return query && !looksSecret(query) ? query : null;
  }
  if (tool === 'browser_act') {
    // A navigation action carries its URL at the top level. Expose only the sanitized
    // destination (host + path); never inspect click targets, typed values or form selections.
    return args.type === 'navigate' ? displayUrl(args.url) : null;
  }
  if (tool === 'browser_act_sequence') {
    const navigation = Array.isArray(args.steps)
      ? [...args.steps].reverse().find(step => step?.type === 'navigate') : null;
    return navigation ? displayUrl(navigation.url) : null;
  }
  if (tool === 'web_read' || tool.startsWith('browser_')) {
    return displayUrl(args.url ?? args.pageUrl ?? args.startUrl);
  }
  if (tool === 'workspace_apply_edits') {
    const edits = Array.isArray(args.edits) ? args.edits : [];
    const first = toolCallSubject('workspace_write_file', { path: edits[0]?.path });
    return first ? (edits.length > 1 ? first + ' +' + (edits.length - 1) : first) : null;
  }
  if (PATH_TOOL.test(tool)) {
    const path = clean(args.path ?? args.filePath, 120);
    return path && /^[\w./@+-][\w ./@+-]*$/.test(path) && !path.includes('..') ? path : null;
  }
  if (tool === 'github_diagnose_source' || tool === 'product_source_checkout' ||
      tool === 'github_writeback_prepare' || tool === 'github_writeback_publish') {
    return clean(args.repository, 80);
  }
  if (tool === 'github_inspect_source' || tool === 'github_inspect_public_source') {
    const repository = clean(args.repository, 80);
    const path = clean(args.path, 80);
    if (repository && path) return clean(repository + ':' + path, MAX_SUBJECT);
    const query = clean(args.query, 40);
    if (repository && query) return clean(repository + ':' + query, MAX_SUBJECT);
    return repository;
  }
  return null;
}
