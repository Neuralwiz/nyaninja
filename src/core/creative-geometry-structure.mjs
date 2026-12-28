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
      || /\b(?:organic|organism|creature|hide|sculpt|anatomy|bark)\b/i.test(text),
    branching: (part.modifiers ?? []).some(item => /^(?:tapering|trailing|thin|branching|förgrening|forgrening)$/.test(item))
      || /\b(?:limb|branch|root|tentacle|appendage|leg|arm|gren|rot|stilt|support)s?\b/i.test(part.name ?? ''),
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
    materials: Object.freeze([...(structural.materials ?? []), ...(derived.requested?.materials ?? [])]),
    style: Object.freeze({
      silhouette: derived.requested?.silhouette ?? [],
      mood: derived.requested?.mood ?? []
    }),
    hierarchy: Object.freeze(relations.filter(item => item.kind === 'connected' || item.kind === 'suspended' || item.kind === 'elevation')),
    attachments: Object.freeze(relations.filter(item => item.kind === 'suspended' || item.kind === 'connected')),
    acceptance: Object.freeze({
      groundContact: relations.some(item => item.kind === 'ground_contact'),
      connected: relations.some(item => item.kind === 'connected'),
      suspended: relations.some(item => item.kind === 'suspended'),
      nonPenetration: relations.some(item => item.kind === 'non_penetration'),
      motion: structural.motions.length > 0
    }),
    structural
  });
}

function candidatePhases(structure, operations) {
  const ops = new Set(Array.isArray(operations) ? operations : BLENDER_BRIDGE_OPS);
  const phases = [];
  const geometryOps = ['build_skeleton', 'add_tube', 'add_curve', 'add_metaball', 'add_primitive'].filter(name => ops.has(name));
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

function instanceName(role, index, count) {
  return count > 1 ? role + String.fromCharCode(65 + index) : role;
}

function partRole(part, relations) {
  const keys = [part.role, part.id, ...(part.aliases ?? [])].map(value => String(value ?? '').toLowerCase()).filter(Boolean);
  const suspendedSubject = (Array.isArray(relations) ? relations : []).some(relation => {
    if (relation?.kind !== 'suspended') return false;
    const subject = String(relation.subject ?? '').toLowerCase();
    return keys.some(key => subject === key || subject.includes(key) || key.includes(subject));
  });
  if (suspendedSubject) return 'suspended_payload';
  if (partTouchesRelation(part, relations, 'ground_contact')
      || (part.branching && /(?:leg|limb|root|rött|rot|stilt|support|ben)/i.test(part.role))
      || ((relations ?? []).some(item => item.kind === 'ground_contact') && /(?:root|rött|rot|leg|ben)/i.test(part.role))) {
    return 'support_limb';
  }
  if (/(?:chain|kedj|cable)/i.test(part.role)) return 'connector';
  if (part.branching) return 'branch';
  return 'core';
}

function materialStyle(geometry) {
  const materials = [...(geometry.materials ?? []), ...geometry.parts.map(part => part.material)].filter(Boolean).join(' ').toLowerCase();
  if (/metal|steel|iron|copper|bronze|gold|rust/.test(materials)) return 'weathered_metal';
  return 'organic_fissured';
}

function materialColor(style) {
  return style === 'weathered_metal' ? [0.18, 0.17, 0.16] : [0.16, 0.10, 0.07];
}

function supportSegments(part, relations, attachZ = 0.62) {
  const count = Math.max(1, part.count ?? 1);
  const segments = [];
  for (let index = 0; index < count; index += 1) {
    const angle = (index / count) * Math.PI * 2 + 0.35;
    const reach = 0.72 + (index % 2) * 0.08;
    const name = instanceName(part.role, index, count);
    segments.push({
      name,
      semanticId: part.id,
      role: 'support_limb',
      points: [
        [Number((Math.cos(angle) * 0.18).toFixed(3)), Number((Math.sin(angle) * 0.18).toFixed(3)), attachZ],
        [Number((Math.cos(angle) * 0.42).toFixed(3)), Number((Math.sin(angle) * 0.42).toFixed(3)), attachZ * 0.45],
        [Number((Math.cos(angle) * reach).toFixed(3)), Number((Math.sin(angle) * reach).toFixed(3)), 0.08]
      ],
      radii: [0.11, 0.08, 0.055],
      endFlare: 0.22
    });
  }
  return segments;
}

function coreSegments(part) {
  if (/(?:deck|platform|base|hull)/i.test(part.role)) {
    return [{
      name: part.role,
      semanticId: part.id,
      role: 'core',
      points: [[-0.78, 0, 1.18], [0, 0, 1.2], [0.78, 0, 1.18]],
      radii: [0.1, 0.13, 0.1]
    }];
  }
  if (/(?:arch|span)/i.test(part.role)) {
    return [{
      name: part.role,
      semanticId: part.id,
      role: 'branch',
      points: [[-0.72, 0, 1.22], [0, 0, 1.92], [0.72, 0, 1.22]],
      radii: [0.055, 0.07, 0.055]
    }];
  }
  return [{
    name: part.role,
    semanticId: part.id,
    role: 'core',
    points: [[0, 0, 0.55], [0.02, -0.01, 1.15], [-0.03, 0.02, 1.72], [0.01, 0.0, 2.15]],
    radii: [0.22, 0.18, 0.13, 0.08],
    noiseAmp: 0.04
  }];
}

function branchSegments(part) {
  const count = Math.max(2, part.count ?? 3);
  const segments = [];
  for (let index = 0; index < count; index += 1) {
    const angle = (index / count) * Math.PI * 2 + 0.2;
    const name = instanceName(part.role, index, count);
    segments.push({
      name,
      semanticId: part.id,
      role: 'branch',
      points: [
        [0, 0, 1.85],
        [Number((Math.cos(angle) * 0.42).toFixed(3)), Number((Math.sin(angle) * 0.42).toFixed(3)), 2.12],
        [Number((Math.cos(angle) * 0.78).toFixed(3)), Number((Math.sin(angle) * 0.78).toFixed(3)), 2.28 + (index % 2) * 0.08]
      ],
      radii: [0.07, 0.045, 0.022]
    });
  }
  return segments;
}

export function compileConstructionOperations({
  requirements = '',
  structure = null,
  algorithms = []
} = {}) {
  const geometry = structure ?? deriveCreativeGeometryStructure(requirements);
  const operations = [{ op: 'reset_scene', args: {} }];
  const segments = [];
  const supports = [];
  const suspended = [];
  const classified = geometry.parts.map(part => ({ part, role: partRole(part, geometry.relations) }));
  const hasSupport = classified.some(item => item.role === 'support_limb');
  const attachZ = geometry.parts.some(part => /(?:deck|platform|base)/i.test(part.role)) ? 1.16 : 0.62;
  for (const item of classified) {
    if (item.role === 'connector' || item.role === 'suspended_payload') continue;
    if (item.role === 'support_limb') {
      const built = supportSegments(item.part, geometry.relations, attachZ);
      segments.push(...built);
      supports.push(...built.map(segment => ({ name: segment.name, x: segment.points.at(-1)[0], y: segment.points.at(-1)[1], radius: segment.radii.at(-1) })));
    } else if (item.role === 'branch') {
      segments.push(...branchSegments(item.part));
    } else {
      segments.push(...coreSegments(item.part));
    }
  }
  if (!segments.length) {
    segments.push(...coreSegments({ role: 'body', id: 'body' }));
  }
  if ((geometry.parts.some(part => part.branching) || geometry.parts.some(part => (part.modifiers ?? []).includes('branching')))
      && !segments.some(segment => segment.role === 'branch')
      && !geometry.parts.some(part => /(?:deck|platform|arch)/i.test(part.role))) {
    segments.push(...branchSegments({ role: 'branch', id: 'branch', count: 4 }));
  }
  if (!hasSupport && geometry.acceptance?.groundContact) {
    const fallback = supportSegments({ role: 'support', id: 'support', count: geometry.limbCount || 3 }, geometry.relations, attachZ);
    segments.push(...fallback);
    supports.push(...fallback.map(segment => ({ name: segment.name, x: segment.points.at(-1)[0], y: segment.points.at(-1)[1], radius: segment.radii.at(-1) })));
  }
  operations.push({
    op: 'build_skeleton',
    args: { name: 'Body', semanticId: 'body', segments: segments.slice(0, 24), voxelSize: 0.042, groundZ: 0.0, displace: 0.014 }
  });
  operations.push({ op: 'solve_ground_contact', args: { name: 'Body', groundZ: 0.0 } });
  const style = materialStyle(geometry);
  operations.push({ op: 'apply_surface_material', args: { object: 'Body', style, color: materialColor(style), bake: true } });

  const payloadParts = classified.filter(item => item.role === 'suspended_payload');
  const connector = classified.find(item => item.role === 'connector');
  for (const item of payloadParts) {
    const count = Math.max(1, item.part.count ?? 1);
    for (let index = 0; index < count; index += 1) {
      const angle = (index / count) * Math.PI * 2 + 0.5;
      const branch = segments.filter(segment => segment.role === 'branch');
      const tip = branch[index % Math.max(branch.length, 1)]?.points?.at(-1);
      const anchor = tip
        ? [tip[0], tip[1], tip[2]]
        : [Number((Math.cos(angle) * 0.78).toFixed(3)), Number((Math.sin(angle) * 0.78).toFixed(3)), 2.12];
      const payloadName = instanceName(item.part.role, index, count);
      const chainName = instanceName(connector?.part.role ?? 'chain', index, count);
      operations.push({ op: 'add_chain', args: { name: chainName, semanticId: connector?.part.id ?? 'chain', parent: 'Body', anchor, dropLength: 0.52 } });
      operations.push({
        op: 'add_suspended_payload',
        args: { name: payloadName, semanticId: item.part.id, parent: 'Body', anchor, dropLength: 0.52, radius: 0.1, height: 0.26 }
      });
      operations.push({ op: 'apply_surface_material', args: { object: chainName, style: 'weathered_metal', color: [0.12, 0.12, 0.13] } });
      operations.push({ op: 'apply_surface_material', args: { object: payloadName + '_Frame', style: 'weathered_metal', color: [0.14, 0.13, 0.12] } });
      operations.push({ op: 'apply_surface_material', args: { object: payloadName + '_Glass', style: 'transmissive_enclosure', color: [1.0, 0.84, 0.56] } });
      operations.push({ op: 'apply_surface_material', args: { object: payloadName + '_Core', style: 'emissive_core', color: [1.0, 0.68, 0.25] } });
      suspended.push({ name: payloadName, chain: chainName, frame: payloadName + '_Frame', glass: payloadName + '_Glass', anchor });
    }
  }

  if (geometry.needs.rig || geometry.needs.animation) {
    operations.push({
      op: 'add_armature',
      args: {
        name: 'Rig',
        bones: [
          { name: 'root', head: [0, 0, 0.05], tail: [0, 0, 0.7] },
          { name: 'spine', parent: 'root', head: [0, 0, 0.7], tail: [0, 0, 1.6] }
        ]
      }
    });
    operations.push({ op: 'bind_mesh', args: { mesh: 'Body', armature: 'Rig' } });
  }
  if (geometry.needs.animation) {
    operations.push({
      op: 'add_action',
      args: {
        armature: 'Rig',
        name: 'Idle',
        keyframes: [
          { bone: 'spine', frame: 1, rotation: [0, 0, 0] },
          { bone: 'spine', frame: 12, rotation: [0.08, 0, 0.04] },
          { bone: 'spine', frame: 24, rotation: [0, 0, 0] }
        ]
      }
    });
  }

  operations.push({ op: 'add_camera', args: { name: 'Camera', location: [3.6, -3.6, 1.9], lookAt: [0, 0, 1.1] } });
  operations.push({ op: 'add_light', args: { name: 'Key', kind: 'AREA', location: [3.2, -2.4, 3.4], energy: 850 } });
  operations.push({ op: 'add_light', args: { name: 'Fill', kind: 'AREA', location: [-2.8, 2.4, 2.6], energy: 420 } });
  operations.push({ op: 'add_light', args: { name: 'Rim', kind: 'SUN', location: [-1.5, -2.8, 3.4] } });
  operations.push({ op: 'verify_structure', args: { name: 'Body', supports, suspended } });
  operations.push({ op: 'export_glb', args: { path: 'assets/application/export.glb' } });
  operations.push({ op: 'measure_geometry', args: {} });
  operations.push({ op: 'inspect', args: {} });
  const overBudget = operations.length > 60;
  return Object.freeze({
    schema: 'nyaninja/construction-operations/v1',
    operations: Object.freeze(overBudget ? operations.slice(0, 60) : operations),
    executed: false,
    verification: 'not_run',
    recipeUsed: false,
    qualityPath: 'skeleton_manifold',
    algorithms: Object.freeze((Array.isArray(algorithms) ? algorithms : []).map(item => item.operation).filter(Boolean))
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
