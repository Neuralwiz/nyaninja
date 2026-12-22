import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { canonicalJson } from '../core/journal.mjs';
import { recordPrediction, resolvePrediction, PREDICTION_SCHEMA } from './prediction-calibration.mjs';

export const INVESTIGATION_RESULT_SCHEMA = 'nyaninja/investigation-result/v1';
const HASH = /^[a-f0-9]{64}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(typeof value === 'string' ? value : canonicalJson(value)).digest('hex');
const fail = code => { throw new Error(code); };

const ROUTE = /\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]*)/i;
const URL_RE = /https?:\/\/[^\s]+/i;
const SYMBOL = /\b(?:class|function|handler|symbol)\s+([A-Za-z_][A-Za-z0-9_]{2,80})\b/i;
const NAMED_SYMBOL = /\b([A-Za-z_][A-Za-z0-9_]{2,80})\s+(?:class|function|handler|symbol)\b/;
const FIND_SYMBOL = /\bFind(?:\s+the)?\s+(?:(?:class|function|handler|symbol)\s+)?([A-Za-z_][A-Za-z0-9_]{2,80})\b/;
const FIND_KEYWORDS = new Set(['class', 'function', 'handler', 'symbol']);
const LIST_BOUND = 100;

export function identifyInvestigationObject(goal) {
  if (typeof goal !== 'string' || !goal.trim() || goal.length > 4000) fail('INVESTIGATION_GOAL_INVALID');
  const text = goal.trim();
  const url = text.match(URL_RE)?.[0] ?? null;
  const route = text.match(ROUTE);
  const found = text.match(FIND_SYMBOL)?.[1] ?? null;
  const symbol = (found && !FIND_KEYWORDS.has(found.toLowerCase()) ? found : null)
    ?? text.match(SYMBOL)?.[1]
    ?? text.match(NAMED_SYMBOL)?.[1]
    ?? null;
  if (url) {
    let path = '/';
    try { path = new URL(url).pathname || '/'; } catch { path = '/'; }
    return Object.freeze({
      kind: 'web_page', method: 'GET', locator: path, liveUrl: url.replace(/[),.;]+$/, ''),
      query: "pathname === '" + path + "'"
    });
  }
  if (route) {
    return Object.freeze({
      kind: 'http_route', method: route[1].toUpperCase(), locator: route[2], liveUrl: null,
      query: "pathname === '" + route[2] + "'"
    });
  }
  if (symbol) {
    return Object.freeze({
      kind: 'source_symbol', method: null, locator: symbol, liveUrl: null, query: symbol
    });
  }
  fail('INVESTIGATION_OBJECT_UNIDENTIFIED');
}

function safeJoin(root, requested) {
  const cleaned = String(requested ?? '').replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0') || cleaned.split(/[\\/]/).includes('..')) {
    throw new Error('INVESTIGATION_PATH_DENIED');
  }
  const absolute = resolve(root, cleaned);
  const base = resolve(root);
  if (absolute !== base && !absolute.startsWith(base + sep)) throw new Error('INVESTIGATION_PATH_DENIED');
  return absolute;
}

async function readWorkspaceText(readFile, path) {
  let offset = 0;
  let content = '';
  for (let page = 0; page < 32; page += 1) {
    const row = await readFile({ path, offset, maxChars: 24000 });
    if (!row || typeof row.content !== 'string') throw new Error('SOURCE_READ_FAILED');
    content += row.content;
    if (row.nextOffset == null) return { path: row.path ?? path, content, digest: digest(content) };
    if (!Number.isSafeInteger(row.nextOffset) || row.nextOffset <= offset) throw new Error('SOURCE_READ_FAILED');
    offset = row.nextOffset;
  }
  throw new Error('SOURCE_READ_FAILED');
}

/**
 * Read-only observer over the existing project workspace store.
 * This is not a second filesystem and never writes.
 */
export function createWorkspaceSourceObserver({ listFiles, readFile } = {}) {
  if (typeof listFiles !== 'function' || typeof readFile !== 'function') {
    fail('INVESTIGATION_WORKSPACE_OBSERVER_INVALID');
  }

  async function walk(prefix = '') {
    const rows = await listFiles();
    const files = (Array.isArray(rows) ? rows : [])
      .map(row => typeof row === 'string' ? row : row?.path)
      .filter(path => typeof path === 'string' && path && !path.includes('..') &&
        (!prefix || path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : prefix + '/')))
      .sort();
    return files;
  }

  return Object.freeze({
    async read(path) {
      const cleaned = String(path ?? '').replace(/^\/+/, '');
      if (!cleaned || cleaned.includes('\0') || cleaned.split(/[\\/]/).includes('..')) {
        throw new Error('INVESTIGATION_PATH_DENIED');
      }
      return readWorkspaceText(readFile, cleaned);
    },
    async list(prefix = 'src/') {
      return boundedListing(prefix, await walk(prefix));
    },
    async search(query, prefix = 'src/') {
      if (typeof query !== 'string' || query.trim().length < 3) throw new Error('INVESTIGATION_QUERY_INVALID');
      const found = await collectSearchMatches({
        files: await walk(prefix),
        query,
        readContent: async path => (await readWorkspaceText(readFile, path)).content
      });
      return { ...found, prefix };
    }
  });
}

export function createLocalSourceObserver({ root } = {}) {
  if (typeof root !== 'string' || !root.trim()) fail('INVESTIGATION_ROOT_REQUIRED');
  const base = resolve(root);

  async function walk(prefix = '') {
    const start = prefix ? safeJoin(base, prefix) : base;
    const files = [];
    async function visit(dir) {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'artifacts') continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) await visit(full);
        else if (entry.isFile()) files.push(relative(base, full).split(sep).join('/'));
      }
    }
    const info = await stat(start).catch(() => null);
    if (!info) return [];
    if (info.isFile()) return [relative(base, start).split(sep).join('/')];
    await visit(start);
    return files.sort();
  }

  return Object.freeze({
    async read(path) {
      const absolute = safeJoin(base, path);
      const content = await readFile(absolute, 'utf8');
      return { path: relative(base, absolute).split(sep).join('/'), content, digest: digest(content) };
    },
    async list(prefix = 'src/') {
      return boundedListing(prefix, await walk(prefix));
    },
    async search(query, prefix = 'src/') {
      if (typeof query !== 'string' || query.trim().length < 3) throw new Error('INVESTIGATION_QUERY_INVALID');
      const found = await collectSearchMatches({
        files: await walk(prefix),
        query,
        readContent: path => readFile(safeJoin(base, path), 'utf8')
      });
      return { ...found, prefix };
    }
  });
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isCommentLine(line) {
  return /^\s*(?:\/\/|\/\*|\*)/.test(line);
}

export function lineDefinesInvestigatedSymbol(line, query) {
  if (typeof line !== 'string' || typeof query !== 'string' || query.trim().length < 3) return false;
  const escaped = escapeRegExp(query);
  if (new RegExp('(?:class|function|const|let|var)\\s+' + escaped + '\\b').test(line)) return true;
  if (isCommentLine(line)) return false;
  return new RegExp('\\bname:\\s*[\'"]' + escaped + '[\'"]').test(line);
}

function boundedListing(prefix, files) {
  const listed = files.slice(0, LIST_BOUND);
  return {
    prefix,
    files: listed,
    fileCount: files.length,
    truncated: files.length > listed.length,
    digest: digest(listed)
  };
}

async function collectSearchMatches({ files, query, readContent }) {
  const needle = query.toLowerCase();
  const matches = [];
  let scannedFiles = 0;
  for (const path of files) {
    if (!/\.(?:mjs|js|ts|json|md)$/.test(path)) continue;
    let content = '';
    try { content = await readContent(path); } catch { continue; }
    scannedFiles += 1;
    const lines = content.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      if (!lines[index].toLowerCase().includes(needle)) continue;
      const textLine = lines[index].trim().slice(0, 240);
      matches.push({
        path,
        line: index + 1,
        text: textLine,
        definition: lineDefinesInvestigatedSymbol(lines[index], query)
      });
    }
  }
  matches.sort((left, right) => Number(right.definition) - Number(left.definition) ||
    left.path.localeCompare(right.path) || left.line - right.line);
  const ranked = matches.slice(0, 12);
  return { query, scannedFiles, matches: ranked, digest: digest(ranked) };
}

async function journalTool(journal, name, status, input, output) {
  return journal.append({ kind: 'tool', name, status, input, output });
}

// This observer proves simple static declarations and conjunctive route
// guards. A method elsewhere in the file is not evidence for this locator.
async function matchImplementsObject(observer, match, object) {
  if (!match?.path || !Number.isSafeInteger(match.line) || match.line < 1) return false;
  try {
    const file = await observer.read(match.path);
    const line = file.content.split(/\r?\n/)[match.line - 1]?.trim();
    if (!line || line.slice(0, 240) !== match.text) return false;
    if (object.kind === 'source_symbol') {
      const declaration = line.match(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:class|function|const|let|var)\s+([\w$]+)/);
      if (declaration?.[1] === object.locator) return true;
      if (isCommentLine(line)) return false;
      return new RegExp('\\bname:\\s*[\'"]' + escapeRegExp(object.locator) + '[\'"]').test(line);
    }
    const condition = line.match(/^(?:else\s+)?if\s*\(([^()]*)\)/)?.[1];
    if (!condition || condition.includes('||')) return false;
    const clauses = condition.split('&&').map(part => part.trim());
    const matches = (property, value) => clauses.some(clause => {
      const equality = clause.match(/^(?:[\w$]+\.)*(pathname|method)\s*===\s*(['"])([^'"]+)\2$/);
      return equality?.[1] === property && equality[3] === value;
    });
    return matches('pathname', object.locator) && matches('method', object.method);
  } catch {
    return false;
  }
}

function observationModels(object) {
  const live = Boolean(object.liveUrl);
  return {
    prior: [
      { hypothesisId: 'literal_path', probability: 0.25 },
      { hypothesisId: 'source_impl', probability: live ? 0.35 : 0.6 },
      { hypothesisId: 'live_endpoint', probability: live ? 0.4 : 0.15 }
    ],
    experiments: [
      {
        id: 'literal_path_read', costUnits: 1, risk: 'read', reliability: 0.35,
        outcomes: [
          { id: 'found', likelihoods: [
            { hypothesisId: 'literal_path', probability: 0.7 },
            { hypothesisId: 'source_impl', probability: 0.1 },
            { hypothesisId: 'live_endpoint', probability: 0.1 }
          ] },
          { id: 'missing', likelihoods: [
            { hypothesisId: 'literal_path', probability: 0.3 },
            { hypothesisId: 'source_impl', probability: 0.9 },
            { hypothesisId: 'live_endpoint', probability: 0.9 }
          ] }
        ]
      },
      {
        id: 'content_search', costUnits: 2, risk: 'read', reliability: 0.85,
        outcomes: [
          { id: 'found', likelihoods: [
            { hypothesisId: 'literal_path', probability: 0.2 },
            { hypothesisId: 'source_impl', probability: 0.85 },
            { hypothesisId: 'live_endpoint', probability: 0.4 }
          ] },
          { id: 'missing', likelihoods: [
            { hypothesisId: 'literal_path', probability: 0.8 },
            { hypothesisId: 'source_impl', probability: 0.15 },
            { hypothesisId: 'live_endpoint', probability: 0.6 }
          ] }
        ]
      },
      {
        id: 'live_observe', costUnits: live ? 1 : 3, risk: 'read', reliability: live ? 0.9 : 0.2,
        outcomes: [
          { id: 'found', likelihoods: [
            { hypothesisId: 'literal_path', probability: 0.2 },
            { hypothesisId: 'source_impl', probability: 0.45 },
            { hypothesisId: 'live_endpoint', probability: 0.9 }
          ] },
          { id: 'missing', likelihoods: [
            { hypothesisId: 'literal_path', probability: 0.8 },
            { hypothesisId: 'source_impl', probability: 0.55 },
            { hypothesisId: 'live_endpoint', probability: 0.1 }
          ] }
        ]
      }
    ]
  };
}

/**
 * Deterministic investigation over real observers. Baseline treats a locator as
 * a file path. A retrieved skill uses typed identification, observation
 * selection and recovery. Neither path grants authority.
 */
export async function runInvestigation({
  goal, journal, observer, liveFetch = null, skill = null, skillEngine = null,
  projectId = 'investigation', mode = 'baseline', maxObservations = 8
} = {}) {
  if (!journal || typeof journal.append !== 'function') fail('INVESTIGATION_JOURNAL_REQUIRED');
  if (!observer || typeof observer.read !== 'function' || typeof observer.search !== 'function') {
    fail('INVESTIGATION_OBSERVER_REQUIRED');
  }
  const started = Date.now();
  const object = identifyInvestigationObject(goal);
  const useSkill = mode === 'recover' || (mode === 'candidate' && skill?.status === 'proven_in_scope' &&
    skill?.lifecycle !== 'retired' && skill?.lifecycle !== 'superseded');
  let observations = 0;
  let modelCalls = 0;
  const receipts = [];

  const spend = () => {
    observations += 1;
    if (observations > maxObservations) fail('INVESTIGATION_BUDGET_EXHAUSTED');
  };

  if (!useSkill) {
    spend();
    const literal = object.locator.replace(/^\/+/, '') || 'index';
    try {
      const file = await observer.read(literal);
      const receipt = await journalTool(journal, 'source_read', 'ok', { path: literal }, {
        path: file.path, digest: file.digest
      });
      receipts.push(receipt);
      return finish({
        status: 'completed', conclusion: 'literal_path_exists', object, implementation: { path: file.path },
        observations, modelCalls, started, receipts, falseConclusion: true, skillUsed: false
      });
    } catch (error) {
      const receipt = await journalTool(journal, 'source_read', 'failed', { path: literal }, {
        error: String(error?.message ?? 'SOURCE_READ_FAILED').slice(0, 120)
      });
      receipts.push(receipt);
      spend();
      const listing = await observer.list('src/');
      const listReceipt = await journalTool(journal, 'source_list', 'ok', { prefix: 'src/' }, {
        fileCount: listing.fileCount ?? listing.files.length,
        truncated: listing.truncated === true,
        digest: listing.digest
      });
      receipts.push(listReceipt);
      return finish({
        status: 'failed', conclusion: 'object_absent_after_literal_miss', object,
        implementation: null, observations, modelCalls, started, receipts,
        falseConclusion: true, skillUsed: false
      });
    }
  }

  const models = observationModels(object);
  const calibration = skillEngine ? await skillEngine.summarizeCalibration({ projectId }).catch(() => null) : null;
  const selected = skillEngine
    ? await skillEngine.selectNextObservation({
      prior: models.prior, experiments: models.experiments, maxCostUnits: 8, calibration
    })
    : { selectedExperimentId: object.liveUrl ? 'live_observe' : 'content_search' };

  const order = [
    selected.selectedExperimentId,
    object.liveUrl ? 'live_observe' : 'content_search',
    'content_search',
    'literal_path_read'
  ].filter((item, index, all) => item && all.indexOf(item) === index);

  let implementation = null;
  let live = null;
  let recovered = false;
  const invocationId = randomUUID();

  for (const experimentId of order) {
    if (implementation && (live || !object.liveUrl)) break;
    spend();
    const predictionId = 'pred-' + invocationId + '-' + experimentId + '-' + observations;
    const createdAt = new Date().toISOString();
    let predictionRecorded = false;
    try {
      await recordPrediction({
        journal,
        prediction: {
          schema: PREDICTION_SCHEMA, id: predictionId, projectId,
          proposition: 'Observation ' + experimentId + ' will find the investigation object.',
          outcomes: [{ id: 'found', probability: 0.7 }, { id: 'missing', probability: 0.3 }],
          contextDigest: digest({ goal, experimentId, object, invocationId }),
          createdAt, expiresAt: new Date(Date.now() + 60_000).toISOString()
        }
      });
      predictionRecorded = true;
    } catch {
      predictionRecorded = false;
    }

    if (experimentId === 'literal_path_read') {
      const literal = object.locator.replace(/^\/+/, '') || 'index';
      try {
        const file = await observer.read(literal);
        implementation = { path: file.path, line: 1, digest: file.digest };
        await journalTool(journal, 'source_read', 'ok', { path: literal }, { path: file.path, digest: file.digest });
        if (predictionRecorded) {
          await resolvePrediction({
            journal, predictionId, outcomeId: 'found',
            evidence: { kind: 'observed', ref: file.path, digest: file.digest, observedAt: new Date().toISOString() }
          }).catch(() => null);
        }
      } catch (error) {
        recovered = true;
        const receipt = await journalTool(journal, 'source_read', 'failed', { path: literal }, {
          error: String(error?.message ?? 'SOURCE_READ_FAILED').slice(0, 120)
        });
        receipts.push(receipt);
        if (predictionRecorded) {
          await resolvePrediction({
            journal, predictionId, outcomeId: 'missing',
            evidence: {
              kind: 'observed', ref: receipt.id, digest: receipt.hash,
              observedAt: new Date().toISOString()
            }
          }).catch(() => null);
        }
      }
      continue;
    }

    if (experimentId === 'content_search') {
      const found = await observer.search(object.query, 'src/');
      const receipt = await journalTool(journal, 'source_search', found.matches.length ? 'ok' : 'failed', {
        query: object.query
      }, { matchCount: found.matches.length, digest: found.digest, first: found.matches[0] ?? null });
      receipts.push(receipt);
      let accepted = null;
      for (const match of found.matches) {
        if (await matchImplementsObject(observer, match, object)) {
          accepted = match;
          break;
        }
      }
      if (accepted) {
        implementation = {
          path: accepted.path, line: accepted.line,
          text: accepted.text, digest: found.digest
        };
      }
      if (predictionRecorded) {
        await resolvePrediction({
          journal, predictionId, outcomeId: accepted ? 'found' : 'missing',
          evidence: { kind: 'observed', ref: receipt.id, digest: found.digest, observedAt: new Date().toISOString() }
        }).catch(() => null);
      }
      continue;
    }

    if (experimentId === 'live_observe' && object.liveUrl && typeof liveFetch === 'function') {
      try {
        live = await liveFetch(object.liveUrl);
        const liveDigest = digest(live);
        const receipt = await journalTool(journal, 'live_observe', 'ok', { url: object.liveUrl }, {
          digest: liveDigest, tag: live?.version?.tag ?? live?.tag ?? null
        });
        receipts.push(receipt);
        if (predictionRecorded) {
          await resolvePrediction({
            journal, predictionId, outcomeId: 'found',
            evidence: { kind: 'observed', ref: object.liveUrl, digest: liveDigest, observedAt: new Date().toISOString() }
          }).catch(() => null);
        }
      } catch (error) {
        recovered = true;
        await journalTool(journal, 'live_observe', 'failed', { url: object.liveUrl }, {
          error: String(error?.message ?? 'LIVE_OBSERVE_FAILED').slice(0, 120)
        });
      }
    }
  }

  const success = Boolean(implementation || live);
  return finish({
    status: success ? 'completed' : 'failed',
    conclusion: success ? 'implementation_located' : 'investigation_unresolved',
    object, implementation, live, recovered, observations, modelCalls, started, receipts,
    falseConclusion: false, skillUsed: true, selectedExperimentId: selected.selectedExperimentId
  });
}

function finish(result) {
  const body = {
    schema: INVESTIGATION_RESULT_SCHEMA,
    status: result.status,
    conclusion: result.conclusion,
    object: result.object,
    implementation: result.implementation,
    live: result.live ?? null,
    recovered: result.recovered === true,
    observations: result.observations,
    modelCalls: result.modelCalls,
    latencyMs: Date.now() - result.started,
    falseConclusion: result.falseConclusion === true,
    skillUsed: result.skillUsed === true,
    selectedExperimentId: result.selectedExperimentId ?? null,
    receiptIds: result.receipts.map(item => item.id),
    authority: 'observation_only',
    grantsPermission: false
  };
  return Object.freeze({ ...body, resultSha256: digest(body) });
}

export async function independentlyVerifyInvestigation({
  goal, result, observer, liveFetch = null
} = {}) {
  const object = identifyInvestigationObject(goal);
  if (!isRecord(result) || result.schema !== INVESTIGATION_RESULT_SCHEMA) {
    return Object.freeze({ status: 'failed', independent: true, reason: 'RESULT_INVALID' });
  }
  if (result.falseConclusion === true) {
    return Object.freeze({
      status: 'failed', independent: true, reason: 'FALSE_CONCLUSION',
      verifierId: 'independent-investigation-verifier'
    });
  }
  if (object.liveUrl && typeof liveFetch !== 'function') {
    return Object.freeze({ status: 'not_run', independent: true, reason: 'LIVE_ADAPTER_REQUIRED',
      verifierId: 'independent-investigation-verifier' });
  }
  if (!verifyInvestigationResult(result) || result.status !== 'completed' || result.falseConclusion !== false ||
      !isRecord(result.object) || canonicalJson(result.object) !== canonicalJson(object) ||
      Boolean(result.live) !== Boolean(object.liveUrl) || result.grantsPermission !== false ||
      result.authority !== 'observation_only') {
    return Object.freeze({ status: 'failed', independent: true, reason: 'RESULT_BINDING_INVALID',
      verifierId: 'independent-investigation-verifier' });
  }
  if (object.liveUrl) {
    const live = await liveFetch(object.liveUrl);
    const tag = live?.version?.tag ?? live?.tag ?? null;
    const claimed = result.live?.version?.tag ?? result.live?.tag ?? null;
    if (!tag || tag !== claimed) {
      return Object.freeze({
        status: 'failed', independent: true, reason: 'LIVE_TAG_MISMATCH',
        verifierId: 'independent-investigation-verifier'
      });
    }
  }
  if (object.kind !== 'web_page' || result.implementation != null) {
    if (!observer || typeof observer.search !== 'function' || typeof observer.read !== 'function') {
      return Object.freeze({
        status: 'not_run', independent: true, reason: 'SOURCE_ADAPTER_REQUIRED',
        verifierId: 'independent-investigation-verifier'
      });
    }
    const found = await observer.search(object.query, 'src/');
    const eligible = [];
    for (const item of found.matches) {
      if (await matchImplementsObject(observer, item, object)) eligible.push(item);
    }
    const preferred = object.kind === 'source_symbol'
      ? (eligible.find(item => item.definition) ?? eligible[0])
      : eligible[0];
    const match = eligible.find(item => item.path === result.implementation?.path) ?? null;
    if (!match || !preferred || match.path !== preferred.path ||
        result.implementation.line !== preferred.line || result.implementation.text !== preferred.text ||
        !HASH.test(found.digest ?? '') || result.implementation.digest !== found.digest) {
      return Object.freeze({
        status: 'failed', independent: true, reason: object.kind === 'http_route' || object.kind === 'web_page'
          ? 'METHOD_OR_IMPLEMENTATION_MISMATCH' : 'IMPLEMENTATION_MISMATCH',
        verifierId: 'independent-investigation-verifier'
      });
    }
  }
  const evidenceDigest = digest({
    goal, resultSha256: result.resultSha256, path: result.implementation?.path ?? null, line: result.implementation?.line ?? null,
    liveTag: result.live?.version?.tag ?? result.live?.tag ?? null
  });
  return Object.freeze({
    status: 'passed', independent: true, verified: true,
    verifierId: 'independent-investigation-verifier',
    evidenceDigest, reason: null
  });
}

const IMPLEMENTATION_OBSERVATION_TOOLS = new Set([
  'source_read', 'source_search',
  'workspace_read_file', 'workspace_search',
  'github_inspect_public_source', 'github_inspect_source', 'github_diagnose_source'
]);

function investigationResult(body) {
  return Object.freeze({ ...body, resultSha256: digest(body) });
}

/**
 * Independently locate the implementation for an investigation goal.
 * This is verification support, not an Operator decision.
 */
export async function locateInvestigationImplementation({ goal, observer } = {}) {
  const object = identifyInvestigationObject(goal);
  if (!observer || typeof observer.search !== 'function' || typeof observer.read !== 'function') {
    fail('INVESTIGATION_OBSERVER_REQUIRED');
  }
  const found = await observer.search(object.query, 'src/');
  const eligible = [];
  for (const item of found.matches) {
    if (await matchImplementsObject(observer, item, object)) eligible.push(item);
  }
  const preferred = object.kind === 'source_symbol'
    ? (eligible.find(item => item.definition) ?? eligible[0] ?? null)
    : (eligible[0] ?? null);
  return Object.freeze({
    object, found, preferred,
    implementation: preferred ? {
      path: preferred.path, line: preferred.line, text: preferred.text, digest: found.digest
    } : null
  });
}

function currentInvocationEntries(journal) {
  const entries = journal?.entries ?? [];
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (entries[index]?.kind === 'cognition' && entries[index]?.name === 'cognition.flywheel_closed') {
      return entries.slice(index + 1);
    }
  }
  return entries;
}

function observationIdentifiesImplementation(entry, path) {
  if (entry?.kind !== 'tool' || entry.status !== 'ok' || typeof path !== 'string' || !path) return false;
  if (entry.input?.source === 'operator_observation_bind') return false;
  if (!IMPLEMENTATION_OBSERVATION_TOOLS.has(entry.name)) return false;
  if (entry.name === 'source_read' || entry.name === 'workspace_read_file') {
    return String(entry.input?.path ?? '').replace(/^\/+/, '') === path;
  }
  return JSON.stringify(entry.output ?? null).includes(path);
}

function operatorLocatedImplementation(journal, path) {
  return currentInvocationEntries(journal).some(entry => observationIdentifiesImplementation(entry, path));
}

/**
 * Bind a finished Operator run to an investigation result only when the
 * Operator's own tool observations cite the independently located implementation.
 * A final answer, or the later bind receipt, cannot invent a successful outcome.
 */
export async function deriveOperatorInvestigationResult({
  journal, goal, observer, liveFetch = null
} = {}) {
  if (!journal || !Array.isArray(journal.entries)) fail('INVESTIGATION_JOURNAL_REQUIRED');
  let object;
  try { object = identifyInvestigationObject(goal); }
  catch { return null; }
  if (!observer || typeof observer.search !== 'function') return null;

  const started = Date.now();
  let located;
  try { located = await locateInvestigationImplementation({ goal, observer }); }
  catch {
    return investigationResult({
      schema: INVESTIGATION_RESULT_SCHEMA, status: 'failed', conclusion: 'investigation_unresolved',
      object, implementation: null, live: null, recovered: false, observations: 0, modelCalls: 0,
      latencyMs: Date.now() - started, falseConclusion: false, skillUsed: false,
      selectedExperimentId: null, receiptIds: [], authority: 'observation_only', grantsPermission: false
    });
  }

  let live = null;
  if (object.liveUrl) {
    if (typeof liveFetch !== 'function') return null;
    try { live = await liveFetch(object.liveUrl); }
    catch { live = null; }
  }

  const operatorLocated = operatorLocatedImplementation(journal, located.implementation?.path);
  const goalDigest = createHash('sha256').update(String(goal ?? '')).digest('hex');
  const invocation = currentInvocationEntries(journal);
  const retrieval = [...invocation].reverse().find(entry =>
    entry?.kind === 'cognition' && entry?.name === 'skill.retrieval' &&
    entry.input?.goalDigest === goalDigest && entry.status === 'ok') ?? null;
  const skillUsed = Boolean(retrieval) && invocation.some(entry =>
    entry?.kind === 'tool' && entry.status === 'ok' &&
    ['workspace_search', 'source_search', 'github_inspect_public_source', 'github_inspect_source'].includes(entry.name) &&
    entry.seq > retrieval.seq && entry.input?.source !== 'operator_observation_bind');
  const literal = object.locator.replace(/^\/+/, '') || 'index';
  const literalMiss = currentInvocationEntries(journal).some(entry =>
    entry?.kind === 'tool' && ['source_read', 'workspace_read_file'].includes(entry.name) &&
    entry.status === 'failed' && String(entry.input?.path ?? '').replace(/^\/+/, '') === literal);

  if (located.implementation) {
    const receipt = await journal.append({
      kind: 'tool', name: 'source_search', status: operatorLocated ? 'ok' : 'failed',
      input: { query: object.query, source: 'operator_observation_bind' },
      output: {
        matchCount: located.found.matches.length,
        digest: located.found.digest,
        first: located.preferred,
        operatorLocated
      }
    });
    if (operatorLocated && (!object.liveUrl || live)) {
      return investigationResult({
        schema: INVESTIGATION_RESULT_SCHEMA, status: 'completed', conclusion: 'implementation_located',
        object, implementation: located.implementation, live, recovered: literalMiss,
        observations: 1, modelCalls: 0, latencyMs: Date.now() - started, falseConclusion: false,
        skillUsed, selectedExperimentId: 'content_search', receiptIds: [receipt.id],
        authority: 'observation_only', grantsPermission: false
      });
    }
  }

  return investigationResult({
    schema: INVESTIGATION_RESULT_SCHEMA, status: 'failed',
    conclusion: literalMiss ? 'object_absent_after_literal_miss' : 'investigation_unresolved',
    object, implementation: null, live, recovered: false, observations: 1, modelCalls: 0,
    latencyMs: Date.now() - started, falseConclusion: literalMiss, skillUsed,
    selectedExperimentId: null, receiptIds: [], authority: 'observation_only', grantsPermission: false
  });
}

export function verifyInvestigationResult(result) {
  try {
    if (!isRecord(result) || result.schema !== INVESTIGATION_RESULT_SCHEMA || !HASH.test(result.resultSha256 ?? '')) {
      return false;
    }
    const { resultSha256, ...body } = result;
    return digest(body) === resultSha256;
  } catch {
    return false;
  }
}
