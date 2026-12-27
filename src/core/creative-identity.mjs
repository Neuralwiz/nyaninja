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

export function deriveCreativeRequirements(requirements = '') {
  const text = String(requirements ?? '').slice(0, 4000);
  const words = tokens(text);
  const askedLimbs = text.match(new RegExp('\\b(\\d+)\\s+(?:[\\p{L}\\p{N}-]+\\s+){0,3}' + LIMB_NOUN + '\\b', 'iu'))
    || text.match(new RegExp('\\b(two|three|four|five|six|seven|eight|nine|ten)\\s+(?:[\\p{L}\\p{N}-]+\\s+){0,3}' + LIMB_NOUN + '\\b', 'iu'));
  const limbCount = askedLimbs
    ? (Number(askedLimbs[1]) || LIMB_WORDS[String(askedLimbs[1]).toLowerCase()] || null)
    : null;
  return Object.freeze({
    schema: 'nyaninja/creative-requirements/v1',
    source: 'owner_requirements',
    original: text.length > 0,
    assumedHumanoid: false,
    recipeRejected: RECIPE_TERMS.test(text),
    requested: Object.freeze({
      silhouette: unique(words.filter(word => stemMatch(word, ['silhouett', 'profile', 'outline', 'shape', 'mass']))),
      mood: unique(words.filter(word => stemMatch(word, ['dark', 'fantasy', 'ancient', 'sacred', 'brutal', 'elegant', 'ritual', 'abyss']))),
      materials: unique(words.filter(word => stemMatch(word, ['metal', 'bone', 'stone', 'hide', 'chitin', 'cloth', 'obsidian', 'gold', 'rust', 'crystal', 'armor', 'organic', 'layer']))),
      motion: unique(words.filter(word => stemMatch(word, ['walk', 'crawl', 'slither', 'fly', 'hover', 'strike', 'idle', 'attack', 'swim', 'weight', 'scan', 'sway', 'motion', 'move']))),
      anatomy: unique(words.filter(word => stemMatch(word, ['anatom', 'limb', 'appendage', 'nonhuman', 'morpholog', 'joint', 'transition', 'stilt']))),
      articulation: unique(words.filter(word => /^(?:rig|rigged|rigging|articul\w*|joints?|weights?|deform\w*)$/i.test(word))),
      production: unique(words.filter(word => stemMatch(word, ['cinematic', 'layer', 'material', 'uv', 'topology', 'studio', 'interactive']))),
      limbCount
    }),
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
