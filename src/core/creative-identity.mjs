/**
 * Creative identity and anatomy projection from owner requirements and observed
 * artifact structure. Does not assume humanoid anatomy or named creature recipes.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const CREATIVE_IDENTITY_SCHEMA = 'nyaninja/creative-identity/v1';
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const RECIPE_TERMS = /\b(?:default boss|stock dragon|template robot|factory humanoid|creature recipe)\b/i;
const NUMBER_WORDS = Object.freeze({
  one: 1, single: 1, two: 2, pair: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12
});
const STOP_WORDS = new Set([
  'the', 'and', 'with', 'from', 'that', 'this', 'must', 'stay', 'remain', 'keep',
  'into', 'onto', 'over', 'under', 'above', 'below', 'left', 'right', 'centered',
  'centre', 'center', 'hanging', 'hang', 'offset', 'angled', 'upward', 'downward',
  'farther', 'further', 'than', 'extend', 'slow', 'gentle', 'motion', 'rotation',
  'scanning', 'scan', 'pulsing', 'pulse', 'moving', 'original', 'construct',
  'build', 'create', 'make', 'model', 'asset', 'scene', 'object', 'request',
  'structure', 'structures', 'part', 'parts'
]);
const MATERIAL_WORDS = /^(?:iron|steel|metal|rusted|rust|wood|wooden|glass|obsidian|hide|chitin|cloth|gold|crystal|stone|bone|copper|bronze|organic|translucent|armor|layered)$/;
const FORM_WORDS = /^(?:triangular|mechanical|organic|translucent|low|inner|dim|uneven|equal|trailing|hinged|articulated|soft|rigid|hard|angled)$/;
const RELATION_NOISE = new Set([
  'hanging', 'hang', 'centered', 'centre', 'center', 'offset', 'angled', 'must',
  'stay', 'remain', 'extend', 'four', 'three', 'two', 'five', 'six'
]);
const SPATIAL_WORDS = new Set(['left', 'right', 'above', 'below', 'under', 'over', 'centered', 'hanging', 'offset']);

function tokens(text) {
  return String(text ?? '').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
}

function unique(values, max = 16) {
  return [...new Set(values.filter(Boolean))].slice(0, max);
}

const LIMB_WORDS = Object.freeze({
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10
});
const LIMB_NOUN = '(?:limbs?|legs?|arms?|tentacles?|wings?|appendages?|stilts?|ben)';

function stemMatch(word, stems) {
  return stems.some(stem => word === stem || word.startsWith(stem));
}

function singular(noun) {
  const value = String(noun ?? '').toLowerCase();
  if (value.endsWith('ies') && value.length > 4) return value.slice(0, -3) + 'y';
  if (value.endsWith('ses') && value.length > 4) return value.slice(0, -2);
  if (value.endsWith('s') && !value.endsWith('ss') && value.length > 3) return value.slice(0, -1);
  return value;
}

function parseCount(token) {
  if (token == null) return null;
  if (/^\d+$/.test(token)) {
    const value = Number(token);
    return Number.isSafeInteger(value) && value > 0 && value <= 24 ? value : null;
  }
  return NUMBER_WORDS[token] ?? null;
}

function structuralBody(text) {
  const value = String(text ?? '');
  const colon = value.indexOf(':');
  return colon >= 0 ? value.slice(colon + 1) : value;
}

function clauseTokens(clause) {
  return String(clause ?? '').toLowerCase().match(/[\p{L}\p{N}-]+/gu) ?? [];
}

function isPartNoun(word) {
  return Boolean(word) && word.length >= 3 && parseCount(word) == null &&
    !STOP_WORDS.has(word) && !MATERIAL_WORDS.test(word) && !FORM_WORDS.test(word) &&
    !SPATIAL_WORDS.has(word) && !RELATION_NOISE.has(word) && word !== 'a' && word !== 'an' &&
    !/^(?:dark|fantasy|ancient|sacred|brutal|elegant|ritual|wet|dry|slow|gentle)$/.test(word);
}

function extractPartsFromText(text) {
  const tokens = String(text ?? '').toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*|,|;|\./g) ?? [];
  const parts = [];
  const seen = new Set();
  for (let index = 0; index < tokens.length; index += 1) {
    const rawNoun = tokens[index];
    if (rawNoun === ',' || rawNoun === ';' || rawNoun === '.') continue;
    const name = singular(rawNoun);
    if (!isPartNoun(rawNoun) && !isPartNoun(name)) continue;
    if (!isPartNoun(name) || seen.has(name)) continue;
    const prefix = [];
    for (let cursor = index - 1; cursor >= 0 && prefix.length < 5; cursor -= 1) {
      const previous = tokens[cursor];
      if (previous === ',' || previous === ';' || previous === '.' || previous === 'and') break;
      if (previous === 'a' || previous === 'an' || previous === 'the') {
        prefix.unshift(previous);
        break;
      }
      if (isPartNoun(previous) || isPartNoun(singular(previous))) break;
      prefix.unshift(previous);
    }
    const suffix = [];
    for (let cursor = index + 1; cursor < tokens.length && suffix.length < 5; cursor += 1) {
      const next = tokens[cursor];
      if (next === ',' || next === ';' || next === '.' || next === 'and') break;
      if (isPartNoun(next) || isPartNoun(singular(next))) break;
      suffix.push(next);
    }
    const clauseNouns = [];
    for (let cursor = index; cursor < tokens.length; cursor += 1) {
      const token = tokens[cursor];
      if (token === ',' || token === ';' || token === '.') break;
      if (isPartNoun(token) || isPartNoun(singular(token))) clauseNouns.push(singular(token));
    }
    const headed = prefix.some(word => word === 'a' || word === 'an' || word === 'the' || parseCount(word) != null);
    const plural = rawNoun.endsWith('s') && !rawNoun.endsWith('ss');
    const following = tokens[index + 1];
    const adjectiveChain = Boolean(following) && (isPartNoun(following) || isPartNoun(singular(following)));
    if (adjectiveChain && !plural && parseCount(rawNoun) == null) continue;
    if (!headed && !plural && clauseNouns.at(-1) !== name) continue;
    const count = prefix.map(parseCount).find(value => value != null) ??
      (plural ? null : 1);
    const local = [...prefix, rawNoun, ...suffix];
    seen.add(name);
    parts.push(Object.freeze({
      id: name,
      name,
      count,
      materials: Object.freeze(unique(prefix.filter(word => MATERIAL_WORDS.test(word)), 6)),
      modifiers: Object.freeze(unique(prefix.filter(word => FORM_WORDS.test(word) || SPATIAL_WORDS.has(word)), 8)),
      laterality: local.includes('left') ? 'left' : local.includes('right') ? 'right' : null,
      elevation: local.includes('above') || local.includes('over') || local.includes('upward')
        ? 'above'
        : local.includes('below') || local.includes('under') || local.includes('hanging')
          ? 'below'
          : local.includes('centered') || local.includes('center') || local.includes('centre')
            ? 'centered'
            : null,
      articulated: local.some(word => /^(?:hinged|articulated|joint|rigged)$/.test(word)),
      source: local.join(' ').slice(0, 160)
    }));
  }
  return parts;
}

function extractConstraints(text, parts) {
  const constraints = [];
  const names = parts.map(part => part.name);
  const named = name => names.find(item => item === singular(name) || item === name) ?? singular(name);
  const patterns = [
    {
      re: /\b(?:the\s+)?([a-z][a-z-]{2,}s?)\s+must\s+(?:stay|remain|hang|be|sit)\s+(above|below|under|over)\s+(?:the\s+)?([a-z][a-z-]{2,}s?)\b/gi,
      kind: 'elevation'
    },
    {
      re: /\b(?:the\s+)?([a-z][a-z-]{2,}s?)\s+centered\s+(above|below|under|over)\s+(?:the\s+)?([a-z][a-z-]{2,}s?)\b/gi,
      kind: 'elevation'
    },
    {
      re: /\b(?:the\s+)?([a-z][a-z-]{2,}s?)\s+hanging\s+(above|below|under|over)\s+(?:the\s+)?([a-z][a-z-]{2,}s?)\b/gi,
      kind: 'elevation'
    },
    {
      re: /\b(?:the\s+)?([a-z][a-z-]{2,}s?)\s+must\s+extend\s+(?:farther|further)\s+than\s+(?:the\s+)?([a-z][a-z-]{2,}s?)\b/gi,
      kind: 'extent'
    }
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern.re)) {
      if (pattern.kind === 'extent') {
        const subject = named(match[1]);
        const object = named(match[2]);
        if (!isPartNoun(subject) || !isPartNoun(object)) continue;
        constraints.push(Object.freeze({
          kind: 'extent',
          subject,
          relation: 'farther_than',
          object
        }));
        continue;
      }
      const subject = named(match[1]);
      const object = named(match[3]);
      if (!isPartNoun(subject) || !isPartNoun(object)) continue;
      const relation = match[2] === 'over' ? 'above' : match[2] === 'under' ? 'below' : match[2];
      constraints.push(Object.freeze({
        kind: 'elevation',
        subject,
        relation,
        object
      }));
    }
  }
  for (const part of parts) {
    if (part.laterality) {
      constraints.push(Object.freeze({
        kind: 'laterality',
        subject: part.name,
        relation: part.laterality,
        object: null
      }));
    }
  }
  const seen = new Set();
  return constraints.filter(item => {
    const key = [item.kind, item.subject, item.relation, item.object].join(':');
    if (seen.has(key)) return false;
    seen.add(key);
    return Boolean(item.subject);
  }).slice(0, 16);
}

export function deriveStructuralRequirements(requirements = '') {
  const text = String(requirements ?? '').slice(0, 4000);
  const body = structuralBody(text);
  const extracted = extractPartsFromText(body);
  const constraints = extractConstraints(text.toLowerCase(), extracted);
  const parts = [...extracted];
  const seen = new Set(parts.map(part => part.name));
  for (const constraint of constraints) {
    for (const name of [constraint.subject, constraint.object]) {
      if (!name || seen.has(name) || !isPartNoun(name)) continue;
      seen.add(name);
      parts.push(Object.freeze({
        id: name,
        name,
        count: 1,
        materials: Object.freeze([]),
        modifiers: Object.freeze([]),
        laterality: null,
        elevation: constraint.subject === name ? constraint.relation : null,
        articulated: false,
        source: 'constraint'
      }));
    }
  }
  const asymmetric = /\basymmetr/i.test(text) || parts.some(part => part.modifiers.includes('uneven')) ||
    new Set(parts.map(part => part.laterality).filter(Boolean)).size > 1;
  const radial = /\bradial/i.test(text);
  const symmetric = !asymmetric && (radial || /\bsymmetr/i.test(text) || parts.some(part => part.modifiers.includes('equal')));
  const articulations = unique([
    ...parts.filter(part => part.articulated).map(part => part.name),
    ...(/\bhinged\b/i.test(text) ? parts.filter(part => /\bhinged\b/i.test(part.source)).map(part => part.name) : [])
  ], 12);
  const motions = [];
  const motionMatch = text.match(/\b(?:slow|gentle)?\s*([a-z]+(?:ing)?)\s+(?:motion|rotation)\s+of\s+(?:the\s+)?(?:[a-z][a-z-]{2,}\s+)?([a-z][a-z-]{2,}s?)\b/i)
    || text.match(/\b([a-z]+ing)\s+motion\s+of\s+(?:the\s+)?(?:[a-z][a-z-]{2,}\s+)?([a-z][a-z-]{2,}s?)\b/i);
  if (motionMatch) {
    motions.push(Object.freeze({
      kind: String(motionMatch[1]).toLowerCase(),
      subject: singular(motionMatch[2])
    }));
  } else if (/\b(?:motion|move|moving|walk|scan(?:ning)?|puls(?:e|ing)|rotat(?:e|ion)|sway)\b/i.test(text)) {
    motions.push(Object.freeze({
      kind: 'requested_motion',
      subject: articulations[0] ?? parts[0]?.name ?? null
    }));
  }
  return Object.freeze({
    schema: 'nyaninja/creative-structural-requirements/v1',
    source: 'owner_requirements',
    assumedHumanoid: false,
    recipeUsed: false,
    parts: Object.freeze(parts.slice(0, 16)),
    relationships: Object.freeze(constraints.filter(item => item.object).slice(0, 16)),
    constraints: Object.freeze(constraints),
    symmetry: Object.freeze({
      asymmetric,
      symmetric,
      radial,
      equalParts: Object.freeze(parts.filter(part => /\bequal\b/.test(part.source) && (part.count == null || part.count > 1)).map(part => part.name))
    }),
    articulations: Object.freeze(articulations),
    motions: Object.freeze(motions.slice(0, 8)),
    materials: Object.freeze(unique(parts.flatMap(part => part.materials), 16))
  });
}

export function deriveCreativeRequirements(requirements = '') {
  const text = String(requirements ?? '').slice(0, 4000);
  const words = tokens(text);
  const askedLimbs = text.match(new RegExp('\\b(\\d+)\\s+(?:[\\p{L}\\p{N}-]+\\s+){0,3}' + LIMB_NOUN + '\\b', 'iu'))
    || text.match(new RegExp('\\b(two|three|four|five|six|seven|eight|nine|ten)\\s+(?:[\\p{L}\\p{N}-]+\\s+){0,3}' + LIMB_NOUN + '\\b', 'iu'));
  const limbCount = askedLimbs
    ? (Number(askedLimbs[1]) || LIMB_WORDS[String(askedLimbs[1]).toLowerCase()] || null)
    : null;
  const structural = deriveStructuralRequirements(text);
  return Object.freeze({
    schema: 'nyaninja/creative-requirements/v1',
    source: 'owner_requirements',
    original: text.length > 0,
    assumedHumanoid: false,
    recipeRejected: RECIPE_TERMS.test(text),
    requested: Object.freeze({
      silhouette: unique(words.filter(word => stemMatch(word, ['silhouett', 'profile', 'outline', 'shape', 'mass']))),
      mood: unique(words.filter(word => stemMatch(word, ['dark', 'fantasy', 'ancient', 'sacred', 'brutal', 'elegant', 'ritual', 'abyss']))),
      materials: unique([
        ...words.filter(word => stemMatch(word, ['metal', 'bone', 'stone', 'hide', 'chitin', 'cloth', 'obsidian', 'gold', 'rust', 'crystal', 'armor', 'organic', 'layer', 'iron', 'steel', 'wood', 'glass', 'translucent'])),
        ...structural.materials
      ]),
      motion: unique(words.filter(word => stemMatch(word, ['walk', 'crawl', 'slither', 'fly', 'hover', 'strike', 'idle', 'attack', 'swim', 'weight', 'scan', 'sway', 'motion', 'move', 'pulse', 'rotation']))),
      anatomy: unique(words.filter(word => stemMatch(word, ['anatom', 'limb', 'appendage', 'nonhuman', 'morpholog', 'joint', 'transition', 'stilt']))),
      articulation: unique(words.filter(word => /^(?:rig|rigged|rigging|articul\w*|joints?|weights?|deform\w*|hinge|hinged)$/i.test(word))),
      production: unique(words.filter(word => stemMatch(word, ['cinematic', 'layer', 'material', 'uv', 'topology', 'studio', 'interactive']))),
      limbCount
    }),
    structural,
    identityHints: Object.freeze(unique(words, 24))
  });
}

export function requiresNeuralCreativeProduction(requirements = '') {
  const text = String(requirements ?? '');
  const originalAsset = /\b(?:original|distinctive|cinematic)\b/i.test(text);
  const organicForm = /\b(?:organic|anatomy|creature|boss|slutboss|organism|morphology|nonhumanoid|character|sculpt)\b/i.test(text);
  const neuralForm = /\b(?:organic|creature|boss|slutboss|organism|morphology|nonhumanoid|sculpt)\b/i.test(text);
  const production = /\b(?:material|armor|animation|attack|rig|silhouette|layered)\b/i.test(text);
  return neuralForm || (originalAsset && organicForm) || (organicForm && production);
}

export function projectCreativeProductionIntent({
  requirements = '',
  dna = null
} = {}) {
  const derived = deriveCreativeRequirements(requirements);
  const prior = isRecord(dna) && dna.schema === 'nyaninja.asset-dna/v1' ? dna : null;
  return Object.freeze({
    schema: 'nyaninja/creative-production-intent/v1',
    source: 'mission_requirements',
    authority: 'mission_requirements',
    assetDnaBound: Boolean(prior),
    assumedHumanoid: false,
    recipeUsed: false,
    neuralRequired: requiresNeuralCreativeProduction(requirements),
    concepts: Object.freeze({
      original: derived.original,
      views: Object.freeze(['front', 'side', 'three-quarter'])
    }),
    anatomy: derived.requested.anatomy,
    silhouette: derived.requested.silhouette,
    materials: derived.requested.materials,
    articulation: derived.requested.articulation,
    motion: derived.requested.motion,
    structural: derived.structural,
    production: derived.requested.production,
    preserve: prior ? Object.freeze({
      assetId: prior.revision?.assetId ?? null,
      glbSha256: prior.revision?.glbSha256 ?? null,
      joints: Object.freeze((prior.joints ?? []).map(item => item.name).slice(0, 32)),
      clips: Object.freeze((prior.clips ?? []).map(item => item.name).slice(0, 16)),
      materials: Object.freeze((prior.materials ?? []).map(item => item.name).slice(0, 16))
    }) : null,
    identityHints: derived.identityHints
  });
}

export function deriveCreativeIdentity({
  requirements = '',
  observation = null,
  artifact = null,
  references = []
} = {}) {
  const derived = deriveCreativeRequirements(requirements);
  const objects = Array.isArray(observation?.objects) ? observation.objects : [];
  const meshes = objects.filter(item => item?.type === 'MESH');
  const armatures = objects.filter(item => item?.type === 'ARMATURE');
  const bones = armatures.flatMap(item => Array.isArray(item.bones) ? item.bones : []);
  const materials = unique(meshes.flatMap(item => Array.isArray(item.materials) ? item.materials : []), 32);
  const bounds = isRecord(observation?.bounds) ? observation.bounds : null;
  const joints = Array.isArray(artifact?.joints) ? artifact.joints : bones.map(bone => bone.name);
  const body = {
    schema: CREATIVE_IDENTITY_SCHEMA,
    requirements: derived,
    silhouette: {
      source: bounds ? 'observed_bounds' : 'unobserved',
      bounds: bounds,
      meshCount: meshes.length,
      occupancyHint: typeof observation?.silhouetteOccupancy === 'number' ? observation.silhouetteOccupancy : null
    },
    proportions: bounds ? {
      width: bounds.width ?? null,
      depth: bounds.depth ?? null,
      height: bounds.height ?? null
    } : null,
    anatomy: {
      assumedHumanoid: false,
      meshRegions: meshes.map(item => item.name).slice(0, 32),
      structuralRelationships: bones.slice(0, 96).map(bone => ({
        name: bone.name,
        parent: bone.parent ?? null
      })),
      observedLimbLikeBones: bones.filter(bone => bone.parent).length
    },
    surfaceHierarchy: {
      modifiers: unique(meshes.flatMap(item => Array.isArray(item.modifiers) ? item.modifiers : []), 24),
      uvLayers: unique(meshes.flatMap(item => Array.isArray(item.uvLayers) ? item.uvLayers : []), 16)
    },
    materialRegions: materials,
    articulation: {
      armatureCount: armatures.length,
      joints: joints.slice(0, 96),
      constraints: Array.isArray(observation?.constraints) ? observation.constraints.slice(0, 32) : []
    },
    movement: {
      clips: Array.isArray(observation?.actions) ? observation.actions.map(item => item.name).slice(0, 16) : [],
      requested: derived.requested.motion
    },
    creativeIdentity: {
      original: derived.original && derived.recipeRejected !== true,
      hints: derived.identityHints,
      recipeUsed: false
    },
    referenceProvenance: (Array.isArray(references) ? references : []).slice(0, 8).map(item => ({
      assetId: typeof item?.assetId === 'string' ? item.assetId : null,
      sha256: typeof item?.sha256 === 'string' ? item.sha256 : null
    })),
    visualQuality: 'not_run'
  };
  return Object.freeze({ ...body, digest: digest(body) });
}

export function extendAssetDnaWithCreativeIdentity(dna, identity) {
  if (!isRecord(dna) || dna.schema !== 'nyaninja.asset-dna/v1') throw new Error('ASSET_DNA_INVALID');
  if (!isRecord(identity) || identity.schema !== CREATIVE_IDENTITY_SCHEMA) throw new Error('CREATIVE_IDENTITY_INVALID');
  return Object.freeze({
    ...dna,
    creative: identity,
    verification: Object.freeze({
      ...(dna.verification ?? {}),
      runtime: dna.verification?.runtime ?? 'not_run',
      visual: 'not_run'
    })
  });
}
