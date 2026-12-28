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
    organic: (part.modifiers ?? []).some(item => item === 'organic' || item === 'translucent' || item === 'soft'),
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

export function compileConstructionOperations({
  requirements = '',
  structure = null,
  algorithms = []
} = {}) {
  const geometry = structure ?? deriveCreativeGeometryStructure(requirements);
  const selected = Array.isArray(algorithms) ? algorithms : [];
  const operations = [{ op: 'reset_scene', args: {} }];
  const created = [];
  for (const part of geometry.parts) {
    const choice = selected.find(item => item.part === part.role)?.operation ?? (part.organic ? 'add_metaball' : 'add_primitive');
    const count = Math.max(1, part.count);
    for (let index = 0; index < count; index += 1) {
      const name = count > 1 ? part.role + String.fromCharCode(65 + index) : part.role;
      const layout = layoutConstructedPart(part, index, count, geometry.relations);
      created.push(name);
      if (choice === 'add_curve') operations.push({ op: 'add_curve', args: { name, semanticId: part.id, location: layout.location } });
      else if (choice === 'add_metaball') operations.push({ op: 'add_metaball', args: { name, semanticId: part.id, radius: 0.35, location: layout.location } });
      else operations.push({
        op: 'add_primitive',
        args: { kind: part.organic ? 'uv_sphere' : 'cylinder', name, semanticId: part.id, location: layout.location, scale: layout.scale }
      });
    }
  }
  if (geometry.needs.materials) {
    for (const name of created.slice(0, 16)) {
      operations.push({ op: 'add_material', args: { name: 'Surface', object: name, color: [0.42, 0.32, 0.22] } });
    }
  }
  operations.push({ op: 'add_camera', args: { name: 'Camera', location: [3.2, -3.2, 1.8], lookAt: [0, 0, 1] } });
  operations.push({ op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [4, -2, 5] } });
  operations.push({ op: 'export_glb', args: { path: 'assets/application/export.glb' } });
  operations.push({ op: 'measure_geometry', args: {} });
  operations.push({ op: 'inspect', args: {} });
  return Object.freeze({
    schema: 'nyaninja/construction-operations/v1',
    operations: Object.freeze(operations.slice(0, 64)),
    executed: false,
    verification: 'not_run',
    recipeUsed: false
  });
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
    executableOperations: compileConstructionOperations({ structure: geometry }),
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
