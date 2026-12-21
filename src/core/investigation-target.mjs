const HTTP_METHOD = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/\S*)$/i;
const FILE_EXTENSION = /\.[A-Za-z0-9]{1,8}$/;
const SYMBOL = /^[A-Za-z_$][\w$]{2,79}$/;
const FUNCTION = /^([A-Za-z_$][\w$]{2,79})\s*\(/;
const SOURCE_QUERY = /^[^\u0000-\u001f\u007f]{3,80}$/;
const SOURCE_TOOLS = new Set([
  'github_inspect_public_source',
  'github_inspect_source'
]);

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function queryFromLocator(locator) {
  const value = String(locator ?? '').trim();
  if (!SOURCE_QUERY.test(value)) return null;
  return value;
}

/**
 * Classify an investigation locator before a source tool is chosen.
 * A URL path, HTTP route, file path, symbol and function are different kinds
 * of evidence and must not be treated as interchangeable file names.
 */
export function classifyInvestigationTarget(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return Object.freeze({ kind: 'empty', locator: null, query: null });
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      const locator = url.pathname || '/';
      return Object.freeze({
        kind: 'url',
        locator,
        host: url.host,
        query: queryFromLocator(locator === '/' ? url.host : locator)
      });
    } catch {
      return Object.freeze({ kind: 'url', locator: raw, query: queryFromLocator(raw) });
    }
  }
  const methodRoute = HTTP_METHOD.exec(raw);
  if (methodRoute) {
    return Object.freeze({
      kind: 'http_route',
      locator: methodRoute[2],
      method: methodRoute[1].toUpperCase(),
      query: queryFromLocator(methodRoute[2])
    });
  }
  if (raw.startsWith('/') && FILE_EXTENSION.test(raw) && !/\s/.test(raw)) {
    return Object.freeze({ kind: 'file_path', locator: raw.replace(/^\/+/, ''), query: null });
  }
  if (raw.startsWith('/') && !/\s/.test(raw)) {
    return Object.freeze({ kind: 'http_route', locator: raw, query: queryFromLocator(raw) });
  }
  const fn = FUNCTION.exec(raw);
  if (fn) {
    return Object.freeze({ kind: 'function', locator: fn[1], query: queryFromLocator(fn[1]) });
  }
  if ((raw.includes('/') || FILE_EXTENSION.test(raw)) && !/\s/.test(raw) && !raw.includes('..')) {
    return Object.freeze({ kind: 'file_path', locator: raw, query: fallbackQueryFromPath(raw) });
  }
  if (SYMBOL.test(raw)) {
    return Object.freeze({ kind: 'symbol', locator: raw, query: queryFromLocator(raw) });
  }
  return Object.freeze({ kind: 'unknown', locator: raw, query: queryFromLocator(raw) });
}

export function fallbackQueryFromPath(path) {
  const value = String(path ?? '').trim();
  if (!value) return null;
  const base = value.split('/').filter(Boolean).at(-1) ?? '';
  const stem = base.replace(FILE_EXTENSION, '');
  return queryFromLocator(stem.length >= 3 ? stem : base);
}

/**
 * Rewrite a source-inspect request so a route, URL, symbol or function is
 * searched instead of being opened as a file path.
 */
export function resolveSourceInspectionRequest({ path = null, query = null, prefix = '' } = {}) {
  const classifiedPath = path == null || path === '' ? null : classifyInvestigationTarget(path);
  const classifiedQuery = query == null || query === '' ? null : classifyInvestigationTarget(query);
  if (classifiedQuery && classifiedQuery.kind !== 'file_path' && classifiedQuery.query) {
    return Object.freeze({
      path: null,
      query: classifiedQuery.query,
      prefix,
      targetKind: classifiedQuery.kind,
      rewritten: classifiedQuery.kind !== 'unknown' || classifiedQuery.query !== String(query).trim(),
      original: String(query)
    });
  }
  if (query != null && query !== '') {
    return Object.freeze({
      path: classifiedPath?.kind === 'file_path' ? classifiedPath.locator : null,
      query: String(query),
      prefix,
      targetKind: classifiedPath?.kind ?? 'unknown',
      rewritten: false,
      original: path ?? query
    });
  }
  if (!classifiedPath) {
    return Object.freeze({
      path: null, query: null, prefix, targetKind: 'manifest', rewritten: false, original: null
    });
  }
  if (classifiedPath.kind === 'file_path') {
    return Object.freeze({
      path: classifiedPath.locator,
      query: null,
      prefix,
      targetKind: 'file_path',
      rewritten: classifiedPath.locator !== String(path),
      original: String(path)
    });
  }
  if (classifiedPath.query) {
    return Object.freeze({
      path: null,
      query: classifiedPath.query,
      prefix,
      targetKind: classifiedPath.kind,
      rewritten: true,
      original: String(path)
    });
  }
  return Object.freeze({
    path: String(path),
    query: null,
    prefix,
    targetKind: classifiedPath.kind,
    rewritten: false,
    original: String(path)
  });
}

function receiptFailureCode(entry) {
  const output = entry?.output;
  if (typeof output === 'string' && /^[A-Z0-9_:-]{1,120}$/.test(output)) return output;
  if (isRecord(output)) {
    for (const key of ['failureCode', 'error', 'reason', 'code', 'publicError']) {
      if (typeof output[key] === 'string' && /^[A-Z0-9_:-]{1,120}$/.test(output[key])) return output[key];
    }
  }
  return null;
}

function contentFingerprint(output) {
  if (!isRecord(output)) return null;
  if (typeof output.content === 'string') return output.path + ':' + output.content;
  if (Array.isArray(output.matches)) {
    return output.matches.map(item => (item?.path ?? '') + ':' + (item?.line ?? '') + ':' + (item?.text ?? '')).join('|');
  }
  return null;
}

function sourceWasRead(entry) {
  if (entry?.kind !== 'tool' || entry.status !== 'ok' || !SOURCE_TOOLS.has(entry.name)) return false;
  const output = entry.output;
  if (!isRecord(output)) return false;
  if (output.sourceRead === false) return false;
  if (output.status === 'incomplete') return false;
  if (typeof output.content === 'string' && output.content.length > 0) return true;
  if (Array.isArray(output.matches) && output.matches.length > 0) return true;
  if (entry.name === 'workspace_search' && Array.isArray(output.matches) && output.matches.length > 0) return true;
  return output.sourceRead === true;
}

/**
 * Derive the current source-knowledge state from journal receipts.
 * A failed or incomplete source call is not a successful read.
 */
export function composeSourceKnowledgeState(receipts = []) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const attempts = rows.filter(entry => entry?.kind === 'tool' && SOURCE_TOOLS.has(entry.name));
  const reads = attempts.filter(sourceWasRead);
  const failed = attempts.filter(entry => ['failed', 'blocked', 'unknown'].includes(entry.status) ||
    entry.output?.sourceRead === false || entry.output?.status === 'incomplete');
  const fingerprints = new Map();
  let contradicted = false;
  for (const entry of reads) {
    const key = String(entry.output?.path ?? entry.input?.path ?? entry.output?.query ?? entry.input?.query ?? entry.name);
    const fingerprint = contentFingerprint(entry.output);
    if (!fingerprint) continue;
    const prior = fingerprints.get(key);
    if (prior && prior !== fingerprint) contradicted = true;
    fingerprints.set(key, fingerprint);
  }
  const lastAttempt = attempts.at(-1) ?? null;
  const lastFailure = failed.at(-1) ?? null;
  const alternativeTried = attempts.some(entry =>
    entry.status === 'ok' && (entry.input?.query || entry.output?.alternativeStrategy === 'query' || entry.output?.rewritten === true));
  const rateLimited = failed.some(entry => receiptFailureCode(entry) === 'GITHUB_RATE_LIMITED');
  const sourceRead = reads.length > 0 && !contradicted;
  const applies = attempts.length > 0;
  let knowledgeState = 'not_attempted';
  if (contradicted) knowledgeState = 'contradicted';
  else if (sourceRead) knowledgeState = 'source_read';
  else if (applies) knowledgeState = 'source_not_read';
  const commitSha = [...reads].reverse().map(entry => entry.output?.commitSha).find(value => typeof value === 'string') ?? null;
  return Object.freeze({
    schema: 'nyaninja/source-knowledge-state/v1',
    applies,
    sourceRead,
    contradicted,
    knowledgeState,
    incomplete: applies && (!sourceRead || contradicted),
    attemptCount: attempts.length,
    successfulReads: reads.length,
    failedReads: failed.length,
    lastTool: lastAttempt?.name ?? null,
    lastFailureCode: lastFailure ? receiptFailureCode(lastFailure) : null,
    alternativeTried,
    alternativeAvailable: applies && !sourceRead && !rateLimited,
    rateLimited,
    commitSha,
    caveat: 'A failed or incomplete source call is not evidence that the source was read.'
  });
}

export function formatSourceKnowledgeInstruction(state) {
  if (!state?.applies) return null;
  if (state.contradicted) {
    return 'SOURCE KNOWLEDGE STATE: observations contradict each other. Do not pick a root cause or patch until a later authorized read resolves the contradiction. Classify the result as incomplete.';
  }
  if (state.sourceRead) {
    return 'SOURCE KNOWLEDGE STATE: source was read' +
      (state.commitSha ? ' at commit ' + state.commitSha : '') +
      '. Bind technical conclusions and any proposed patch to that evidence. A tool receipt is not independent outcome verification.';
  }
  return 'SOURCE KNOWLEDGE STATE: the source was not read. A failed or incomplete source call changes the knowledge state and must not be treated as a successful read. ' +
    (state.alternativeAvailable
      ? 'Try one authorized alternative read, such as a content query for a route, symbol or missing path, if it is still within budget. '
      : 'No further unauthenticated retry is authorized. ') +
    'Preserve uncertainty and classify the result as incomplete. Do not invent a root cause or patch.';
}

export function sourceInvestigationFinishGuard(receipts = []) {
  const state = composeSourceKnowledgeState(receipts);
  if (!state.applies || state.sourceRead) return null;
  if (state.alternativeAvailable && !state.alternativeTried) {
    return {
      reason: 'SOURCE_NOT_READ',
      message: 'The requested source has not been read. A failed path read is not source evidence. Search with github_inspect_public_source query for the route, symbol or missing name, then answer only from the resulting receipt. If that alternative also fails, report the result as incomplete.'
    };
  }
  return {
    reason: 'SOURCE_INCOMPLETE',
    message: 'The requested source remains unread or contradicted. Report the exact blocker, preserve uncertainty, and classify the result as incomplete. Do not invent a root cause or patch.'
  };
}

const SOURCE_FACT = /\b(?:root cause|rotorsak|the handler|handler(?:n)?|returns|returnerar|implemented in|implementerad i|the code|koden|because the (?:route|handler|function)|eftersom (?:routen|handlern|funktionen))\b/i;
const ADMITS_GAP = /\b(?:incomplete|ofullständig(?:t)?|not read|was not read|kunde inte läsa|lästes inte|unread|unverified|overifierad|contradict(?:ion|ed)?|motstrid\w*|preserve uncertainty|behåll(?:er)? osäkerheten)\b/i;

export function unsubstantiatedSourceClaim(text, receipts = []) {
  const state = composeSourceKnowledgeState(receipts);
  if (!state.applies) return null;
  const answer = String(text ?? '');
  if (state.contradicted && SOURCE_FACT.test(answer) && !ADMITS_GAP.test(answer)) {
    return 'CONTRADICTED_SOURCE_CLAIM';
  }
  if (!state.sourceRead && SOURCE_FACT.test(answer) && !ADMITS_GAP.test(answer)) {
    return 'UNSUBSTANTIATED_SOURCE_CLAIM';
  }
  return null;
}
