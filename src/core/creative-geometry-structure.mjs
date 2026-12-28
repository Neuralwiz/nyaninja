/**
 * Requirement-derived geometry structure, construction composition and
 * observation-bound satisfaction. This is not a creature recipe and not a
 * second planner. A valid GLB does not imply the brief was satisfied.
 */
import { createHash } from 'node:crypto';
import { deriveCreativeRequirements, deriveStructuralRequirements } from './creative-identity.mjs';
import { executeAlgorithmComposition, planAlgorithmComposition } from './algorithm-composition.mjs';
import { BLENDER_BRIDGE_OPS } from './blender-operations.mjs';
import { verifyStructuralRequirements } from './creative-structural-verification.mjs';

export const CREATIVE_GEOMETRY_STRUCTURE_SCHEMA = 'nyaninja/creative-geometry-structure/v1';
export const CREATIVE_STRUCTURE_SATISFACTION_SCHEMA = 'nyaninja/creative-structure-satisfaction/v1';

function relationFromConstraint(constraint) {
  if (constraint.kind === 'elevation') {
    return { subject: constraint.subject, relation: constraint.relation, object: constraint.object, kind: 'elevation' };
  }
  if (constraint.kind === 'laterality') {
    return {
      subject: constraint.subject,
      relation: constraint.relation === 'left' ? 'left_of' : 'right_of',
      object: constraint.object,
      kind: 'laterality'
    };
  }
  if (constraint.kind === 'extent') {
    return { subject: constraint.subject, relation: 'farther_than', object: constraint.object, kind: 'extent' };
  }
  if (['ground_contact', 'non_penetration', 'connected', 'suspended'].includes(constraint.kind)) {
    return {
      subject: constraint.subject,
      relation: constraint.relation,
      object: constraint.object,
      kind: constraint.kind
    };
  }
  return {
    subject: constraint.subject,
    relation: constraint.relation ?? constraint.kind,
    object: constraint.object,
    kind: constraint.kind ?? 'unknown'
  };
}

export function deriveCreativeGeometryStructure(requirements = '') {
  const structural = deriveStructuralRequirements(requirements);
  const text = typeof requirements === 'string' ? requirements : String(requirements?.sourceText ?? requirements?.requirements ?? '');
  const derived = deriveCreativeRequirements(text);
  const parts = structural.parts.map(part => Object.freeze({
    role: part.name,
    id: part.id ?? part.name,
    count: part.count == null ? 1 : part.count,
    countMode: part.countMode ?? (part.count == null ? 'minimum' : 'exact'),
    aliases: Object.freeze([...(part.aliases ?? []), part.name]),
    material: part.materials?.[0] ?? null,
    organic: (part.modifiers ?? []).some(item => item === 'organic' || item === 'translucent' || item === 'soft')
      || /\b(?:organic|organism|creature|hide|sculpt|anatomy)\b/i.test(text),
    branching: (part.modifiers ?? []).some(item => /^(?:tapering|trailing|thin|branching)$/.test(item))
      || /\b(?:limb|branch|root|tentacle|appendage|leg|arm)s?\b/i.test(part.name ?? ''),
    modifiers: Object.freeze([...(part.modifiers ?? [])]),
    source: part.source ?? null
  }));
  const relations = structural.constraints.map(relationFromConstraint);
  const unresolved = structural.unresolved ?? [];
  const required = parts.length > 0 || relations.length > 0 || unresolved.length > 0 ||
    structural.motions.length > 0 || structural.articulations.length > 0;
  return Object.freeze({
    schema: CREATIVE_GEOMETRY_STRUCTURE_SCHEMA,
    source: structural.source,
    assumedHumanoid: false,
    recipeUsed: false,
    required,
    parts: Object.freeze(parts),
    relations: Object.freeze(relations),
    unresolved: Object.freeze(unresolved),
    constraints: structural.constraints,
    needs: Object.freeze({
      materials: (derived.requested?.materials?.length ?? 0) > 0 || parts.some(part => part.material) || structural.materials.length > 0,
      rig: derived.requested?.limbCount != null || (derived.requested?.articulation?.length ?? 0) > 0 || structural.articulations.length > 0,
      animation: (derived.requested?.motion?.length ?? 0) > 0 || structural.motions.length > 0
    }),
    limbCount: derived.requested?.limbCount ?? null,
    structural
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
  if (ops.has('measure_geometry') || ops.has('inspect') || ops.has('export_glb')) {
    phases.push(Object.freeze({
      phase: 'observe_and_export',
      outcome: 'bound_observation',
      operations: Object.freeze(['measure_geometry', 'inspect', 'export_glb'].filter(name => ops.has(name)))
    }));
  }
  return phases;
}

function partTouchesRelation(part, relations, kind) {
  const keys = [part.role, part.id, ...(part.aliases ?? [])].map(value => String(value ?? '').toLowerCase()).filter(Boolean);
  return (Array.isArray(relations) ? relations : []).some(relation => {
    if (relation?.kind !== kind) return false;
    const ends = [relation.subject, relation.object].map(value => String(value ?? '').toLowerCase());
    return ends.some(end => keys.some(key => end.includes(key) || key.includes(end)));
  });
}

function layoutConstructedPart(part, index, count, relations) {
  const ground = partTouchesRelation(part, relations, 'ground_contact');
  const suspended = partTouchesRelation(part, relations, 'suspended');
  const angle = count > 1 ? (index / count) * Math.PI * 2 : 0;
  const radius = count > 1 ? 0.42 : 0;
  const z = ground ? 0.22 : suspended ? 0.78 : 1.15;
  return {
    location: [Number((Math.cos(angle) * radius).toFixed(3)), Number((Math.sin(angle) * radius).toFixed(3)), z],
    scale: ground ? [0.08, 0.08, 0.22] : suspended ? [0.08, 0.08, 0.08] : [0.16, 0.16, 0.28]
  };
}

function instanceName(role, index, count) {
  return count > 1 ? role + String.fromCharCode(65 + index) : role;
}

function layoutPoint(part, index, count) {
  if (part.branching) {
    const angle = (index / Math.max(count, 1)) * Math.PI * 2;
    return [
      Number((Math.cos(angle) * 0.2).toFixed(4)),
      Number((Math.sin(angle) * 0.2).toFixed(4)),
      0.48
    ];
  }
  if (/canopy|sail|crown/i.test(part.role)) return [0, 0, 0.92];
  if (/swollen|surface/i.test(part.role)) return [0.06, -0.04, 0.62];
  return [0, 0, 0.52];
}

function materialArgs(part, objectName) {
  const material = String(part.material ?? '').toLowerCase();
  const organic = part.organic === true;
  const metal = /metal|iron|steel|rust|copper|bronze|gold/.test(material);
  const glass = /glass|crystal|translucent/.test(material) || (part.modifiers ?? []).includes('translucent');
  return {
    name: (part.material || (organic ? 'OrganicSurface' : 'Surface')) + '_' + objectName,
    object: objectName,
    color: metal ? [0.42, 0.28, 0.18] : glass ? [0.55, 0.72, 0.68] : organic ? [0.46, 0.38, 0.28] : [0.62, 0.58, 0.52],
    metallic: metal ? 0.78 : 0.04,
    roughness: metal ? 0.38 : glass ? 0.12 : organic ? 0.56 : 0.48,
    specular: glass ? 0.7 : 0.45,
    subsurface: organic && !metal ? 0.18 : 0,
    transmission: glass ? 0.55 : 0,
    coat: glass ? 0.2 : 0.04,
    ior: glass ? 1.45 : 1.33
  };
}

export function compilePrimitiveConstructionOperations({
  requirements = '',
  structure = null
} = {}) {
  const geometry = structure ?? deriveCreativeGeometryStructure(requirements);
  const operations = [];
  for (const part of geometry.parts) {
    const count = Math.max(1, part.count);
    for (let index = 0; index < count; index += 1) {
      const name = instanceName(part.role, index, count);
      operations.push({ op: 'add_primitive', args: { kind: 'cube', name, semanticId: part.id } });
    }
  }
  operations.push({ op: 'add_material', args: { name: 'Surface' } });
  operations.push({ op: 'inspect', args: {} });
  return Object.freeze({
    schema: 'nyaninja/construction-operations/v1',
    operations: Object.freeze(operations.slice(0, 64)),
    executed: false,
    verification: 'not_run',
    qualityPath: 'primitive_baseline'
  });
}

export function compileConstructionOperations({
  requirements = '',
  structure = null,
  algorithms = [],
  lod = 1
} = {}) {
  const geometry = structure ?? deriveCreativeGeometryStructure(requirements);
  const selected = Array.isArray(algorithms) ? algorithms : [];
  const operations = [{ op: 'reset_scene', args: {} }];
  const detail = lod <= 0 ? 2 : lod >= 2 ? 0 : 1;
  for (const part of geometry.parts) {
    const explicit = selected.find(item => item.part === part.role)?.operation ?? null;
    const choice = explicit
      ?? (part.branching ? 'add_curve' : part.organic ? 'add_metaball' : 'add_primitive');
    const count = Math.max(1, part.count);
    for (let index = 0; index < count; index += 1) {
      const name = instanceName(part.role, index, count);
      const physical = partTouchesRelation(part, geometry.relations, 'ground_contact')
        || partTouchesRelation(part, geometry.relations, 'suspended');
      const layout = layoutConstructedPart(part, index, count, geometry.relations);
      const location = physical || !part.organic ? layout.location : layoutPoint(part, index, count);
      if (choice === 'add_curve') {
        const outward = [
          Number((location[0] === 0 && location[1] === 0 ? 0.34 : location[0] * 2.1).toFixed(4)),
          Number((location[1] === 0 && location[0] === 0 ? 0.08 : location[1] * 2.1).toFixed(4)),
          0.58
        ];
        operations.push({
          op: 'add_curve',
          args: {
            name,
            semanticId: part.id,
            location: physical || !part.organic ? location : [0, 0, 0.5],
            bevelDepth: 0.085,
            taper: 0.34,
            points: [
              [0, 0, 0],
              [Number((outward[0] * 0.45).toFixed(4)), Number((outward[1] * 0.45).toFixed(4)), 0.22],
              outward
            ]
          }
        });
      } else if (choice === 'add_metaball') {
        const radius = /canopy|sail/i.test(part.role) ? 0.34 : 0.4;
        operations.push({
          op: 'add_metaball',
          args: {
            name,
            semanticId: part.id,
            location,
            radius,
            elements: [
              { location: [0.16, 0.05, 0.1], radius: radius * 0.62 },
              { location: [-0.14, 0.1, -0.05], radius: radius * 0.55 },
              { location: [0.03, -0.15, 0.12], radius: radius * 0.5 }
            ]
          }
        });
      } else {
        const elongated = /\b(?:spar|mast|pin|arm|base|hull)\b/i.test(part.role);
        operations.push({
          op: 'add_primitive',
          args: {
            kind: !part.organic || elongated ? 'cylinder' : 'uv_sphere',
            name,
            semanticId: part.id,
            location,
            scale: physical || !part.organic ? layout.scale : elongated ? [0.12, 0.12, 0.42] : [0.32, 0.28, 0.26]
          }
        });
      }
      if (!physical && (choice === 'add_curve' || choice === 'add_metaball' || part.organic)) {
        operations.push({ op: 'remesh', args: { name, voxelSize: detail === 2 ? 0.045 : 0.07 } });
        if (detail > 0) operations.push({ op: 'subdivision_surface', args: { name, levels: detail } });
        operations.push({ op: 'displace', args: { name, strength: 0.035 } });
        operations.push({ op: 'shade_smooth', args: { name } });
      } else {
        if (!physical) operations.push({ op: 'bevel', args: { name, width: 0.018, segments: 2 } });
        operations.push({ op: 'shade_smooth', args: { name } });
      }
      operations.push({ op: 'uv_unwrap', args: { name } });
      operations.push({ op: 'add_material', args: materialArgs(part, name) });
    }
  }
  operations.push({ op: 'add_camera', args: { name: 'Camera', location: [3.2, -3.2, 1.8], lookAt: [0, 0, 1] } });
  operations.push({ op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [4, -2, 5] } });
  operations.push({ op: 'export_glb', args: { path: 'assets/application/export.glb' } });
  operations.push({ op: 'measure_geometry', args: {} });
  operations.push({ op: 'inspect', args: {} });
  // Leave room for the Operator's save, motion sample and inspection receipts.
  const batchSize = 60;
  const overBudget = operations.length > batchSize;
  // Export and measure only the final scene. Never publish an intermediate batch.
  const body = operations.slice(0, -5);
  const tail = operations.slice(-5);
  const batches = [];
  for (let offset = 0; offset < body.length; offset += batchSize) {
    batches.push(body.slice(offset, offset + batchSize));
  }
  if (batches.length && batches.at(-1).length + tail.length <= batchSize) batches.at(-1).push(...tail);
  else batches.push(tail);
  return Object.freeze({
    schema: 'nyaninja/construction-operations/v1',
    operations: Object.freeze(overBudget ? [] : operations),
    batches: Object.freeze(batches.map(batch => Object.freeze(batch))),
    status: overBudget ? 'needs_batches' : 'ready',
    executed: false,
    verification: 'not_run',
    qualityPath: 'structured_surface',
    lod: detail,
    recipeUsed: false
  });
}

export function planCreativeConstructionComposition({
  requirements = '',
  structure = null,
  blenderOperations = BLENDER_BRIDGE_OPS,
  algorithmSteps = [],
  geometryAlgorithms = []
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
    executableOperations: compileConstructionOperations({
      requirements,
      structure: geometry,
      algorithms: geometryAlgorithms
    }),
    composition,
    status,
    reason,
    executed: false,
    parentVerificationInherited: false,
    requiresIndependentVerification: true,
    grantsPermission: false,
    recipeUsed: false
  });
}

export async function executeCreativeConstructionComposition({
  plan,
  runStep
} = {}) {
  if (!plan || typeof runStep !== 'function') {
    return Object.freeze({ status: 'not_run', reason: 'COMPOSITION_EXECUTOR_MISSING', verification: 'not_run' });
  }
  const steps = (plan.executableOperations?.operations ?? []).map((operation, index) => ({
    algorithmId: operation.op,
    input: operation.args ?? {},
    index
  }));
  if (!steps.length) {
    return Object.freeze({ status: 'not_run', reason: 'NO_EXECUTABLE_OPERATIONS', verification: 'not_run' });
  }
  const executed = await executeAlgorithmComposition({ steps, runStep });
  return Object.freeze({
    ...executed,
    verification: 'not_run',
    parentVerificationInherited: false
  });
}

export function creativeRequirementsDigest(requirements = '') {
  const text = typeof requirements === 'string' ? requirements : JSON.stringify(requirements ?? {});
  return createHash('sha256').update(text).digest('hex');
}

export function creativeStructureDigest(requirements = '') {
  const structure = deriveCreativeGeometryStructure(requirements);
  return createHash('sha256').update(JSON.stringify({
    parts: structure.parts.map(part => [part.role, part.count, part.countMode, part.material]),
    relations: structure.relations,
    unresolved: structure.unresolved,
    needs: structure.needs
  })).digest('hex');
}

export function evaluateCreativeStructureSatisfaction({
  requirements = '',
  structure = null,
  observation = null,
  doctorStatus = null,
  glbSha256 = null,
  workspaceRevision = null,
  missionId = null
} = {}) {
  const geometry = structure ?? deriveCreativeGeometryStructure(requirements);
  const verification = verifyStructuralRequirements({
    requirements,
    observation,
    glbSha256,
    workspaceRevision,
    missionId
  });
  const status = !geometry.required
    ? 'not_required'
    : verification.status === 'passed' ? 'passed'
      : verification.status === 'failed' ? 'failed'
        : verification.status === 'unsupported' ? 'unsupported'
          : 'not_run';
  return Object.freeze({
    schema: CREATIVE_STRUCTURE_SATISFACTION_SCHEMA,
    status: geometry.required ? status : (geometry.unresolved?.length ? 'not_run' : 'not_required'),
    reason: !geometry.required && !(geometry.unresolved?.length)
      ? 'NO_EXPLICIT_STRUCTURAL_REQUIREMENTS'
      : verification.reason,
    doctorStatus: doctorStatus ?? 'not_run',
    doctorPassIsNotRequirementSatisfaction: true,
    visualQuality: 'not_run',
    missing: Object.freeze(verification.missing ?? []),
    failedRelations: Object.freeze((verification.unsatisfied ?? []).map(item =>
      [item.subject ?? item.part, item.relation ?? item.kind, item.object].filter(Boolean).join('_')
    )),
    matchedParts: Object.freeze(Object.fromEntries(
      (verification.bindings ?? []).map(item => [item.part, item.objects])
    )),
    sceneDigest: verification.sceneDigest ?? null,
    requirementsDigest: creativeRequirementsDigest(requirements),
    structureDigest: creativeStructureDigest(requirements),
    glbSha256: typeof glbSha256 === 'string' ? glbSha256 : null,
    workspaceRevision: workspaceRevision ?? null,
    missionId: missionId ?? null,
    verification
  });
}

export function structureRequiresObservation(requirements = '') {
  return deriveCreativeGeometryStructure(requirements).required === true;
}
