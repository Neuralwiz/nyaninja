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

export const OBSERVATION_WORKING_SET_SCHEMA = 'nyaninja/observation-working-set/v1';
const WORKSPACE_READ_TOOLS = new Set(['workspace_read_file', 'mission_workspace_read']);
const WORKSPACE_MUTATION_TOOLS = new Set([
  'workspace_write_file', 'workspace_apply_edits', 'workspace_delete_file',
  'workspace_append_file', 'workspace_restore_file', 'workspace_edit_file',
  'product_source_save_patch'
]);
const CHECK_TOOLS = new Set(['terminal_exec', 'project_build', 'run_tests']);
const SHA256 = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{7,64}$/i;
const clip = (value, max = 160) => typeof value === 'string' ? value.trim().slice(0, max) : null;

function observationPath(entry) {
  return clip(entry?.output?.path ?? entry?.input?.path, 240);
}

function observationExcerpt(output) {
  if (typeof output?.content === 'string' && output.content) return output.content.replace(/\s+/g, ' ').trim().slice(0, 180);
  if (Array.isArray(output?.matches) && output.matches.length) {
    return output.matches.slice(0, 3).map(item =>
      [item?.path, item?.line, item?.text].filter(value => value != null && value !== '').join(':')
    ).join(' | ').slice(0, 180);
  }
  return null;
}

function workspaceObservation(entry) {
  if (entry?.kind !== 'tool' || entry.status !== 'ok' || !WORKSPACE_READ_TOOLS.has(entry.name)) return null;
  const output = isRecord(entry.output) ? entry.output : {};
  const path = observationPath(entry);
  if (!path || typeof output.content !== 'string') return null;
  const sha256 = SHA256.test(output.sha256 ?? '') ? output.sha256 : null;
  return {
    kind: 'workspace_file',
    tool: entry.name,
    path,
    receiptId: clip(entry.id, 40),
    sha256,
    version: Number.isSafeInteger(output.version) ? output.version : null,
    offset: Number.isSafeInteger(output.offset) ? output.offset : (Number.isSafeInteger(entry.input?.offset) ? entry.input.offset : 0),
    workspaceRevision: Number.isSafeInteger(output.workspaceRevision) ? output.workspaceRevision : null,
    excerpt: observationExcerpt(output),
    identity: 'ws:' + path + ':' + (sha256 ?? 'unknown') + ':' + (Number.isSafeInteger(output.offset) ? output.offset : 0)
  };
}

function githubObservation(entry) {
  if (entry?.kind !== 'tool' || entry.status !== 'ok' || !SOURCE_TOOLS.has(entry.name)) return null;
  if (!sourceWasRead(entry)) return null;
  const output = isRecord(entry.output) ? entry.output : {};
  const repository = clip(output.repository ?? entry.input?.repository, 201);
  const commitSha = COMMIT.test(output.commitSha ?? '') ? output.commitSha : null;
  const path = observationPath(entry);
  const query = clip(output.query ?? entry.input?.query, 80);
  if (!repository || (!path && !query)) return null;
  const startLine = Number.isSafeInteger(output.startLine) ? output.startLine : (Number.isSafeInteger(entry.input?.startLine) ? entry.input.startLine : null);
  return {
    kind: 'github_source',
    tool: entry.name,
    path: path ?? null,
    query: query ?? null,
    receiptId: clip(entry.id, 40),
    repository,
    commitSha,
    startLine,
    excerpt: observationExcerpt(output),
    identity: 'gh:' + repository + ':' + (commitSha ?? 'unknown') + ':' + (path ?? query) + ':' + (startLine ?? 0)
  };
}

function searchObservation(entry) {
  if (entry?.kind !== 'tool' || entry.status !== 'ok' || entry.name !== 'workspace_search') return null;
  const output = isRecord(entry.output) ? entry.output : {};
  if (!Array.isArray(output.matches) || !output.matches.length) return null;
  const query = clip(entry.input?.query ?? output.query, 160);
  if (!query) return null;
  return {
    kind: 'workspace_search',
    tool: entry.name,
    path: null,
    query,
    receiptId: clip(entry.id, 40),
    workspaceRevision: Number.isSafeInteger(output.workspaceRevision) ? output.workspaceRevision : null,
    excerpt: observationExcerpt(output),
    identity: 'search:' + query + ':' + (clip(entry.input?.pathPrefix, 120) ?? '')
  };
}

function mutatedPaths(entry) {
  if (entry?.kind !== 'tool' || !WORKSPACE_MUTATION_TOOLS.has(entry.name)) return [];
  if (!['ok', 'unknown'].includes(entry.status)) return [];
  const paths = [];
  const single = clip(entry.output?.path ?? entry.input?.path, 240);
  if (single) paths.push(single);
  if (Array.isArray(entry.input?.edits)) {
    for (const edit of entry.input.edits.slice(0, 24)) {
      const path = clip(edit?.path, 240);
      if (path) paths.push(path);
    }
  }
  if (Array.isArray(entry.output?.files)) {
    for (const file of entry.output.files.slice(0, 24)) {
      const path = clip(typeof file === 'string' ? file : file?.path, 240);
      if (path) paths.push(path);
    }
  }
  return [...new Set(paths)];
}

/**
 * Receipt-derived observation working set for the existing Operator loop.
 * Recomputed from the current journal. It is not a memory store, not permission
 * and not proof. Observations become stale when revision, commit or file hash change.
 */
export function composeObservationWorkingSet({
  receipts = [],
  workspaceRevision = null,
  repository = null,
  sourceCommitSha = null
} = {}) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const retained = [];
  const invalidated = [];
  const seen = new Map();
  let repeatedIdenticalReads = 0;
  let lastRepository = clip(repository, 201);
  let lastCommit = COMMIT.test(sourceCommitSha ?? '') ? sourceCommitSha : null;
  const currentRevision = Number.isSafeInteger(workspaceRevision) && workspaceRevision >= 0 ? workspaceRevision : null;
  const latestShaByPath = new Map();
  const mutated = new Map();

  for (const entry of rows) {
    if (entry?.kind === 'tool' && entry.status === 'ok' && entry.name === 'github_diagnose_source' && isRecord(entry.output)) {
      lastRepository = clip(entry.output.repository, 201) ?? lastRepository;
      if (COMMIT.test(entry.output.commitSha ?? '')) lastCommit = entry.output.commitSha;
    }
    const github = githubObservation(entry);
    if (github?.commitSha) {
      lastRepository = github.repository ?? lastRepository;
      lastCommit = github.commitSha;
    }
    if (entry?.kind === 'tool' && entry.status === 'ok' && entry.name === 'product_source_checkout' && isRecord(entry.output)) {
      lastRepository = clip(entry.output.repository ?? entry.input?.repository, 201) ?? lastRepository;
      if (COMMIT.test(entry.output.commitSha ?? '')) lastCommit = entry.output.commitSha;
    }
    const workspace = workspaceObservation(entry);
    if (workspace?.path && workspace.sha256) latestShaByPath.set(workspace.path, workspace.sha256);
    for (const path of mutatedPaths(entry)) mutated.set(path, entry.id ?? true);
  }

  for (const entry of rows) {
    const observation = workspaceObservation(entry) ?? githubObservation(entry) ?? searchObservation(entry);
    if (!observation) continue;
    let staleReason = null;
    if (observation.kind === 'workspace_file') {
      if (currentRevision !== null && observation.workspaceRevision !== null && observation.workspaceRevision !== currentRevision) {
        staleReason = 'workspace_revision_changed';
      } else if (observation.path && mutated.has(observation.path)) {
        staleReason = 'file_mutated';
      } else if (observation.path && observation.sha256 && latestShaByPath.get(observation.path) &&
          latestShaByPath.get(observation.path) !== observation.sha256) {
        staleReason = 'file_hash_changed';
      }
    } else if (observation.kind === 'github_source') {
      if (lastCommit && observation.commitSha && observation.commitSha !== lastCommit) staleReason = 'commit_changed';
      else if (lastRepository && observation.repository && observation.repository !== lastRepository) staleReason = 'repository_changed';
    } else if (observation.kind === 'workspace_search' && currentRevision !== null &&
        observation.workspaceRevision !== null && observation.workspaceRevision !== currentRevision) {
      staleReason = 'workspace_revision_changed';
    }
    if (staleReason) {
      invalidated.push({ ...observation, staleReason });
      continue;
    }
    const prior = seen.get(observation.identity);
    if (prior) {
      repeatedIdenticalReads += 1;
      retained.splice(retained.findIndex(item => item.identity === observation.identity), 1);
    }
    seen.set(observation.identity, observation);
    retained.push(observation);
  }

  const source = composeSourceKnowledgeState(rows);
  const knowledgeGaps = [];
  if (source.applies && !source.sourceRead) knowledgeGaps.push('source_not_read');
  if (source.contradicted) knowledgeGaps.push('source_contradicted');
  const lastWrite = [...rows].reverse().find(entry => entry?.kind === 'tool' && WORKSPACE_MUTATION_TOOLS.has(entry.name) && entry.status === 'ok');
  if (lastWrite) {
    const laterCheck = rows.some(entry => entry?.kind === 'tool' && CHECK_TOOLS.has(entry.name) &&
      typeof entry.seq === 'number' && typeof lastWrite.seq === 'number' ? entry.seq > lastWrite.seq : rows.indexOf(entry) > rows.indexOf(lastWrite));
    if (!laterCheck) knowledgeGaps.push('check_missing_after_write');
  }
  const lastCheck = [...rows].reverse().find(entry => entry?.kind === 'tool' && CHECK_TOOLS.has(entry.name));
  if (lastCheck && (lastCheck.status !== 'ok' || lastCheck.output?.status === 'failed' ||
      (Number.isSafeInteger(lastCheck.output?.exitCode) && lastCheck.output.exitCode !== 0))) {
    knowledgeGaps.push('check_failed');
  }
  if (invalidated.length) knowledgeGaps.push('stale_observations_need_reread');
  const lastCheckout = [...rows].reverse().find(entry =>
    entry?.kind === 'tool' && entry.name === 'product_source_checkout');
  if (lastCheckout && lastCheckout.status === 'ok' && lastCheckout.output?.shallow === true) {
    knowledgeGaps.push('checkout_history_shallow');
  }
  if (lastCheckout && lastCheckout.status === 'ok' && Number.isSafeInteger(lastCheckout.output?.dirtyFiles) &&
      lastCheckout.output.dirtyFiles > 0) {
    knowledgeGaps.push('checkout_dirty_uncommitted');
  }
  const engineeringReads = rows.some(entry => entry?.kind === 'tool' &&
    ['github_inspect_public_source', 'github_inspect_source', 'github_diagnose_source'].includes(entry.name));
  if (engineeringReads && !lastCheckout) knowledgeGaps.push('checkout_missing_for_large_repository');

  return Object.freeze({
    schema: OBSERVATION_WORKING_SET_SCHEMA,
    identity: Object.freeze({
      repository: lastRepository,
      commitSha: lastCommit,
      workspaceRevision: currentRevision
    }),
    retained: Object.freeze(retained.slice(-8).map(item => Object.freeze(item))),
    invalidated: Object.freeze(invalidated.slice(-4).map(item => Object.freeze({
      path: item.path, tool: item.tool, receiptId: item.receiptId, staleReason: item.staleReason
    }))),
    radar: Object.freeze({
      repeatedIdenticalReads,
      retainedCount: retained.length,
      invalidatedCount: invalidated.length
    }),
    knowledgeGaps: Object.freeze([...new Set(knowledgeGaps)].slice(0, 6)),
    authority: Object.freeze({ authorizesTools: false, claimsSuccess: false })
  });
}

export function formatObservationWorkingSet(workingSet) {
  if (!workingSet || workingSet.schema !== OBSERVATION_WORKING_SET_SCHEMA) return null;
  if (!workingSet.retained.length && !workingSet.invalidated.length && !workingSet.knowledgeGaps.length &&
      !workingSet.radar.repeatedIdenticalReads && !workingSet.identity.repository && !workingSet.identity.commitSha &&
      !Number.isSafeInteger(workingSet.identity.workspaceRevision)) {
    return null;
  }
  const identity = [
    workingSet.identity.repository ? 'repository ' + workingSet.identity.repository : null,
    workingSet.identity.commitSha ? 'commit ' + workingSet.identity.commitSha : null,
    Number.isSafeInteger(workingSet.identity.workspaceRevision) ? 'workspace revision ' + workingSet.identity.workspaceRevision : null
  ].filter(Boolean).join(', ') || 'unresolved';
  const retained = workingSet.retained.length
    ? workingSet.retained.map(item =>
      (item.receiptId ?? '?') + ' ' + item.tool + ' ' + (item.path ?? item.query ?? '') +
      (item.sha256 ? ' sha256 ' + item.sha256.slice(0, 12) : '') +
      (item.commitSha ? ' @' + item.commitSha.slice(0, 12) : '') +
      (item.excerpt ? ' :: ' + item.excerpt : '')
    ).join('\n')
    : '(none still valid)';
  const stale = workingSet.invalidated.length
    ? workingSet.invalidated.map(item => (item.path ?? item.tool) + ' (' + item.staleReason + ')').join('; ')
    : 'none';
  const gaps = workingSet.knowledgeGaps.length ? workingSet.knowledgeGaps.join(', ') : 'none';
  return [
    'OBSERVATION WORKING SET (journal-derived; reuse still-valid receipts; not permission and not proof):',
    'Identity: ' + identity + '.',
    'Retained observations:\n' + retained,
    'Invalidated: ' + stale + '.',
    'Knowledge gaps: ' + gaps + '.',
    workingSet.radar.repeatedIdenticalReads
      ? 'Radar: ' + workingSet.radar.repeatedIdenticalReads + ' repeated identical read(s). Reuse the retained receipt instead of reading the same unchanged source again.'
      : 'Radar: no repeated identical source reads in the current working set.',
    'A later mutation, hash change, revision change or commit change invalidates the matching observation. Re-read only then.'
  ].join('\n');
}
