/**
 * Derived capability projection over the authoritative ToolRegistry catalog.
 * This indexes static descriptors and precomputed lexical features. It never
 * grants permission, caches credentials, or stores request-specific closures.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'your', 'that', 'this', 'what', 'when', 'then', 'than',
  'into', 'about', 'after', 'before', 'have', 'has', 'had', 'was', 'were', 'are', 'been',
  'will', 'would', 'could', 'should', 'can', 'may', 'not', 'but', 'you', 'our', 'its',
  'any', 'all', 'each', 'one', 'use', 'used', 'using', 'who', 'why', 'how', 'does', 'did',
  'vad', 'den', 'det', 'och', 'för', 'med', 'från', 'som', 'att', 'ett', 'är', 'på', 'av',
  'till', 'om', 'hur', 'när', 'jag', 'du', 'vi', 'inte', 'kan', 'ska', 'vill', 'gör'
]);

const terms = value => Object.freeze(
  [...new Set(
    (String(value ?? '').toLowerCase().slice(0, 3000).match(/[\p{L}\d]{3,}/gu) ?? [])
      .filter(word => !STOPWORDS.has(word))
  )]
);

function descriptorOf(tool) {
  const capabilities = Object.freeze([...(tool?.capabilities ?? [])].filter(value => typeof value === 'string'));
  const effects = Object.freeze([...(tool?.effects ?? [])].filter(value => typeof value === 'string'));
  const lexicalFeatures = terms([
    tool?.name, tool?.description, ...capabilities, ...effects
  ].join(' '));
  return Object.freeze({
    name: tool.name,
    version: tool.version ?? '1.0.0',
    contractDigest: typeof tool.contractDigest === 'string' ? tool.contractDigest : null,
    description: String(tool.description ?? '').slice(0, 400),
    risk: tool.risk ?? null,
    capabilities,
    effects,
    approvalPolicy: tool.approvalPolicy ?? null,
    availability: tool.availability !== false,
    nameTerms: terms(tool?.name),
    lexicalFeatures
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
    risk: tool?.risk ?? null,
    availability: tool?.availability !== false
  }))));
}

function indexBy(descriptors, key) {
  const index = new Map();
  for (const descriptor of descriptors) {
    for (const value of descriptor[key]) {
      const list = index.get(value) ?? [];
      list.push(descriptor.name);
      index.set(value, list);
    }
  }
  return index;
}

/**
 * Build a request-local projection from already authorized tool metadata.
 * Callers must rebuild this from the current ToolRegistry; do not reuse it
 * across sessions, permission changes or availability updates.
 */
export function projectToolCapabilities(tools = [], { catalogDigest = null } = {}) {
  const descriptors = Object.freeze(
    (Array.isArray(tools) ? tools : [])
      .filter(tool => tool && typeof tool.name === 'string')
      .map(descriptorOf)
  );
  const byName = new Map(descriptors.map(descriptor => [descriptor.name, descriptor]));
  const byCapability = indexBy(descriptors, 'capabilities');
  const byEffect = indexBy(descriptors, 'effects');
  const byLexical = new Map();
  for (const descriptor of descriptors) {
    for (const feature of descriptor.lexicalFeatures) {
      const list = byLexical.get(feature) ?? [];
      list.push(descriptor.name);
      byLexical.set(feature, list);
    }
  }

  const retrieve = ({
    goal = '',
    knowledgeGaps = [],
    requiredCapabilities = [],
    evidenceHints = [],
    prerequisites = [],
    limit = 16
  } = {}) => {
    const scores = new Map(descriptors.map(descriptor => [descriptor.name, 0]));
    const bump = (name, amount) => {
      if (scores.has(name)) scores.set(name, scores.get(name) + amount);
    };
    for (const capability of Array.isArray(requiredCapabilities) ? requiredCapabilities : []) {
      for (const name of byCapability.get(capability) ?? []) bump(name, 4);
    }
    for (const gap of Array.isArray(knowledgeGaps) ? knowledgeGaps : []) {
      for (const name of byLexical.get(String(gap).toLowerCase()) ?? []) bump(name, 2);
      if (String(gap).startsWith('source_') || String(gap).startsWith('stale_') || String(gap).startsWith('check_')) {
        for (const name of byCapability.get('workspace.read') ?? []) bump(name, 2);
      }
      if (String(gap).startsWith('browser_')) {
        for (const name of byCapability.get('browser.inspect') ?? []) bump(name, 3);
      }
    }
    for (const hint of Array.isArray(evidenceHints) ? evidenceHints : []) bump(hint, 2);
    for (const prerequisite of Array.isArray(prerequisites) ? prerequisites : []) {
      if (typeof prerequisite === 'string') bump(prerequisite, 1);
    }
    for (const feature of terms(goal)) {
      for (const name of byLexical.get(feature) ?? []) bump(name, 1);
    }
    return [...scores.entries()]
      .filter(([, score]) => score > 0)
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .slice(0, Math.max(1, Math.min(64, Number.isSafeInteger(limit) ? limit : 16)))
      .map(([name, score]) => Object.freeze({ name, score, descriptor: byName.get(name) }));
  };

  const currentCatalogDigest = catalogDigest ?? capabilityCatalogDigest(tools);
  const body = {
    schema: 'nyaninja/capability-projection/v1',
    catalogDigest: currentCatalogDigest,
    size: descriptors.length
  };
  return Object.freeze({
    ...body,
    digest: sha256(canonicalJson(body)),
    descriptors,
    byName,
    byCapability,
    byEffect,
    retrieve
  });
}

export function createCapabilityProjectionCache() {
  let digest = null;
  let projection = null;
  return {
    get(tools) {
      const next = capabilityCatalogDigest(tools);
      if (projection && digest === next) return projection;
      digest = next;
      projection = projectToolCapabilities(tools, { catalogDigest: next });
      return projection;
    }
  };
}

export function capabilityLexicalScore(descriptor, goalTerms, focusTerms = new Set()) {
  if (!descriptor) return 0;
  const features = new Set(descriptor.lexicalFeatures ?? []);
  let score = 0;
  for (const word of goalTerms ?? []) {
    if (!features.has(word)) continue;
    score += (focusTerms.has(word) ? 3 : 1) * (String(descriptor.name).includes(word) ? 2 : 1);
  }
  return score;
}
