/**
 * Bounded adaptive observation selection for the existing Operator loop.
 * Deterministic ranking uses the goal, known paths, discovered imports,
 * missing evidence, contradictions and prior failures. It never invents files
 * or treats a familiar filename as an architecture role.
 */
import { receiptRepository, receiptCommitSha } from './receipt-applicability.mjs';
import { composeObservationWorkingSet } from './investigation-target.mjs';
import { composeCausalHypothesisSet } from './causal-hypothesis.mjs';
import { composeObservationBatch, observationBatchRemainsIncomplete } from './observation-batch.mjs';

export const ADAPTIVE_OBSERVATION_SCHEMA = 'nyaninja/adaptive-observation/v1';
const SOURCE_TOOLS = new Set(['github_inspect_public_source', 'github_inspect_source', 'mission_repository_observe']);
const PATH_IN_TEXT = /(?:^|[\s"'`(])((?:[\w.-]+\/)*[\w.-]+\.(?:mjs|cjs|js|jsx|ts|tsx|json|md|css|html))(?:$|[\s"'`).,;:])/g;
const IMPORT_SPEC = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"](\.[^'"]+)['"]/g;
const MAX_CANDIDATES = 8;
const MAX_MANIFEST_SCAN = 200;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clip = (value, max = 240) => typeof value === 'string' ? value.trim().slice(0, max) : null;

function normalizeRepoPath(fromPath, spec) {
  if (typeof spec !== 'string' || !spec.startsWith('.')) return null;
  const base = String(fromPath ?? '').split('/').slice(0, -1);
  for (const part of spec.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!base.length) return null;
      base.pop();
      continue;
    }
    base.push(part);
  }
  const joined = base.join('/');
  if (!joined || joined.includes('..')) return null;
  return joined;
}

function withKnownExtensions(path, manifest) {
  if (!path) return [];
  if (manifest.has(path)) return [path];
  const extras = ['', '.mjs', '.js', '.cjs', '.json', '/index.mjs', '/index.js'];
  return extras.map(suffix => path + suffix).filter(candidate => manifest.has(candidate));
}

export function extractObservedImports(content, fromPath) {
  if (typeof content !== 'string' || !content) return [];
  const found = [];
  for (const match of content.matchAll(IMPORT_SPEC)) {
    const resolved = normalizeRepoPath(fromPath, match[1]);
    if (resolved) found.push(resolved);
    if (found.length >= 24) break;
  }
  return [...new Set(found)];
}

function latestManifestPaths(receipts) {
  const paths = new Set();
  for (const entry of Array.isArray(receipts) ? receipts : []) {
    if (entry?.kind !== 'tool' || entry.status !== 'ok' || !SOURCE_TOOLS.has(entry.name)) continue;
    const files = Array.isArray(entry.output?.files) ? entry.output.files : [];
    for (const file of files.slice(0, MAX_MANIFEST_SCAN)) {
      const path = clip(file?.path, 240);
      if (path) paths.add(path);
    }
    const observed = clip(entry.output?.path, 240);
    if (observed) paths.add(observed);
  }
  return paths;
}

function observedContents(receipts) {
  const rows = [];
  for (const entry of Array.isArray(receipts) ? receipts : []) {
    if (entry?.kind !== 'tool' || entry.status !== 'ok' || !SOURCE_TOOLS.has(entry.name)) continue;
    if (typeof entry.output?.content !== 'string' || typeof entry.output?.path !== 'string') continue;
    rows.push({ path: entry.output.path, content: entry.output.content, commitSha: entry.output.commitSha ?? null });
  }
  return rows;
}

function goalPaths(goal) {
  const found = [];
  const text = String(goal ?? '');
  for (const match of text.matchAll(PATH_IN_TEXT)) {
    found.push(match[1]);
    if (found.length >= 12) break;
  }
  return [...new Set(found)];
}

function relatedTests(path, manifest) {
  if (!path) return [];
  const base = path.split('/').pop()?.replace(/\.[^.]+$/, '') ?? '';
  if (base.length < 3) return [];
  return [...manifest].filter(candidate =>
    /(^|\/)(test|tests|__tests__)\//.test(candidate) && candidate.includes(base)
  ).slice(0, 4);
}

function sourceContextRows(receipts, repository, sourceCommitSha) {
  const rows = (Array.isArray(receipts) ? receipts : []).filter(entry =>
    entry?.kind === 'tool' && SOURCE_TOOLS.has(entry.name));
  const latestRepository = repository ?? rows.map(receiptRepository).filter(Boolean).at(-1) ?? null;
  const latestCommit = sourceCommitSha ?? rows.filter(row => !latestRepository || receiptRepository(row) === latestRepository)
    .map(receiptCommitSha).filter(Boolean).at(-1) ?? null;
  return rows.filter(row => {
    const repo = receiptRepository(row);
    const commit = receiptCommitSha(row);
    return (!latestRepository || repo === latestRepository) &&
      (!latestCommit || commit === latestCommit);
  });
}

function failedObservationKeys(receipts) {
  let failed = [];
  for (const entry of receipts) {
    const path = clip(entry.output?.path ?? entry.input?.path, 240);
    const query = clip(entry.output?.query ?? entry.input?.query, 80);
    // Manifest discovery is a legitimate successful observation, not a failed
    // source read merely because sourceRead is false.
    const manifest = entry.status === 'ok' && entry.output?.knowledgeState === 'manifest_listed' &&
      Array.isArray(entry.output?.files);
    const incomplete = !manifest && (entry.status !== 'ok' || entry.output?.sourceRead === false || entry.output?.status === 'incomplete');
    if (!incomplete) {
      failed = [];
      continue;
    }
    if (path || query) failed.push({ path, query, tool: entry.name });
  }
  return failed;
}

/**
 * Rank the next bounded observations. Already retained identical evidence is
 * reused. After repeated failure, a materially different observation wins.
 */
export function selectAdaptiveObservations({
  goal = '',
  receipts = [],
  repository = null,
  sourceCommitSha = null,
  workspaceRevision = null,
  limit = 4
} = {}) {
  const working = composeObservationWorkingSet({ receipts, workspaceRevision, repository, sourceCommitSha });
  const hypotheses = composeCausalHypothesisSet({ receipts, workspaceRevision, repository, sourceCommitSha });
  const batch = composeObservationBatch({ receipts, repository, commitSha: sourceCommitSha });
  const sourceRows = sourceContextRows(receipts, repository, sourceCommitSha);
  const manifest = latestManifestPaths(sourceRows);
  const retained = new Set((working.retained ?? []).map(item => item.path).filter(Boolean));
  const failed = failedObservationKeys(sourceRows);
  const failedPaths = new Set(failed.map(item => item.path).filter(Boolean));
  const repeatedFailures = failed.length >= 2;
  const candidates = [];

  const consider = (path, reason, score, kind = 'file') => {
    const resolved = clip(path, 240);
    if (!resolved) return;
    if (manifest.size && !manifest.has(resolved) && kind === 'file') return;
    if (retained.has(resolved) && !working.knowledgeGaps.includes('stale_observations_need_reread')) return;
    if (candidates.some(item => item.path === resolved && item.kind === kind)) return;
    candidates.push({ path: resolved, reason, score, kind });
  };

  for (const path of goalPaths(goal)) consider(path, 'named_in_goal', 100);
  for (const row of observedContents(sourceRows)) {
    for (const imported of extractObservedImports(row.content, row.path)) {
      for (const resolved of withKnownExtensions(imported, manifest.size ? manifest : new Set([imported]))) {
        consider(resolved, 'imported_by:' + row.path, 80);
      }
    }
    for (const testPath of relatedTests(row.path, manifest)) consider(testPath, 'related_test:' + row.path, 70);
  }
  if (working.knowledgeGaps.includes('source_contradicted') || working.knowledgeGaps.includes('source_hash_conflict')) {
    for (const item of working.invalidated ?? []) consider(item.path, 'resolve_contradiction', 95);
  }
  for (const gap of batch?.missingEvidence ?? []) {
    if (gap.path) consider(gap.path, 'missing_evidence', 90, 'file');
    else if (gap.query) consider(gap.query, 'missing_query', 85, 'query');
  }
  if (repeatedFailures) {
    const lastFailed = failed.at(-1);
    for (const path of manifest) {
      if (failedPaths.has(path) || retained.has(path)) continue;
      consider(path, 'strategy_change_after_repeated_failure', 60);
      if (candidates.length >= MAX_CANDIDATES) break;
    }
    if (lastFailed?.query) consider(lastFailed.query, 'repeat_failed_query_blocked', 10, 'query');
  }
  if (!candidates.length && manifest.size && retained.size === 0) {
    for (const path of [...manifest].slice(0, 4)) consider(path, 'manifest_seed', 40);
  }

  const ranked = candidates
    .filter(item => !(repeatedFailures && failedPaths.has(item.path) && item.reason !== 'resolve_contradiction'))
    .sort((left, right) => right.score - left.score || left.path.localeCompare(right.path))
    .slice(0, Math.max(1, Math.min(limit, MAX_CANDIDATES)));

  return Object.freeze({
    schema: ADAPTIVE_OBSERVATION_SCHEMA,
    repository: working.identity.repository,
    commitSha: working.identity.commitSha,
    reuse: Object.freeze([...retained].slice(0, 8)),
    next: Object.freeze(ranked.map(item => Object.freeze(item))),
    changeStrategy: repeatedFailures,
    incomplete: observationBatchRemainsIncomplete(batch) || working.knowledgeGaps.includes('source_not_read'),
    hypothesisProbe: hypotheses.nextProbe ?? null,
    authority: Object.freeze({ authorizesTools: false, claimsSuccess: false })
  });
}

export function composeObservationFeedback({
  goal = '',
  receipts = [],
  repository = null,
  sourceCommitSha = null,
  workspaceRevision = null,
  projectId = null,
  missionId = null,
  runId = null
} = {}) {
  const working = composeObservationWorkingSet({ receipts, workspaceRevision, repository, sourceCommitSha });
  const hypotheses = composeCausalHypothesisSet({ receipts, workspaceRevision, repository, sourceCommitSha });
  const batch = composeObservationBatch({ receipts, projectId, missionId, runId, repository, commitSha: sourceCommitSha });
  const selection = selectAdaptiveObservations({ goal, receipts, repository, sourceCommitSha, workspaceRevision });
  const established = (working.retained ?? []).filter(item => item.kind === 'github_source').map(item => ({
    path: item.path, commitSha: item.commitSha, receiptId: item.receiptId, contentSha256: item.contentSha256 ?? null
  }));
  const unknown = [
    ...working.knowledgeGaps,
    ...(batch?.missingEvidence ?? []).map(item => 'incomplete:' + (item.path ?? item.query ?? 'source'))
  ];
  return Object.freeze({
    schema: 'nyaninja/observation-feedback/v1',
    established: Object.freeze(established.slice(0, 8)),
    unknown: Object.freeze([...new Set(unknown)].slice(0, 12)),
    contradictions: Object.freeze((working.invalidated ?? []).filter(item =>
      ['file_hash_changed', 'source_hash_conflict', 'commit_changed'].includes(item.staleReason)
    ).slice(0, 6)),
    hypotheses: Object.freeze((hypotheses.hypotheses ?? []).slice(0, 6).map(item => ({
      id: item.id, status: item.status, claim: item.claim ?? item.statement ?? null
    }))),
    next: selection.next,
    reuse: selection.reuse,
    changeStrategy: selection.changeStrategy,
    batchStatus: batch?.status ?? 'not_run',
    authority: Object.freeze({ authorizesTools: false, claimsSuccess: false, outcomeVerification: 'not_run' })
  });
}

export function formatObservationFeedback(feedback) {
  if (!feedback || feedback.schema !== 'nyaninja/observation-feedback/v1') return null;
  const established = feedback.established.length
    ? feedback.established.map(item => (item.path ?? '?') + (item.contentSha256 ? ' ' + item.contentSha256.slice(0, 12) : '')).join('; ')
    : 'none';
  const next = feedback.next.length
    ? feedback.next.map(item => item.path + ' (' + item.reason + ', score ' + item.score + ')').join('; ')
    : 'none ranked';
  return [
    'OBSERVATION FEEDBACK (deterministic ranking; not permission and not proof):',
    'Established: ' + established + '.',
    'Unknown: ' + (feedback.unknown.length ? feedback.unknown.join(', ') : 'none') + '.',
    'Contradictions: ' + (feedback.contradictions.length ? feedback.contradictions.map(item => (item.path ?? item.tool) + ' (' + item.staleReason + ')').join('; ') : 'none') + '.',
    'Next observations: ' + next + '.',
    feedback.changeStrategy
      ? 'Repeated observation failure: choose a materially different path, query or test. Do not retry the same failed read.'
      : 'Reuse still-valid evidence. Re-read only after a revision or hash change.',
    'More observations are not automatically better. Prefer the smallest batch that can falsify the current unknown.'
  ].join('\n');
}

export function composeObservationEfficiency({ receipts = [], live = null } = {}) {
  const rows = Array.isArray(receipts) ? receipts : [];
  const tools = rows.filter(entry => entry?.kind === 'tool');
  const source = tools.filter(entry => SOURCE_TOOLS.has(entry.name));
  const files = source.map(entry => entry.output?.path ?? entry.input?.path).filter(path => typeof path === 'string');
  const unique = new Set(files);
  const hashes = new Map();
  let conflicts = 0;
  for (const entry of source) {
    const path = entry.output?.path ?? entry.input?.path;
    const sha = entry.output?.commitSha;
    const hash = entry.output?.contentSha256;
    if (!path || !sha || !hash) continue;
    const key = sha + ':' + path;
    if (hashes.has(key) && hashes.get(key) !== hash) conflicts += 1;
    hashes.set(key, hash);
  }
  const timed = rows.filter(entry => entry?.kind === 'tool' || entry?.kind === 'model');
  const started = timed[0]?.startedAt ? Date.parse(timed[0].startedAt) : null;
  const finished = timed.at(-1)?.finishedAt ? Date.parse(timed.at(-1).finishedAt) : null;
  const liveRun = live && typeof live === 'object' ? live : null;
  const metric = (value, measured) => measured
    ? { status: 'measured', value, measured: true }
    : { status: 'not_run', value: null, measured: false };
  return Object.freeze({
    schema: 'nyaninja/observation-efficiency/v1',
    modelRounds: metric(rows.filter(entry => entry?.kind === 'model').length, rows.some(entry => entry?.kind === 'model')),
    toolCalls: metric(tools.length, true),
    uniqueFilesInspected: metric(unique.size, true),
    repeatedFileReads: metric(Math.max(0, files.length - unique.size), true),
    cacheHits: metric(source.filter(entry => entry.output?.cacheHit === true).length, true),
    coalescedReads: metric(source.filter(entry => entry.output?.coalesced === true).length, true),
    incompleteObservations: metric(source.filter(entry => entry.status !== 'ok' || entry.output?.sourceRead === false || entry.output?.status === 'incomplete').length, true),
    hashConflicts: metric(conflicts, true),
    durationMs: metric(Number.isFinite(started) && Number.isFinite(finished) ? Math.max(0, finished - started) : null, Number.isFinite(started) && Number.isFinite(finished)),
    promptSize: metric(liveRun?.promptSize ?? null, Number.isFinite(liveRun?.promptSize)),
    costUsd: metric(liveRun?.costUsd ?? null, Number.isFinite(liveRun?.costUsd)),
    parallelExecution: metric(liveRun?.parallelExecution ?? null, typeof liveRun?.parallelExecution === 'boolean'),
    maxConcurrency: metric(liveRun?.maxConcurrency ?? null, Number.isSafeInteger(liveRun?.maxConcurrency)),
    evidenceQuality: metric(conflicts === 0 && unique.size > 0 ? 'revision_bound' : conflicts ? 'conflict' : 'not_run', true),
    finalAnswerQuality: metric(liveRun?.finalAnswerQuality ?? null, typeof liveRun?.finalAnswerQuality === 'string'),
    liveMeasurement: liveRun ? 'supplied' : 'not_run'
  });
}
