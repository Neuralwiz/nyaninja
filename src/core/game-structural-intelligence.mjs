// Adapted from Neuralwiz/Ninja src/game-spec.mjs structural diversity analysis.
// Advisory only: absent evidence is unknown, not proof of similarity.
// Feature extraction follows NyaNinja's actual game-requirement-contract and
// inspector schemas. Genre labels and visual restyles are cosmetic.

export const GAME_STRUCTURE_SCHEMA = 'nyaninja-game-structure/v1';
export const GAME_STRUCTURE_ADVICE_SCHEMA = 'nyaninja/game-structure-advice/v1';
export const GAME_STRUCTURE_PRIOR_LIMIT = 8;

const cosmetic = new Set([
  'id', 'description', 'semantic', 'name', 'title', 'label',
  'genre', 'genreEvidence', 'visualDirection', 'certainty', 'readiness',
  'blockingQuestion', 'schema', 'digest', 'sourceDigest', 'intent',
  'importance', 'coreLoopEvidence'
]);
const motor = new Set([
  'transform', 'position', 'velocity', 'collider', 'rigidbody', 'render',
  'renderable', 'sprite', 'animation', 'audio', 'camera', 'input', 'physics', 'material'
]);
const list = value => Array.isArray(value) ? value : [];

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value).filter(key => !cosmetic.has(key)).sort().map(key => [key, canonical(value[key])])
  );
}

function textFeature(value) {
  const text = String(value || '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
  return text.length >= 2 ? text : null;
}

function features(spec) {
  const mechanics = new Set(), verbs = new Set(), components = new Set();
  for (const mechanic of list(spec?.mechanics)) {
    for (const rule of list(mechanic?.rules)) mechanics.add(JSON.stringify(canonical(rule)));
    for (const state of list(mechanic?.behavior?.states)) {
      if (list(state?.update).length) mechanics.add(JSON.stringify(canonical({ update: state.update })));
    }
  }
  for (const verb of list(spec?.verbs)) {
    for (const effect of list(verb?.effects)) {
      verbs.add(JSON.stringify(canonical({ triggers: verb.triggers, effect })));
    }
  }
  for (const entity of list(spec?.entities)) {
    for (const [key, value] of Object.entries(entity?.components ?? {})) {
      if (!motor.has(key.toLowerCase())) components.add(JSON.stringify([key, canonical(value)]));
    }
  }

  const design = spec?.gameDesign && typeof spec.gameDesign === 'object' ? spec.gameDesign : null;
  const coreLoop = textFeature(design?.coreLoop);
  if (coreLoop) verbs.add(JSON.stringify({ coreLoop }));
  for (const constraint of list(design?.constraints)) {
    const feature = textFeature(constraint);
    if (feature) mechanics.add(JSON.stringify({ constraint: feature }));
  }
  for (const pattern of list(design?.forbiddenPatterns)) {
    const feature = textFeature(pattern);
    if (feature) mechanics.add(JSON.stringify({ forbidden: feature }));
  }
  for (const objective of list(spec?.objectives)) {
    const outcome = textFeature(objective?.outcome);
    const source = textFeature(objective?.sourceText);
    if (outcome) mechanics.add(JSON.stringify({ objective: outcome }));
    else if (source) mechanics.add(JSON.stringify({ objective: source }));
  }
  for (const signal of list(spec?.gameplaySignals)) {
    if (signal?.status === 'source_signal_found' && typeof signal.id === 'string' && signal.id) {
      components.add(JSON.stringify(['signal', signal.id]));
    }
  }
  return { mechanics, verbs, components };
}

function hasAnyFeature(spec) {
  const extracted = features(spec);
  return extracted.mechanics.size + extracted.verbs.size + extracted.components.size > 0;
}

export function extractGameStructure(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return {
      schema: GAME_STRUCTURE_SCHEMA,
      status: 'unknown',
      evidence: 'missing',
      spec: {}
    };
  }
  const spec = {
    ...(Array.isArray(source.mechanics) ? { mechanics: source.mechanics } : {}),
    ...(Array.isArray(source.verbs) ? { verbs: source.verbs } : {}),
    ...(Array.isArray(source.entities) ? { entities: source.entities } : {}),
    ...(source.gameDesign && typeof source.gameDesign === 'object' ? { gameDesign: source.gameDesign } : {}),
    ...(Array.isArray(source.objectives) ? { objectives: source.objectives } : {}),
    ...(Array.isArray(source.gameplaySignals) ? { gameplaySignals: source.gameplaySignals } : {})
  };
  return {
    schema: GAME_STRUCTURE_SCHEMA,
    status: hasAnyFeature(spec) ? 'observed' : 'unknown',
    evidence: hasAnyFeature(spec) ? 'extracted' : 'missing',
    digest: typeof source.digest === 'string' ? source.digest : null,
    spec
  };
}

export function compareGameStructure(a, b) {
  const left = features(a), right = features(b);
  const dimensions = Object.fromEntries(Object.keys(left).map(key => {
    const x = left[key], y = right[key];
    const comparable = Boolean(x.size && y.size);
    const shared = comparable ? [...x].filter(value => y.has(value)).length : null;
    const distance = comparable ? 1 - shared / new Set([...x, ...y]).size : null;
    return [key, {
      distance,
      leftCount: x.size,
      rightCount: y.size,
      sharedCount: shared,
      addedCount: comparable ? y.size - shared : null,
      removedCount: comparable ? x.size - shared : null,
      evidence: comparable ? 'comparable' : x.size || y.size ? 'one_sided' : 'missing'
    }];
  }));
  return {
    schema: GAME_STRUCTURE_SCHEMA,
    advisory: true,
    status: Object.values(dimensions).every(dimension => dimension.distance === null) ? 'unknown' : 'observed',
    dimensions
  };
}

export function adviseGameStructure({ current, priors = [], continuation = false } = {}) {
  const extracted = extractGameStructure(current);
  const bounded = (Array.isArray(priors) ? priors : []).filter(Boolean).slice(0, GAME_STRUCTURE_PRIOR_LIMIT);
  if (extracted.status !== 'observed') {
    return {
      schema: GAME_STRUCTURE_ADVICE_SCHEMA,
      advisory: true,
      status: 'unknown',
      reason: 'MISSING_STRUCTURE_EVIDENCE',
      continuation: continuation === true,
      noveltyRequired: false,
      currentDigest: extracted.digest,
      comparisons: [],
      caveat: 'Missing structure evidence is unknown, not proof of similarity or novelty. This receipt is advisory and is not gameplay proof.'
    };
  }
  const comparisons = bounded.map(prior => {
    const priorExtracted = extractGameStructure(prior);
    return {
      priorDigest: priorExtracted.digest,
      comparison: compareGameStructure(extracted.spec, priorExtracted.spec)
    };
  });
  return {
    schema: GAME_STRUCTURE_ADVICE_SCHEMA,
    advisory: true,
    status: comparisons.length ? 'observed' : continuation === true ? 'continuation' : 'no_priors',
    continuation: continuation === true,
    noveltyRequired: false,
    currentDigest: extracted.digest,
    comparedCount: comparisons.length,
    comparisons,
    caveat: continuation === true
      ? 'Continuation keeps the existing game identity. Structural distance is advisory and never a novelty penalty. This is not gameplay proof.'
      : 'Advisory comparison against a bounded prior set. Genre conventions and cosmetic restyles are ignored. Missing evidence stays unknown. This is not gameplay proof.'
  };
}
