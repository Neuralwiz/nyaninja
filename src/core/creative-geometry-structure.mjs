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
  { role: 'shell', noun: '(?:shells?|skal|carapaces?)', pattern: /\b(?:shells?|skal|carapaces?)\b/i, aliases: ['shell', 'skal', 'carapace'] },
  { role: 'sail', noun: '(?:sails?|segel|vanes?)', pattern: /\b(?:sails?|segel|vanes?)\b/i, aliases: ['sail', 'segel', 'membrane', 'vane'] },
  { role: 'spar', noun: '(?:spars?|mast)', pattern: /\b(?:spars?|mast)\b/i, aliases: ['spar', 'mast'] },
  { role: 'stilt', noun: '(?:stilts?|legs?|limbs?|ben)', pattern: /\b(?:stilts?|legs?|limbs?|ben)\b/i, aliases: ['stilt', 'leg', 'limb', 'ben', 'support'] },
  { role: 'wing', noun: 'wings?', pattern: /\bwings?\b/i, aliases: ['wing'] },
  { role: 'tentacle', noun: 'tentacles?', pattern: /\btentacles?\b/i, aliases: ['tentacle'] },
  { role: 'feeler', noun: 'feelers?', pattern: /\bfeelers?\b/i, aliases: ['feeler', 'antenna'] },
  { role: 'claw', noun: 'claws?', pattern: /\bclaws?\b/i, aliases: ['claw', 'pincer'] },
  { role: 'armor', noun: '(?:armor|armour)', pattern: /\b(?:armor|armour)\b/i, aliases: ['armor', 'armour', 'plate'] }
]);

const BODY_ROLES = Object.freeze(['hull', 'shell']);
const APPENDAGE_ROLES = Object.freeze(['stilt', 'wing', 'tentacle', 'feeler', 'claw', 'sail', 'armor']);

function countBefore(text, noun) {
  const source = String(text ?? '');
  const match = source.match(new RegExp(
    '\\b(\\d+|two|three|four|five|six|seven|eight|nine|ten)\\s+(?:(?!\\d|two|three|four|five|six|seven|eight|nine|ten|wings?|legs?|stilts?|limbs?|hulls?|sails?|shells?|feelers?|claws?|vanes?|carapaces?)[\\p{L}\\p{N}-]+\\s+){0,3}' + noun + '\\b',
    'iu'
  ));
  if (!match) return 1;
  return Number(match[1]) || COUNT_WORDS[String(match[1]).toLowerCase()] || 1;
}

function materialFor(text, part) {
  const source = String(text ?? '');
  const nouns = [part.role, ...(part.aliases ?? [])].join('|');
  const assigned = source.match(new RegExp(
    '\\b([\\p{L}\\p{N}-]+(?:\\s+[\\p{L}\\p{N}-]+){0,2})\\s+on the (?:' + nouns + ')\\b',
    'iu'
  ));
  return assigned ? assigned[1].toLowerCase() : null;
}

const ROLE_NOUN = '(hull|shell|sail|spar|stilt|wing|tentacle|feeler|claw|armor|skal|segel|carapace|vane)';

function canonicalRole(token) {
  const value = String(token ?? '').toLowerCase();
  const part = PARTS.find(item => item.role === value || item.aliases.includes(value));
  return part ? part.role : value;
}

function extractRelations(text) {
  const source = String(text ?? '');
  const relations = [];
  const aboveAt = source.search(/\b(?:above|över)\b/i);
  if (aboveAt >= 0) {
    const before = source.slice(Math.max(0, aboveAt - 40), aboveAt);
    const after = source.slice(aboveAt, aboveAt + 32);
    const subject = [...before.matchAll(new RegExp('\\b' + ROLE_NOUN + '\\b', 'gi'))].at(-1)?.[1];
    const object = after.match(new RegExp('\\b(?:the\\s+)?' + ROLE_NOUN + '\\b', 'i'))?.[1];
    if (subject && object && canonicalRole(subject) !== canonicalRole(object)) {
      relations.push({ subject: canonicalRole(subject), relation: 'above', object: canonicalRole(object) });
    }
  }
  if (/\bhull\b[^.]{0,40}\b(?:offset to the left|to the left|vänster)\b/i.test(source) ||
      /\b(?:left|vänster)\b[^.]{0,24}\bhull\b/i.test(source)) {
    relations.push({ subject: 'hull', relation: 'left_of', object: 'sail' });
  }
  if (/\bsail\b[^.]{0,40}\b(?:on the right|to the right|höger)\b/i.test(source)) {
    relations.push({ subject: 'sail', relation: 'right_of', object: 'hull' });
  }
  const body = /\b(?:carapace|shell|hull)\b/i.test(source)
    ? (/\bcarapace|shell\b/i.test(source) ? 'shell' : 'hull')
    : null;
  if (body && /\bfeelers?\b[^.]{0,40}\b(?:on the left|to the left|vänster)\b/i.test(source)) {
    relations.push({ subject: 'feeler', relation: 'left_of', object: body });
  }
  if (body && /\bclaws?\b[^.]{0,40}\b(?:on the right|to the right|höger)\b/i.test(source)) {
    relations.push({ subject: 'claw', relation: 'right_of', object: body });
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
      material: materialFor(text, part),
      organic: /\borganic|translucent|hide|membrane\b/i.test(text) && (part.role === 'sail' || part.role === 'shell')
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
      rig: derived.requested.limbCount != null || derived.requested.articulation.length > 0 ||
        /\b(?:jointed|articulated|rigged)\b/i.test(text) ||
        parts.some(part => APPENDAGE_ROLES.includes(part.role) && part.role !== 'sail' && part.role !== 'armor'),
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
  if (Array.isArray(object?.worldBounds?.center) && object.worldBounds.center.length >= 3) {
    return object.worldBounds.center;
  }
  if (Array.isArray(object?.worldLocation) && object.worldLocation.length >= 3) return object.worldLocation;
  return null;
}

function boundsOf(object) {
  const bounds = object?.worldBounds;
  if (!bounds || !Array.isArray(bounds.min) || !Array.isArray(bounds.max) || bounds.min.length < 3 || bounds.max.length < 3) {
    return null;
  }
  return bounds;
}

function geometryMeasured(object) {
  if (object?.type === 'BONE') return Array.isArray(locationOf(object));
  return Number(object?.vertices) > 0 && boundsOf(object) != null && typeof object?.meshIdentity === 'string' &&
    object.meshIdentity.length === 64;
}

function aabbGap(a, b) {
  const dx = Math.max(0, Math.max(a.min[0] - b.max[0], b.min[0] - a.max[0]));
  const dy = Math.max(0, Math.max(a.min[1] - b.max[1], b.min[1] - a.max[1]));
  const dz = Math.max(0, Math.max(a.min[2] - b.max[2], b.min[2] - a.max[2]));
  return Math.hypot(dx, dy, dz);
}

function boundSize(bounds) {
  if (!bounds?.size) {
    if (!bounds) return 0;
    return Math.hypot(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]);
  }
  return Math.hypot(bounds.size[0], bounds.size[1], bounds.size[2]);
}

function pointInExpandedBounds(point, bounds, pad) {
  if (!Array.isArray(point) || !bounds) return false;
  return point[0] >= bounds.min[0] - pad && point[0] <= bounds.max[0] + pad &&
    point[1] >= bounds.min[1] - pad && point[1] <= bounds.max[1] + pad &&
    point[2] >= bounds.min[2] - pad && point[2] <= bounds.max[2] + pad;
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
  glbSha256 = null,
  motionSamples = null
} = {}) {
  const geometry = structure ?? deriveCreativeGeometryStructure(requirements);
  const empty = {
    schema: CREATIVE_STRUCTURE_SATISFACTION_SCHEMA,
    doctorStatus: doctorStatus ?? 'not_run',
    doctorPassIsNotRequirementSatisfaction: true,
    visualQuality: 'not_run',
    missing: Object.freeze([]),
    failedRelations: Object.freeze([]),
    failedConnections: Object.freeze([]),
    measurements: Object.freeze({}),
    repairDefects: Object.freeze([]),
    matchedParts: Object.freeze({}),
    requirementsDigest: creativeRequirementsDigest(requirements),
    structureDigest: creativeStructureDigest(requirements),
    glbSha256: typeof glbSha256 === 'string' ? glbSha256 : null,
    sceneDigest: typeof observation?.sceneDigest === 'string' ? observation.sceneDigest : null
  };
  if (!geometry.required) {
    return Object.freeze({
      ...empty,
      status: 'not_required',
      reason: 'NO_EXPLICIT_STRUCTURAL_REQUIREMENTS'
    });
  }
  const objects = Array.isArray(observation?.objects) ? observation.objects : null;
  if (!objects) {
    return Object.freeze({
      ...empty,
      status: 'not_run',
      reason: 'SCENE_OBSERVATION_MISSING',
      missing: Object.freeze(geometry.parts.map(part => part.role)),
      sceneDigest: null
    });
  }
  const missing = [];
  const matched = {};
  const unmeasured = [];
  for (const part of geometry.parts) {
    const found = matchedObjects(objects, part);
    matched[part.role] = found;
    if (found.length < part.count) missing.push(part.role + ':' + found.length + '/' + part.count);
    if (part.material && found.some(object => !Array.isArray(object.materials) || object.materials.length < 1)) {
      missing.push(part.role + ':material');
    }
    for (const object of found) {
      if (object.type === 'MESH' && !geometryMeasured(object)) unmeasured.push(object.name ?? part.role);
    }
  }
  if (geometry.needs.materials) {
    const meshes = objects.filter(object => object?.type === 'MESH');
    if (meshes.length && meshes.every(object => !Array.isArray(object.materials) || object.materials.length < 1)) {
      missing.push('materials');
    }
  }
  const armatures = objects.filter(object => object?.type === 'ARMATURE' && Array.isArray(object.bones) && object.bones.length > 0);
  const bones = armatures.flatMap(object => object.bones);
  if (geometry.needs.rig && !armatures.length) missing.push('rig');
  const samples = Array.isArray(motionSamples) ? motionSamples
    : Array.isArray(observation?.motionSamples) ? observation.motionSamples : [];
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
  const bodyRole = BODY_ROLES.find(role => (matched[role] ?? []).length);
  const body = bodyRole ? matched[bodyRole][0] : null;
  const bodyBounds = boundsOf(body);
  const failedConnections = [];
  const repairDefects = [];
  const proportions = {};
  if (body && bodyBounds) {
    const threshold = Math.max(0.08, boundSize(bodyBounds) * 0.28);
    for (const role of APPENDAGE_ROLES) {
      for (const part of matched[role] ?? []) {
        const bounds = boundsOf(part);
        if (!bounds) {
          unmeasured.push(part.name ?? role);
          continue;
        }
        const gap = aabbGap(bodyBounds, bounds);
        proportions[part.name] = Number((boundSize(bounds) / Math.max(boundSize(bodyBounds), 1e-6)).toFixed(4));
        if (gap > threshold) {
          failedConnections.push(part.name + '_connected_to_' + body.name + ':gap=' + gap.toFixed(4));
          repairDefects.push(Object.freeze({
            kind: 'unnatural_connection',
            object: part.name,
            parent: body.name,
            gap: Number(gap.toFixed(4))
          }));
        }
      }
    }
  }
  if (geometry.needs.rig && armatures.length) {
    for (const role of [...BODY_ROLES, ...APPENDAGE_ROLES]) {
      for (const mesh of matched[role] ?? []) {
        if (mesh.type !== 'MESH') continue;
        const groups = Array.isArray(mesh.vertexGroups) ? mesh.vertexGroups.map(name => String(name).toLowerCase()) : [];
        const bound = groups.some(group => bones.some(bone => String(bone.name).toLowerCase() === group));
        const weighted = Array.isArray(mesh.weightSummary)
          ? mesh.weightSummary.some(item => item?.sampledVertices > 0 && bones.some(bone => String(bone.name).toLowerCase() === String(item.group ?? '').toLowerCase()))
          : groups.length > 0;
        if (!groups.length || !bound || !weighted) missing.push((mesh.name ?? role) + ':unbound');
        const meshBounds = boundsOf(mesh);
        if (meshBounds) {
          const pad = Math.max(0.05, boundSize(meshBounds) * 0.35);
          const near = bones.some(bone =>
            pointInExpandedBounds(bone.worldHead, meshBounds, pad) || pointInExpandedBounds(bone.worldTail, meshBounds, pad)
          );
          if (!near) missing.push((mesh.name ?? role) + ':joint_away');
        }
      }
    }
  }
  let animationEvidence = geometry.needs.animation ? 'not_run' : 'not_required';
  if (geometry.needs.animation && Array.isArray(observation.actions) && observation.actions.length > 0) {
    if (samples.length < 2) {
      animationEvidence = 'not_run';
    } else {
      const moving = new Set();
      for (let index = 1; index < samples.length; index += 1) {
        const previous = new Map((samples[index - 1].bones ?? []).map(bone => [bone.name, bone]));
        for (const bone of samples[index].bones ?? []) {
          const prior = previous.get(bone.name);
          if (!prior) continue;
          const head = Array.isArray(bone.head) && Array.isArray(prior.head)
            ? Math.hypot(bone.head[0] - prior.head[0], bone.head[1] - prior.head[1], bone.head[2] - prior.head[2]) : 0;
          const tail = Array.isArray(bone.tail) && Array.isArray(prior.tail)
            ? Math.hypot(bone.tail[0] - prior.tail[0], bone.tail[1] - prior.tail[1], bone.tail[2] - prior.tail[2]) : 0;
          if (Math.max(head, tail) > 1e-4) moving.add(bone.name);
        }
      }
      const boundsMoved = samples.some((sample, index) => {
        if (index === 0) return false;
        const prev = samples[index - 1]?.meshBounds;
        const next = sample?.meshBounds;
        if (!prev || !next) return false;
        return Math.abs((next.height ?? 0) - (prev.height ?? 0)) > 1e-4 ||
          Math.abs((next.width ?? 0) - (prev.width ?? 0)) > 1e-4 ||
          Math.abs((next.depth ?? 0) - (prev.depth ?? 0)) > 1e-4;
      });
      animationEvidence = moving.size || boundsMoved ? 'measured' : 'failed';
      if (animationEvidence !== 'measured') missing.push('animation:frozen');
    }
  }
  const measurements = Object.freeze({
    body: body ? Object.freeze({
      name: body.name,
      meshIdentity: body.meshIdentity ?? null,
      bounds: bodyBounds
    }) : null,
    proportions: Object.freeze(proportions),
    identities: Object.freeze(Object.fromEntries(
      Object.entries(matched).map(([role, rows]) => [role, rows.map(row => Object.freeze({
        name: row.name,
        meshIdentity: row.meshIdentity ?? null,
        vertices: row.vertices ?? null,
        bounds: boundsOf(row)
      }))])
    )),
    animationEvidence
  });
  if (unmeasured.length && missing.length === 0 && failedRelations.length === 0 && failedConnections.length === 0) {
    return Object.freeze({
      ...empty,
      status: 'not_run',
      reason: 'GEOMETRY_UNMEASURED',
      missing: Object.freeze([...new Set(unmeasured)].map(name => name + ':unmeasured')),
      matchedParts: Object.freeze(Object.fromEntries(
        Object.entries(matched).map(([role, rows]) => [role, rows.map(row => row.name)])
      )),
      measurements
    });
  }
  const pendingMotion = geometry.needs.animation && animationEvidence === 'not_run' &&
    missing.length === 0 && failedRelations.length === 0 && failedConnections.length === 0 && unmeasured.length === 0;
  if (pendingMotion) {
    return Object.freeze({
      ...empty,
      status: 'not_run',
      reason: 'MOTION_SAMPLES_MISSING',
      matchedParts: Object.freeze(Object.fromEntries(
        Object.entries(matched).map(([role, rows]) => [role, rows.map(row => row.name)])
      )),
      measurements
    });
  }
  const satisfied = missing.length === 0 && failedRelations.length === 0 && failedConnections.length === 0 &&
    unmeasured.length === 0;
  return Object.freeze({
    ...empty,
    status: satisfied ? 'passed' : 'failed',
    reason: satisfied ? 'OBSERVED_STRUCTURE_MATCHES_BRIEF' : 'OBSERVED_STRUCTURE_MISMATCH',
    missing: Object.freeze([...missing, ...unmeasured.map(name => name + ':unmeasured')]),
    failedRelations: Object.freeze(failedRelations),
    failedConnections: Object.freeze(failedConnections),
    repairDefects: Object.freeze(repairDefects),
    measurements,
    matchedParts: Object.freeze(Object.fromEntries(
      Object.entries(matched).map(([role, rows]) => [role, rows.map(row => row.name)])
    ))
  });
}

export function structureRequiresObservation(requirements = '') {
  return deriveCreativeGeometryStructure(requirements).required === true;
}
