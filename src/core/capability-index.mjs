/**
 * Derived, revision-bound capability projection over the existing ToolRegistry
 * contracts. This is not a second registry: it never registers, authorizes or
 * executes tools. Lexical features are precomputed so ranking does not
 * retokenize the catalog on every decision.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const CAPABILITY_INDEX_SCHEMA = 'nyaninja/capability-index/v1';

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'your', 'that', 'this', 'what', 'when', 'then', 'than',
  'into', 'about', 'after', 'before', 'have', 'has', 'had', 'was', 'were', 'are', 'been',
  'will', 'would', 'could', 'should', 'can', 'may', 'not', 'but', 'you', 'our', 'its',
  'any', 'all', 'each', 'one', 'use', 'used', 'using', 'who', 'why', 'how', 'does', 'did',
  'vad', 'den', 'det', 'och', 'för', 'med', 'från', 'som', 'att', 'ett', 'är', 'på', 'av',
  'till', 'om', 'hur', 'när', 'jag', 'du', 'vi', 'inte', 'kan', 'ska', 'vill', 'gör'
]);

const sha256 = value => createHash('sha256').update(value).digest('hex');

export function tokenizeCapabilityText(value) {
  return Object.freeze(
    (String(value ?? '').toLowerCase().slice(0, 3000).match(/[\p{L}\d]{3,}/gu) ?? [])
      .filter(word => !STOPWORDS.has(word))
  );
}

function uniqueTerms(values) {
  return Object.freeze([...new Set(values)]);
}

function mutatingTool(tool) {
  return (tool.effects ?? []).some(effect => /write|delete|mutate|publish/.test(String(effect))) ||
    (tool.capabilities ?? []).some(capability => /\.write$|writeback|delete/.test(String(capability)));
}

function requiredInputs(schema) {
  return Array.isArray(schema?.required)
    ? Object.freeze(schema.required.filter(name => typeof name === 'string').slice(0, 16))
    : Object.freeze([]);
}

function indexEntry(tool, index) {
  const name = String(tool?.name ?? '');
  const capabilities = Object.freeze([...(tool.capabilities ?? [])].filter(value => typeof value === 'string'));
  const effects = Object.freeze([...(tool.effects ?? [])].filter(value => typeof value === 'string'));
  const nameTerms = uniqueTerms(tokenizeCapabilityText(name.replaceAll('_', ' ')));
  const capabilityTerms = uniqueTerms(capabilities.flatMap(value => tokenizeCapabilityText(value.replaceAll('.', ' '))));
  const descriptionTerms = uniqueTerms(tokenizeCapabilityText(tool.description));
  const terms = uniqueTerms([...nameTerms, ...capabilityTerms, ...descriptionTerms]);
  return Object.freeze({
    name,
    index,
    version: typeof tool.version === 'string' ? tool.version : '1.0.0',
    contractDigest: typeof tool.contractDigest === 'string' ? tool.contractDigest : null,
    description: typeof tool.description === 'string' ? tool.description : '',
    risk: tool.risk ?? 'read',
    capabilities,
    effects,
    approvalPolicy: tool.approvalPolicy ?? null,
    timeoutMs: Number.isSafeInteger(tool.timeoutMs) ? tool.timeoutMs : null,
    concurrency: tool.concurrency ?? 'serial',
    mutating: mutatingTool(tool),
    requiredInputs: requiredInputs(tool.inputSchema),
    nameTerms,
    capabilityTerms,
    descriptionTerms,
    terms,
    tool
  });
}

export function capabilityCatalogDigest(tools = []) {
  return sha256(canonicalJson((Array.isArray(tools) ? tools : []).map(tool => ({
    name: tool?.name ?? null,
    version: tool?.version ?? null,
    contractDigest: tool?.contractDigest ?? null,
    capabilities: tool?.capabilities ?? [],
    effects: tool?.effects ?? [],
    description: tool?.description ?? '',
    risk: tool?.risk ?? null
  }))));
}

export function buildCapabilityIndex(tools = []) {
  const catalog = Array.isArray(tools) ? tools : [];
  const entries = catalog.map((tool, index) => indexEntry(tool, index));
  const byName = new Map(entries.map(entry => [entry.name, entry]));
  const byCapability = new Map();
  const documentFrequency = new Map();
  for (const entry of entries) {
    for (const capability of entry.capabilities) {
      const list = byCapability.get(capability) ?? [];
      list.push(entry.name);
      byCapability.set(capability, list);
    }
    for (const word of entry.terms) {
      documentFrequency.set(word, (documentFrequency.get(word) ?? 0) + 1);
    }
  }
  const body = {
    schema: CAPABILITY_INDEX_SCHEMA,
    catalogDigest: capabilityCatalogDigest(catalog),
    size: entries.length,
    names: entries.map(entry => entry.name)
  };
  return Object.freeze({
    ...body,
    digest: sha256(canonicalJson(body)),
    entries: Object.freeze(entries),
    byName,
    byCapability,
    documentFrequency
  });
}

export function createCapabilityIndexCache() {
  let digest = null;
  let index = null;
  return {
    get(tools) {
      const next = capabilityCatalogDigest(tools);
      if (index && digest === next) return index;
      digest = next;
      index = buildCapabilityIndex(tools);
      return index;
    }
  };
}

export function retrieveCapabilityMatches(index, queryTerms, { requiredCapabilities = [] } = {}) {
  const terms = queryTerms instanceof Set ? queryTerms : new Set(queryTerms ?? []);
  const required = new Set(Array.isArray(requiredCapabilities) ? requiredCapabilities : []);
  const documentFrequency = index.documentFrequency ?? new Map();
  return index.entries.map(entry => {
    const matches = entry.terms.filter(word => terms.has(word));
    const capabilityHits = entry.capabilities.filter(capability => required.has(capability));
    const lexical = matches.reduce((sum, word) => {
      const df = documentFrequency.get(word) ?? 1;
      const nameHit = entry.nameTerms.includes(word) ? 2 : 1;
      return sum + nameHit * Math.log((index.size || 1) / df);
    }, 0);
    return Object.freeze({
      name: entry.name,
      matches: Object.freeze(matches),
      capabilityHits: Object.freeze(capabilityHits),
      lexical,
      structured: capabilityHits.length > 0
    });
  });
}
