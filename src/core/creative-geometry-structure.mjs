/**
 * Requirement-derived geometry structure, construction composition and
 * observation-bound satisfaction. This is not a creature recipe and not a
 * second planner. A valid GLB does not imply the brief was satisfied.
 */
import { createHash } from 'node:crypto';
import { deriveCreativeRequirements } from './creative-identity.mjs';
import { planAlgorithmComposition } from './algorithm-composition.mjs';
import { BLENDER_BRIDGE_OPS } from './blender-operations.mjs';

export const CREATIVE_GEOMETRY_STRUCTURE_SCHEMA = 'nyaninja/creative-geometry-structure/v1';
export const CREATIVE_STRUCTURE_SATISFACTION_SCHEMA = 'nyaninja/creative-structure-satisfaction/v1';

const COUNT_WORDS = Object.freeze({
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10
});

const PARTS = Object.freeze([
  { role: 'hull', noun: 'hulls?', pattern: /\b(?:hulls?|mechanical hull)\b/i, aliases: ['hull', 'body', 'chassis'] },
  { role: 'shell', noun: '(?:shells?|skal)', pattern: /\b(?:shells?|skal)\b/i, aliases: ['shell', 'skal', 'carapace'] },
  { role: 'sail', noun: '(?:sails?|segel)', pattern: /\b(?:sails?|segel)\b/i, aliases: ['sail', 'segel', 'membrane'] },
  { role: 'spar', noun: '(?:spars?|mast)', pattern: /\b(?:spars?|mast)\b/i, aliases: ['spar', 'mast'] },
  { role: 'stilt', noun: '(?:stilts?|legs?|limbs?|ben)', pattern: /\b(?:stilts?|legs?|limbs?|ben)\b/i, aliases: ['stilt', 'leg', 'limb', 'ben', 'support'] },
  { role: 'wing', noun: 'wings?', pattern: /\bwings?\b/i, aliases: ['wing'] },
  { role: 'tentacle', noun: 'tentacles?', pattern: /\btentacles?\b/i, aliases: ['tentacle'] },
  { role: 'armor', noun: '(?:armor|armour)', pattern: /\b(?:armor|armour)\b/i, aliases: ['armor', 'armour', 'plate'] }
]);

function countBefore(text, noun) {
  const source = String(text ?? '');
  const match = source.match(new RegExp(
    '\\b(\\d+|two|three|four|five|six|seven|eight|nine|ten)\\s+(?:(?!\\d|two|three|four|five|six|seven|eight|nine|ten|wings?|legs?|stilts?|limbs?|hulls?|sails?|shells?)[\\p{L}\\p{N}-]+\\s+){0,3}' + noun + '\\b',
    'iu'
  ));
  if (!match) return 1;
  return Number(match[1]) || COUNT_WORDS[String(match[1]).toLowerCase()] || 1;
}

function materialFor(text, role) {
  const source = String(text ?? '');
  const assigned = source.match(new RegExp(
    '\\b([\\p{L}\\p{N}-]+(?:\\s+[\\p{L}\\p{N}-]+){0,2})\\s+on the ' + role + '\\b',
    'iu'
  ));
  return assigned ? assigned[1].toLowerCase() : null;
}

const ROLE_NOUN = '(hull|shell|sail|spar|stilt|wing|tentacle|armor|skal|segel)';

function extractRelations(text) {
  const source = String(text ?? '');
  const relations = [];
  const aboveAt = source.search(/\b(?:above|över)\b/i);
  if (aboveAt >= 0) {
    const before = source.slice(Math.max(0, aboveAt - 40), aboveAt);
    const after = source.slice(aboveAt, aboveAt + 32);
    const subject = [...before.matchAll(new RegExp('\\b' + ROLE_NOUN + '\\b', 'gi'))].at(-1)?.[1];
    const object = after.match(new RegExp('\\b(?:the\\s+)?' + ROLE_NOUN + '\\b', 'i'))?.[1];
    if (subject && object && subject.toLowerCase() !== object.toLowerCase()) {
      relations.push({ subject: subject.toLowerCase(), relation: 'above', object: object.toLowerCase() });
    }
  }
  if (/\bhull\b[^.]{0,40}\b(?:offset to the left|to the left|vänster)\b/i.test(source) ||
      /\b(?:left|vänster)\b[^.]{0,24}\bhull\b/i.test(source)) {
    relations.push({ subject: 'hull', relation: 'left_of', object: 'sail' });
  }
  if (/\bsail\b[^.]{0,40}\b(?:on the right|to the right|höger)\b/i.test(source)) {
    relations.push({ subject: 'sail', relation: 'right_of', object: 'hull' });
  }
  return relations;
}

export function deriveCreativeGeometryStructure(requirements = '') {
  const text = String(requirements ?? '').slice(0, 4000);
  const derived = deriveCreativeRequirements(text);
  const parts = [];
  for (const part of PARTS) {
    if (!part.pattern.test(text)) continue;
    const count = countBefore(text, part.noun);
    parts.push(Object.freeze({
      role: part.role,
      count: Math.max(1, count),
      aliases: part.aliases,
      material: materialFor(text, part.role),
      organic: /\borganic|translucent|hide\b/i.test(text) && (part.role === 'sail' || part.role === 'shell')
    }));
  }
  const relations = extractRelations(text).filter(relation =>
    parts.some(part => part.role === relation.subject || part.aliases.includes(relation.subject)) &&
    parts.some(part => part.role === relation.object || part.aliases.includes(relation.object))
  );
  const required = parts.length > 0 || relations.length > 0;
  return Object.freeze({
    schema: CREATIVE_GEOMETRY_STRUCTURE_SCHEMA,
    source: 'owner_requirements',
    assumedHumanoid: false,
    recipeUsed: false,
    required,
    parts: Object.freeze(parts),
    relations: Object.freeze(relations),
    needs: Object.freeze({
      materials: derived.requested.materials.length > 0 || parts.some(part => part.material),
      rig: derived.requested.limbCount != null || derived.requested.articulation.length > 0,
      animation: derived.requested.motion.length > 0 ||
        /\b(?:motion|move|moving|walk|stride|sway(?:ing)?|scan(?:ning)?)\b/i.test(text)
    }),
    limbCount: derived.requested.limbCount
  });
}

function candidatePhases(structure, operations) {
  const ops = new Set(Array.isArray(operations) ? operations : BLENDER_BRIDGE_OPS);
  const phases = [];
  const geometryOps = structure.parts.some(part => part.organic)
    ? ['add_metaball', 'add_curve', 'add_primitive'].filter(name => ops.has(name))
    : ['add_primitive', 'add_curve', 'add_metaball'].filter(name => ops.has(name));
  if (structure.parts.length) {
    phases.push(Object.freeze({
      phase: 'construct_geometry',
      outcome: 'named_parts',
      operations: Object.freeze(geometryOps),
      parts: Object.freeze(structure.parts.map(part => part.role + ':' + part.count))
    }));
  }
  if (structure.needs.materials && ops.has('add_material')) {
    phases.push(Object.freeze({
      phase: 'assign_materials',
      outcome: 'part_materials',
      operations: Object.freeze(['add_material', 'uv_unwrap'].filter(name => ops.has(name)))
    }));
  }
  if (structure.needs.rig && ops.has('add_armature') && ops.has('bind_mesh')) {
    phases.push(Object.freeze({
      phase: 'articulate',
      outcome: 'bound_rig',
      operations: Object.freeze(['add_armature', 'bind_mesh'])
    }));
  }
  if (structure.needs.animation && ops.has('add_action')) {
    phases.push(Object.freeze({
      phase: 'author_motion',
      outcome: 'clip',
      operations: Object.freeze(['add_action', 'sample_motion'].filter(name => ops.has(name)))
    }));
  }
  if (ops.has('inspect') || ops.has('export_glb')) {
    phases.push(Object.freeze({
      phase: 'observe_and_export',
      outcome: 'bound_observation',
      operations: Object.freeze(['inspect', 'export_glb'].filter(name => ops.has(name)))
    }));
  }
  return phases;
}

export function planCreativeConstructionComposition({
  requirements = '',
  structure = null,
  blenderOperations = BLENDER_BRIDGE_OPS,
  algorithmSteps = []
} = {}) {
  const geometry = structure ?? deriveCreativeGeometryStructure(requirements);
  const phases = candidatePhases(geometry, blenderOperations);
  const steps = Array.isArray(algorithmSteps) ? algorithmSteps : [];
  let composition = null;
  let status = 'not_run';
  let reason = 'NO_INDEPENDENTLY_VERIFIED_CONSTRUCTION_ALGORITHMS';
  if (steps.length >= 2 && steps.length <= 4) {
    try {
      composition = planAlgorithmComposition({
        steps,
        resourceBudget: { timeoutMs: 180_000 },
        allowedEffects: ['workspace.read', 'workspace.write', 'application.mutate']
      });
      status = 'planned';
      reason = 'VERIFIED_PARENTS_COMPOSED';
    } catch (error) {
      status = 'failed';
      reason = String(error?.message ?? error).slice(0, 80);
    }
  } else if (steps.length > 0) {
    status = 'not_run';
    reason = 'COMPOSITION_STEP_COUNT_UNSUPPORTED';
  }
  return Object.freeze({
    schema: 'nyaninja/creative-construction-composition/v1',
    structure: geometry,
    phases: Object.freeze(phases),
    composition,
    status,
    reason,
    parentVerificationInherited: false,
    requiresIndependentVerification: true,
    grantsPermission: false,
    recipeUsed: false
  });
}

function objectMatches(object, part) {
  const name = String(object?.name ?? '').toLowerCase();
  return part.aliases.some(alias => name.includes(alias));
}

function matchedObjects(objects, part) {
  const meshes = objects.filter(object => object?.type === 'MESH' && objectMatches(object, part));
  if (meshes.length || part.role !== 'spar') return meshes;
  return objects.flatMap(object => object?.type === 'ARMATURE' && Array.isArray(object.bones)
    ? object.bones.filter(bone => String(bone?.name ?? '').toLowerCase().includes('spar')).map(bone => ({
      name: bone.name,
      type: 'BONE',
      worldLocation: Array.isArray(bone.worldTail) ? bone.worldTail : bone.worldHead,
      location: Array.isArray(bone.worldTail) ? bone.worldTail : bone.worldHead
    }))
    : []);
}

function locationOf(object) {
  if (Array.isArray(object?.worldLocation) && object.worldLocation.length >= 3) return object.worldLocation;
  return null;
}

export function creativeRequirementsDigest(requirements = '') {
  return createHash('sha256').update(String(requirements ?? '')).digest('hex');
}

export function creativeStructureDigest(requirements = '') {
  const structure = deriveCreativeGeometryStructure(requirements);
  return createHash('sha256').update(JSON.stringify({
    parts: structure.parts.map(part => [part.role, part.count, part.material]),
    relations: structure.relations,
    needs: structure.needs
  })).digest('hex');
}

export function evaluateCreativeStructureSatisfaction({
  requirements = '',
  structure = null,
  observation = null,
  doctorStatus = null,
  glbSha256 = null
} = {}) {
  const geometry = structure ?? deriveCreativeGeometryStructure(requirements);
  if (!geometry.required) {
    return Object.freeze({
      schema: CREATIVE_STRUCTURE_SATISFACTION_SCHEMA,
      status: 'not_required',
      reason: 'NO_EXPLICIT_STRUCTURAL_REQUIREMENTS',
      doctorStatus: doctorStatus ?? 'not_run',
      visualQuality: 'not_run',
      missing: Object.freeze([]),
      failedRelations: Object.freeze([]),
      requirementsDigest: creativeRequirementsDigest(requirements),
      structureDigest: creativeStructureDigest(requirements),
      glbSha256: typeof glbSha256 === 'string' ? glbSha256 : null,
      sceneDigest: typeof observation?.sceneDigest === 'string' ? observation.sceneDigest : null
    });
  }
  const objects = Array.isArray(observation?.objects) ? observation.objects : null;
  if (!objects) {
    return Object.freeze({
      schema: CREATIVE_STRUCTURE_SATISFACTION_SCHEMA,
      status: 'not_run',
      reason: 'SCENE_OBSERVATION_MISSING',
      doctorStatus: doctorStatus ?? 'not_run',
      visualQuality: 'not_run',
      missing: Object.freeze(geometry.parts.map(part => part.role)),
      failedRelations: Object.freeze([]),
      requirementsDigest: creativeRequirementsDigest(requirements),
      structureDigest: creativeStructureDigest(requirements),
      glbSha256: typeof glbSha256 === 'string' ? glbSha256 : null,
      sceneDigest: null
    });
  }
  const missing = [];
  const matched = {};
  for (const part of geometry.parts) {
    const found = matchedObjects(objects, part);
    matched[part.role] = found;
    if (found.length < part.count) missing.push(part.role + ':' + found.length + '/' + part.count);
    if (part.material && found.some(object => !Array.isArray(object.materials) || object.materials.length < 1)) {
      missing.push(part.role + ':material');
    }
  }
  if (geometry.needs.materials) {
    const meshes = objects.filter(object => object?.type === 'MESH');
    if (meshes.length && meshes.every(object => !Array.isArray(object.materials) || object.materials.length < 1)) {
      missing.push('materials');
    }
  }
  if (geometry.needs.rig && !objects.some(object => object?.type === 'ARMATURE' && Array.isArray(object.bones) && object.bones.length > 0)) {
    missing.push('rig');
  }
  if (geometry.needs.animation && !(Array.isArray(observation.actions) && observation.actions.length > 0)) {
    missing.push('animation');
  }
  const failedRelations = [];
  for (const relation of geometry.relations) {
    const subject = (matched[relation.subject] ?? matchedObjects(objects, { aliases: [relation.subject] }))[0];
    const object = (matched[relation.object] ?? matchedObjects(objects, { aliases: [relation.object] }))[0];
    const a = locationOf(subject);
    const b = locationOf(object);
    if (!a || !b) {
      failedRelations.push(relation.subject + '_' + relation.relation + '_' + relation.object + ':unobserved');
      continue;
    }
    const ok = relation.relation === 'above' ? a[2] > b[2]
      : relation.relation === 'left_of' ? a[0] < b[0]
        : relation.relation === 'right_of' ? a[0] > b[0]
          : false;
    if (!ok) failedRelations.push(relation.subject + '_' + relation.relation + '_' + relation.object);
  }
  const satisfied = missing.length === 0 && failedRelations.length === 0;
  return Object.freeze({
    schema: CREATIVE_STRUCTURE_SATISFACTION_SCHEMA,
    status: satisfied ? 'passed' : 'failed',
    reason: satisfied ? 'OBSERVED_STRUCTURE_MATCHES_BRIEF' : 'OBSERVED_STRUCTURE_MISMATCH',
    doctorStatus: doctorStatus ?? 'not_run',
    doctorPassIsNotRequirementSatisfaction: true,
    visualQuality: 'not_run',
    missing: Object.freeze(missing),
    failedRelations: Object.freeze(failedRelations),
    matchedParts: Object.freeze(Object.fromEntries(
      Object.entries(matched).map(([role, rows]) => [role, rows.map(row => row.name)])
    )),
    sceneDigest: typeof observation.sceneDigest === 'string' ? observation.sceneDigest : null,
    requirementsDigest: creativeRequirementsDigest(requirements),
    structureDigest: creativeStructureDigest(requirements),
    glbSha256: typeof glbSha256 === 'string' ? glbSha256 : null
  });
}

export function structureRequiresObservation(requirements = '') {
  return deriveCreativeGeometryStructure(requirements).required === true;
}
