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
  const namedParts = structural.parts.filter(part => {
    const role = String(part.name ?? '').toLowerCase();
    const category = /^(?:creature|organism|model)$/.test(role);
    return !category || structural.parts.length === 1;
  });
  const parts = namedParts.map(part => Object.freeze({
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
  // A limb may be suspended, floating or branching. Its noun alone cannot
  // prove it supports the body. Only an observed/derived ground-contact
  // relation may promote it to a support limb.
  if (partTouchesRelation(part, relations, 'ground_contact')
      || ((relations ?? []).some(item => item.kind === 'ground_contact') && /(?:root|rött|rot|leg|ben|pelare|pillar|column|support)/i.test(part.role))) {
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
  if (/(?:altar|altare|plinth|pedestal)/i.test(part.role)) {
    return [{
      name: part.role,
      semanticId: part.id,
      role: 'core',
      points: [[0, 0, 0.08], [0, 0, 0.28]],
      radii: [0.22, 0.18]
    }];
  }
  if (/(?:deck|platform|base|hull)/i.test(part.role)) {
    return [{
      name: part.role,
      semanticId: part.id,
      role: 'core',
      points: [[-0.78, 0, 1.18], [0, 0, 1.2], [0.78, 0, 1.18]],
      radii: [0.1, 0.13, 0.1]
    }];
  }
  if (/(?:arch|span|valv|vault)/i.test(part.role)) {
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
        [0, 0, 1.92],
        [Number((Math.cos(angle) * 0.46).toFixed(3)), Number((Math.sin(angle) * 0.46).toFixed(3)), 2.18],
        [Number((Math.cos(angle) * 1.18).toFixed(3)), Number((Math.sin(angle) * 1.18).toFixed(3)), 2.12 + (index % 2) * 0.1]
      ],
      radii: [0.12, 0.085, 0.055]
    });
  }
  return segments;
}

function suspensionAnchor(segments, index, count) {
  const tips = segments
    .filter(segment => segment.role === 'branch' || /(?:arch|span|branch|valv|vault)/i.test(segment.name ?? ''))
    .flatMap(segment => {
      const points = Array.isArray(segment.points) ? segment.points : [];
      return points.filter(point => Math.hypot(point[0] ?? 0, point[1] ?? 0) >= 0.45);
    });
  const unique = [];
  for (const tip of tips) {
    if (!unique.some(item => Math.hypot(item[0] - tip[0], item[1] - tip[1], item[2] - tip[2]) < 0.08)) {
      unique.push(tip);
    }
  }
  if (unique.length) {
    const tip = unique[index % unique.length];
    const radial = Math.hypot(tip[0], tip[1]) || 1;
    return [
      Number((tip[0] + (tip[0] / radial) * 0.08).toFixed(3)),
      Number((tip[1] + (tip[1] / radial) * 0.08).toFixed(3)),
      Number(tip[2].toFixed(3))
    ];
  }
  const angle = (index / Math.max(count, 1)) * Math.PI * 2 + 0.5;
  const top = Math.max(...segments.flatMap(segment => (segment.points ?? []).map(point => point[2] ?? 0)), 1.4);
  return [
    Number((Math.cos(angle) * 0.92).toFixed(3)),
    Number((Math.sin(angle) * 0.92).toFixed(3)),
    Number((top - 0.18).toFixed(3))
  ];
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
    operations: Object.freeze(operations.length <= 64 ? operations : []),
    status: operations.length <= 64 ? 'ready' : 'not_run',
    ...(operations.length > 64 ? { reason: 'PRIMITIVE_OPERATION_BUDGET_EXCEEDED', requiredOperations: operations.length } : {}),
    executed: false,
    verification: 'not_run',
    qualityPath: 'primitive_baseline'
  });
}

function round3(value) {
  return Number(Number(value).toFixed(3));
}

function roleFillet(role, neighbor) {
  const factor = /(?:stilt|leg|support|pillar|column|hull|deck|slab)/i.test(role) ? 0.7
    : /(?:lobe|fin|fluke)/i.test(role) ? 0.92
      : 1.15;
  const cap = factor < 1 ? 0.07 : 0.09;
  return round3(Math.max(0.045, Math.min(cap, neighbor * factor)));
}

function smoothAssemblyPlan(geometry) {
  const parts = Array.isArray(geometry?.parts) ? geometry.parts : [];
  if (parts.length < 2) return null;
  const core = parts[0];
  const slab = /(?:hull|deck|platform|base)/i.test(core.role);
  const keel = /(?:keel|spine|beam)/i.test(core.role);
  const coreCenter = slab ? [0, 0, 0.42] : keel ? [0.02, -0.015, 0.3] : [0.015, -0.02, 0.46];
  const primitives = [];
  const fusedParts = [];
  const joins = [];
  if (slab) {
    primitives.push({
      kind: 'polyline',
      points: [[-0.38, 0.02, 0.4], [-0.12, -0.03, 0.43], [0.16, 0.025, 0.41], [0.4, -0.01, 0.39]],
      radii: [0.09, 0.13, 0.12, 0.08],
      smoothK: 0.05
    });
    fusedParts.push({ name: core.role, semanticId: core.id, points: [coreCenter], radii: [0.4], size: [0.8, 0.4, 0.2] });
  } else if (keel) {
    primitives.push({
      kind: 'polyline',
      points: [[-0.4, 0.015, 0.28], [-0.16, -0.035, 0.31], [0.1, 0.03, 0.3], [0.36, -0.01, 0.27]],
      radii: [0.07, 0.12, 0.11, 0.065],
      smoothK: 0.055
    });
    fusedParts.push({ name: core.role, semanticId: core.id, points: [coreCenter], radii: [0.38], size: [0.76, 0.24, 0.2] });
  } else {
    primitives.push({
      kind: 'polyline',
      points: [[-0.08, 0.02, 0.34], [0.0, -0.025, 0.46], [0.06, 0.03, 0.58]],
      radii: [0.16, 0.22, 0.14],
      smoothK: 0.06
    });
    fusedParts.push({ name: core.role, semanticId: core.id, points: [coreCenter], radii: [0.26], size: [0.52, 0.4, 0.44] });
  }
  for (const part of parts.slice(1)) {
    const count = Math.max(1, part.count ?? 1);
    const support = /(?:stilt|leg|support|pillar|column)/i.test(part.role);
    const lobe = /(?:lobe|fin|fluke)/i.test(part.role);
    for (let index = 0; index < count; index += 1) {
      const name = instanceName(part.role, index, count);
      const angle = count === 2 ? (index === 0 ? 0.18 : Math.PI + 0.08) : (index / count) * Math.PI * 2 + 0.17;
      const center = support
        ? [round3(Math.cos(angle) * 0.26), round3(Math.sin(angle) * 0.14), 0.16]
        : lobe
          ? [round3((index - (count - 1) / 2) * 0.16 + 0.03), round3(index % 2 === 0 ? 0.33 : -0.29), 0.31]
          : [round3(Math.cos(angle) * 0.56), round3(Math.sin(angle) * 0.1), 0.46];
      if (support) {
        primitives.push({
          kind: 'capsule',
          start: [center[0], center[1], 0.08],
          end: [center[0], center[1], 0.28],
          radius: 0.045,
          smoothK: 0.04
        });
        fusedParts.push({ name, semanticId: part.id, points: [center], radii: [0.1], size: [0.09, 0.09, 0.2] });
      } else if (lobe) {
        const radii = index % 2 === 0 ? [0.12, 0.08, 0.07] : [0.095, 0.068, 0.058];
        primitives.push({ kind: 'ellipsoid', center, radii, smoothK: 0.04 });
        fusedParts.push({
          name,
          semanticId: part.id,
          points: [center],
          radii: [radii[0]],
          size: radii.map(value => round3(value * 2))
        });
      } else {
        primitives.push({
          kind: 'capsule',
          start: [center[0], center[1], center[2] - 0.16],
          end: [center[0], center[1], center[2] + 0.16],
          radius: 0.08,
          smoothK: 0.055
        });
        fusedParts.push({ name, semanticId: part.id, points: [center], radii: [0.16], size: [0.16, 0.16, 0.32] });
      }
      const neighbor = support ? 0.045 : lobe ? (index % 2 === 0 ? 0.07 : 0.064) : 0.08;
      const fillet = roleFillet(part.role + ' ' + core.role, neighbor);
      primitives.push({
        kind: 'capsule',
        start: coreCenter,
        end: center,
        radius: round3(neighbor * (lobe ? 1.02 : 0.9)),
        smoothK: fillet
      });
      joins.push(center);
    }
  }
  if (!slab && !keel) {
    primitives.push({
      kind: 'ellipsoid',
      center: [round3(coreCenter[0] + 0.04), round3(coreCenter[1] - 0.03), round3(coreCenter[2] + 0.08)],
      radii: [0.09, 0.07, 0.06],
      smoothK: 0.04
    });
  } else if (keel) {
    primitives.push({
      kind: 'ellipsoid',
      center: [0.09, 0.025, 0.345],
      radii: [0.085, 0.06, 0.05],
      smoothK: 0.04
    });
  }
  if (primitives.length < 2 || primitives.length > 16) return null;
  return { primitives, fusedParts, joins, coreCenter, smoothK: 0.05, resolution: 32 };
}

function briefUnit(text, salt) {
  const digest = createHash('sha256').update(String(text ?? '') + ':' + String(salt ?? '')).digest();
  return digest[0] / 255;
}

function sweepSeries(count, start, mid, end) {
  if (count <= 1) return [round3(mid)];
  return Array.from({ length: count }, (_, index) => {
    const t = index / (count - 1);
    const rise = t < 0.5 ? start + (mid - start) * (t / 0.5) : mid + (end - mid) * ((t - 0.5) / 0.5);
    return round3(rise);
  });
}

/**
 * Treat Operator-authored sweep sections as geometry evidence, never as a hint
 * to reconstruct a fixed creature layout. Fail closed on incomplete or
 * unbound geometry; no implicit supports, tentacles or decorative detail.
 * Validation does not constitute a Blender or visual-quality verdict.
 */
export function validateAuthoredSweepSkeleton(geometry, authored) {
  const refuse = reason => Object.freeze({ status: 'not_run', reason, plan: null });
  const parts = Array.isArray(geometry?.parts) ? geometry.parts : [];
  const sweeps = authored?.sweeps;
  if (!parts.length || !Array.isArray(sweeps) || sweeps.length < 1 || sweeps.length > 16) {
    return refuse('AUTHORED_SWEEPS_MISSING_OR_OUT_OF_BOUNDS');
  }
  const finitePoint = point => Array.isArray(point) && point.length === 3 &&
    point.every(v => Number.isFinite(v) && Math.abs(v) <= 10000);
  const finiteRadius = value => Number.isFinite(value) && value > 0 && value <= 1000;
  const finiteSeries = (values, count, positive = false) => values === undefined ||
    (Array.isArray(values) && values.length === count &&
      values.every(v => Number.isFinite(v) && (positive ? v > 0 : true) && Math.abs(v) <= 1000));
  const names = new Set();
  const counts = new Map(parts.map(part => [String(part.id ?? part.role), 0]));
  const normalized = [];
  for (const sweep of sweeps) {
    if (sweep?.kind !== 'sweep' || typeof sweep.name !== 'string' || !sweep.name.trim() ||
        names.has(sweep.name) || !Array.isArray(sweep.points) || sweep.points.length < 3 ||
        sweep.points.length > 256 || !sweep.points.every(finitePoint) ||
        !Array.isArray(sweep.radii) || sweep.radii.length !== sweep.points.length ||
        !sweep.radii.every(finiteRadius) ||
        !finiteSeries(sweep.eccentricities, sweep.points.length, true) ||
        !finiteSeries(sweep.profiles, sweep.points.length, true) ||
        !finiteSeries(sweep.twists, sweep.points.length) ||
        (sweep.smoothK !== undefined && (!Number.isFinite(sweep.smoothK) || sweep.smoothK < 0 || sweep.smoothK > 1))) {
      return refuse('AUTHORED_SWEEP_INVALID_GEOMETRY');
    }
    const match = parts.find(part => String(part.id ?? part.role) === String(sweep.semanticId ?? sweep.name) ||
      (sweep.semanticId == null && (sweep.name === part.role || (part.count > 1 &&
        Array.from({ length: part.count }, (_, i) => instanceName(part.role, i, part.count)).includes(sweep.name)))));
    if (!match) return refuse('AUTHORED_SWEEP_UNBOUND_PART');
    const key = String(match.id ?? match.role);
    counts.set(key, counts.get(key) + 1);
    names.add(sweep.name);
    normalized.push({
      kind: 'sweep', name: sweep.name,
      semanticId: key,
      points: sweep.points.map(point => [...point]),
      radii: [...sweep.radii],
      ...(sweep.eccentricities === undefined ? {} : { eccentricities: [...sweep.eccentricities] }),
      ...(sweep.profiles === undefined ? {} : { profiles: [...sweep.profiles] }),
      ...(sweep.twists === undefined ? {} : { twists: [...sweep.twists] }),
      ...(sweep.smoothK === undefined ? {} : { smoothK: sweep.smoothK })
    });
  }
  if (parts.some(part => {
    const seen = counts.get(String(part.id ?? part.role)) ?? 0;
    const required = part.count ?? 1;
    return seen < required || (part.countMode === 'exact' && seen !== required);
  })) return refuse('AUTHORED_SWEEP_PART_COVERAGE_INCOMPLETE');
  const resolution = authored.resolution ?? 32;
  const maxVertices = authored.maxVertices ?? 10000;
  const smoothK = authored.smoothK ?? 0.05;
  if (!Number.isInteger(resolution) || resolution < 12 || resolution > 256 ||
      !Number.isInteger(maxVertices) || maxVertices < 100 || maxVertices > 50000 ||
      !Number.isFinite(smoothK) || smoothK < 0 || smoothK > 1) {
    return refuse('AUTHORED_SWEEP_RESOURCE_BOUNDS_INVALID');
  }
  const joins = authored.joins ?? [];
  if (!Array.isArray(joins) || joins.length > 32 || !joins.every(finitePoint)) {
    return refuse('AUTHORED_SWEEP_INVALID_JOINS');
  }
  const coreCenter = authored.coreCenter ?? normalized[0].points[Math.floor(normalized[0].points.length / 2)];
  if (!finitePoint(coreCenter)) return refuse('AUTHORED_SWEEP_INVALID_CENTER');
  const fusedParts = normalized.map(sweep => ({
    name: sweep.name, semanticId: sweep.semanticId,
    points: [sweep.points[Math.floor(sweep.points.length / 2)]],
    radii: [sweep.radii[Math.floor(sweep.radii.length / 2)]]
  }));
  return Object.freeze({
    status: 'ready',
    plan: Object.freeze({
      sweeps: normalized, fusedParts, joins: joins.map(point => [...point]),
      coreCenter: [...coreCenter], resolution, maxVertices, smoothK,
      source: 'operator_authored', recipeUsed: false
    })
  });
}

function appendageRootFlare(parentRadius, shaftRadius, glance) {
  const flare = Math.min(parentRadius * 0.92, shaftRadius * (1.42 + 0.1 * glance));
  return round3(Math.max(shaftRadius * 1.3, flare));
}

function flaredAppendageRadii(count, flare, shaft, tip, holdThrough = 2) {
  if (count <= 3) return [round3(flare), round3(flare), round3(tip)];
  // Hold the flare through emergence, then taper. Holding it farther along the
  // limb made the shaft window read the root, and dropping it at the collar
  // hid the flare on thin limbs.
  const hold = Math.min(holdThrough, count - 2);
  return Array.from({ length: count }, (_, index) => {
    if (index <= hold) return round3(flare);
    if (index === hold + 1) return round3(flare * 0.9);
    const start = hold + 2;
    const t = (index - start) / Math.max(1, count - 1 - start);
    const radius = t < 0.45
      ? shaft + (shaft * 0.92 - shaft) * (t / 0.45)
      : shaft * 0.92 + (tip - shaft * 0.92) * ((t - 0.45) / 0.55);
    return round3(radius);
  });
}

function offsetPoint(origin, direction, distance) {
  const length = Math.hypot(direction[0], direction[1], direction[2]) || 1;
  return [
    round3(origin[0] + direction[0] / length * distance),
    round3(origin[1] + direction[1] / length * distance),
    round3(origin[2] + direction[2] / length * distance)
  ];
}

function normalize3(vector) {
  const length = Math.hypot(vector[0], vector[1], vector[2]) || 1;
  return [vector[0] / length, vector[1] / length, vector[2] / length];
}

function mixDirection(from, to, amount) {
  return normalize3([
    from[0] + (to[0] - from[0]) * amount,
    from[1] + (to[1] - from[1]) * amount,
    from[2] + (to[2] - from[2]) * amount
  ]);
}

function nearestSpineSample(points, radii, target) {
  let best = {
    distance: Infinity,
    point: points[0],
    radius: radii[0],
    tangent: [0, 0, 1]
  };
  for (let index = 0; index < points.length - 1; index += 1) {
    const start = points[index];
    const end = points[index + 1];
    const span = [end[0] - start[0], end[1] - start[1], end[2] - start[2]];
    const span2 = span[0] * span[0] + span[1] * span[1] + span[2] * span[2] || 1e-12;
    const offset = [target[0] - start[0], target[1] - start[1], target[2] - start[2]];
    const t = Math.max(0, Math.min(1, (offset[0] * span[0] + offset[1] * span[1] + offset[2] * span[2]) / span2));
    const point = [start[0] + span[0] * t, start[1] + span[1] * t, start[2] + span[2] * t];
    const distance = Math.hypot(target[0] - point[0], target[1] - point[1], target[2] - point[2]);
    if (distance < best.distance) {
      const length = Math.hypot(span[0], span[1], span[2]) || 1;
      const nextRadius = radii[Math.min(index + 1, radii.length - 1)];
      best = {
        distance,
        point,
        radius: radii[index] + (nextRadius - radii[index]) * t,
        tangent: [span[0] / length, span[1] / length, span[2] / length]
      };
    }
  }
  return best;
}

function parentAttachmentFrame(points, radii, attach, fallback) {
  const sample = nearestSpineSample(points, radii, attach);
  const radial = [attach[0] - sample.point[0], attach[1] - sample.point[1], attach[2] - sample.point[2]];
  const along = radial[0] * sample.tangent[0] + radial[1] * sample.tangent[1] + radial[2] * sample.tangent[2];
  let normal = [
    radial[0] - sample.tangent[0] * along,
    radial[1] - sample.tangent[1] * along,
    radial[2] - sample.tangent[2] * along
  ];
  if (Math.hypot(normal[0], normal[1], normal[2]) < 1e-4) {
    const side = fallback[0] * sample.tangent[0] + fallback[1] * sample.tangent[1] + fallback[2] * sample.tangent[2];
    normal = [
      fallback[0] - sample.tangent[0] * side,
      fallback[1] - sample.tangent[1] * side,
      fallback[2] - sample.tangent[2] * side
    ];
  }
  if (Math.hypot(normal[0], normal[1], normal[2]) < 1e-4) normal = [1, 0, 0];
  return { center: sample.point, radius: sample.radius, normal: normalize3(normal) };
}

function boundFlareBySibling(flare, shaft, siblingDistance) {
  if (!(siblingDistance > 0)) return flare;
  const room = siblingDistance * 0.5;
  if (room >= flare) return flare;
  return round3(Math.max(shaft * 1.3, Math.min(flare, room)));
}

export function deriveSweepSkeleton(geometry, requirements = '') {
  const parts = Array.isArray(geometry?.parts) ? geometry.parts : [];
  if (!parts.length) return null;
  const source = String(requirements || geometry?.structural?.sourceText || geometry?.source || '');
  const stemPart = parts.find(part => /(?:stem|stalk|trunk)/i.test(part.role));
  const masses = parts.filter(part => part.branching !== true);
  const softCore = masses.find(part => (part.modifiers ?? []).includes('soft') || /mantle/i.test(part.role));
  const core = stemPart ?? softCore ?? parts[0];
  const stacked = parts.length === 2 && parts.every(part => part.branching !== true);
  const spiral = /\b(?:spiral|twist(?:ed)?)\b/i.test(source);
  const ribbed = /\brib(?:bed|s)?\b/i.test(source);
  const curled = /\bcurl(?:ed|ing|s)?\b/i.test(source);
  const lengthened = /\b(?:long|tapering)\b/i.test(source);
  const sweeps = [];
  const fusedParts = [];
  const joins = [];
  const fillets = [];
  const coreCount = 4;
  const yaw = (briefUnit(source, core.role) - 0.5) * 0.14;
  const rise = stacked ? 0.34 : 0.46 + briefUnit(source, 'rise') * 0.08;
  const corePoints = stacked
    ? [[yaw, -yaw, 0.2], [yaw * 0.4, 0.03, 0.32], [-yaw * 0.5, -0.025, 0.44], [yaw * 0.2, yaw, 0.54]]
    : stemPart
      ? [[yaw * 0.2, -yaw * 0.2, 0.1], [yaw * 0.15, 0.02, 0.32], [-yaw * 0.1, -0.015, 0.54], [yaw * 0.08, yaw * 0.1, 0.76]]
      : [[yaw, -yaw * 0.8, 0.18], [yaw * 0.7, 0.045, 0.2 + rise * 0.32], [-yaw * 0.85, -0.04, 0.2 + rise * 0.66], [yaw * 0.35, yaw * 1.1, 0.2 + rise]];
  const coreRadii = stacked
    ? sweepSeries(coreCount, 0.12, 0.21, 0.1)
    : stemPart
      ? sweepSeries(coreCount, 0.07, 0.055, 0.035)
      : sweepSeries(coreCount, softCore ? 0.16 : 0.1, softCore ? 0.24 : 0.21, softCore ? 0.14 : 0.085);
  sweeps.push({
    kind: 'sweep',
    name: core.role,
    points: corePoints,
    radii: coreRadii,
    eccentricities: sweepSeries(coreCount, 1.08, 1.22, 1.1),
    profiles: sweepSeries(coreCount, 2.05, 2.25, 2.1),
    twists: spiral && /(?:shell|coil)/i.test(core.role) ? sweepSeries(coreCount, 0.2, 1.4, 2.6) : sweepSeries(coreCount, 0.04, 0.16, 0.26),
    smoothK: 0.05,
    ...(ribbed && /(?:shell|coil)/i.test(core.role) ? { ribs: 9, ribAmp: 0.11 } : {})
  });
  fusedParts.push({
    name: core.role,
    semanticId: core.id,
    points: [corePoints[1]],
    radii: [coreRadii[1]],
    size: [round3(coreRadii[1] * 2.4), round3(coreRadii[1] * 2.1), round3(rise)]
  });
  if (stacked) {
    const neck = parts[1];
    const neckPoints = [
      [yaw * 0.15, yaw * 0.4, 0.46],
      [yaw * 0.1, yaw * 0.4, 0.62],
      [-yaw * 0.15, -yaw * 0.2, 0.72],
      [yaw * 0.05, yaw * 0.1, 0.82]
    ];
    const neckRadii = sweepSeries(4, 0.1, 0.07, 0.045);
    sweeps.push({
      kind: 'sweep',
      name: neck.role,
      points: neckPoints,
      radii: neckRadii,
      eccentricities: sweepSeries(4, 1.04, 1.1, 1.02),
      profiles: sweepSeries(4, 2.05, 2.2, 2.0),
      twists: sweepSeries(4, 0.04, 0.08, 0.12),
      smoothK: 0.04
    });
    fusedParts.push({
      name: neck.role,
      semanticId: neck.id,
      points: [neckPoints[2]],
      radii: [neckRadii[2]],
      size: [0.16, 0.14, 0.3]
    });
    joins.push(neckPoints[0]);
  } else {
    let stackTop = corePoints[corePoints.length - 1][2];
    for (const part of parts.filter(item => item !== core && item.branching !== true)) {
      const coreTopRadius = coreRadii[coreRadii.length - 1];
      const base = stackTop - coreTopRadius * 0.72;
      const coverBase = Math.max(0.1, coreTopRadius * 0.78);
      const points = Array.from({ length: 6 }, (_, index) => {
        const t = index / 5;
        const angle = spiral ? t * Math.PI * 2.8 : t * 0.4;
        const orbit = spiral ? 0.07 + t * 0.15 : 0.02;
        return [
          round3(corePoints[1][0] + Math.cos(angle) * orbit),
          round3(corePoints[1][1] + Math.sin(angle) * orbit),
          round3(base + t * 0.56)
        ];
      });
      const radii = sweepSeries(6, coverBase, coverBase * 0.72, coverBase * 0.32);
      sweeps.push({
        kind: 'sweep',
        name: part.role,
        points,
        radii,
        eccentricities: sweepSeries(6, 1.18, 1.42, 1.1),
        profiles: sweepSeries(6, 2.2, 2.6, 2.1),
        twists: spiral ? sweepSeries(6, 0.2, 1.6, 3.0) : sweepSeries(6, 0.04, 0.1, 0.16),
        smoothK: 0.04,
        ...(ribbed ? { ribs: 5, ribAmp: 0.25 } : {})
      });
      fusedParts.push({
        name: part.role,
        semanticId: part.id,
        points: [points[2]],
        radii: [radii[2]],
        size: [round3(coverBase * 3.2), round3(coverBase * 2.8), 0.44]
      });
      joins.push(points[0]);
      fillets.push({
        kind: 'capsule',
        start: points[0],
        end: corePoints[1],
        radius: round3(Math.max(coverBase * 0.92, coreTopRadius * 0.7)),
        smoothK: roleFillet(part.role + ' ' + core.role, coverBase)
      });
      stackTop = points[points.length - 1][2];
    }
    for (const part of parts.filter(item => item !== core && item.branching === true)) {
      const count = Math.max(1, part.count ?? 1);
      const limbs = [];
      for (let index = 0; index < count; index += 1) {
        const name = instanceName(part.role, index, count);
        const phase = briefUnit(source, name) * 0.5;
        const angle = count === 1
          ? 0.35 + phase
          : (index / count) * Math.PI * 2 + 0.21 + phase * 0.15;
        const reach = (lengthened ? 0.88 : 0.62) + (index % 2) * 0.12;
        const spread = curled || lengthened;
        const attach = spread
          ? [
            corePoints[1][0] + Math.cos(angle) * coreRadii[1] * 0.62,
            corePoints[1][1] + Math.sin(angle) * coreRadii[1] * 0.62,
            corePoints[1][2] - 0.02 + (index % 3) * 0.03
          ]
          : corePoints[Math.min(corePoints.length - 1, 1 + (index % 3))];
        const lift = spread ? (index % 2 === 0 ? 0.16 : -0.04) + index * 0.02 : 0.16 + index * 0.05;
        if (!spread) {
          // Spine attachments sit near the parent cap. A local-normal flare there
          // cut a sharp rim on the body arms, so those limbs keep the buried
          // center start that already cleared the surface-quality gate.
          const parentCenter = corePoints[1];
          const parentRadius = coreRadii[1];
          const rawOutward = [attach[0] - parentCenter[0], attach[1] - parentCenter[1], attach[2] - parentCenter[2]];
          const outward = Math.hypot(rawOutward[0], rawOutward[1], rawOutward[2]) < 1e-4
            ? [Math.cos(angle), Math.sin(angle), 0.08]
            : rawOutward;
          const root = offsetPoint(parentCenter, outward, parentRadius * 0.4);
          const collar = offsetPoint(parentCenter, outward, parentRadius * 0.92);
          const emerge = offsetPoint(parentCenter, outward, parentRadius * 1.18);
          const tip = [attach[0] + Math.cos(angle) * reach, attach[1] + Math.sin(angle) * reach * 0.9, attach[2] + lift];
          const points = [
            root,
            collar,
            emerge,
            [round3(attach[0] + Math.cos(angle) * reach * 0.36), round3(attach[1] + Math.sin(angle) * reach * 0.3), round3(attach[2] + lift * 0.35)],
            [round3(attach[0] + Math.cos(angle) * reach * 0.7), round3(attach[1] + Math.sin(angle) * reach * 0.62), round3(attach[2] + lift * 0.8)],
            [round3(tip[0]), round3(tip[1]), round3(tip[2])]
          ];
          const thick = 0.068 - (index % 2) * 0.01;
          const shaft = thick * 1.32;
          const tipRadius = thick * 0.42;
          const shaftDir = [points[3][0] - emerge[0], points[3][1] - emerge[1], points[3][2] - emerge[2]];
          const shaftLen = Math.hypot(shaftDir[0], shaftDir[1], shaftDir[2]) || 1;
          const outLen = Math.hypot(outward[0], outward[1], outward[2]) || 1;
          const alignment = Math.abs((shaftDir[0] * outward[0] + shaftDir[1] * outward[1] + shaftDir[2] * outward[2]) / (shaftLen * outLen));
          const flare = appendageRootFlare(parentRadius, shaft, 1 - alignment);
          const radii = flaredAppendageRadii(points.length, flare, shaft, tipRadius, 1);
          sweeps.push({
            kind: 'sweep',
            name,
            points,
            radii,
            eccentricities: sweepSeries(points.length, 1.08, 1.62 + (index % 2) * 0.12, 1.18),
            profiles: sweepSeries(points.length, 2.04, 2.28, 2.05),
            twists: sweepSeries(points.length, 0.05, 0.12 + index * 0.03, 0.22),
            smoothK: 0.11
          });
          fusedParts.push({
            name,
            semanticId: part.id,
            points: [points[Math.min(4, points.length - 1)]],
            radii: [radii[Math.min(4, radii.length - 1)]],
            size: [round3(reach), round3(thick * 2.2), round3(thick * 2.4)]
          });
          joins.push(collar);
          const fillet = roleFillet(part.role + ' ' + core.role, flare);
          fillets.push({
            kind: 'capsule',
            start: collar,
            end: emerge,
            radius: round3(Math.max(shaft * 0.92, 0.04)),
            smoothK: round3(Math.max(fillet, 0.08))
          });
          continue;
        }
        const frame = parentAttachmentFrame(corePoints, coreRadii, attach, [Math.cos(angle), Math.sin(angle), 0.08]);
        const thick = 0.068 - (index % 2) * 0.01;
        const shaft = spread ? thick * 0.95 : thick * 1.32;
        const tipRadius = spread ? thick * 0.22 : thick * 0.42;
        const exit = frame.radius + Math.max(shaft * 0.85, 0.04);
        const root = offsetPoint(frame.center, frame.normal, frame.radius * 0.42);
        const collar = offsetPoint(frame.center, frame.normal, frame.radius * 0.98);
        const emerge = offsetPoint(frame.center, frame.normal, exit);
        const bend = curled ? 0.28 + (index % 3) * 0.06 : 0;
        const side = index % 2 === 0 ? 1 : -1;
        const tip = [attach[0] + Math.cos(angle) * reach, attach[1] + Math.sin(angle) * reach * 0.9, attach[2] + lift];
        const reachPoint = [
          round3(attach[0] + Math.cos(angle) * reach * 0.36),
          round3(attach[1] + Math.sin(angle) * reach * 0.3),
          round3(attach[2] + lift * 0.35)
        ];
        const shaftDir = normalize3([
          reachPoint[0] - emerge[0],
          reachPoint[1] - emerge[1],
          reachPoint[2] - emerge[2]
        ]);
        const alignment = Math.abs(
          shaftDir[0] * frame.normal[0] + shaftDir[1] * frame.normal[1] + shaftDir[2] * frame.normal[2]
        );
        const turnDir = mixDirection(frame.normal, shaftDir, 0.55);
        const turn = offsetPoint(
          emerge,
          turnDir,
          frame.radius < 0.12 ? Math.max(shaft * 0.7, 0.035) : Math.max(shaft * 1.35, 0.06)
        );
        const points = [
          root,
          collar,
          emerge,
          ...(turn ? [turn] : []),
          reachPoint,
          [round3(attach[0] + Math.cos(angle) * reach * 0.7), round3(attach[1] + Math.sin(angle) * reach * 0.62), round3(attach[2] + lift * 0.8)],
          [round3(tip[0]), round3(tip[1]), round3(tip[2])]
        ];
        if (curled) {
          points.push(
            [round3(tip[0] + Math.cos(angle + 1.15) * bend), round3(tip[1] + Math.sin(angle + 1.15) * bend * side), round3(tip[2] - 0.06 - (index % 3) * 0.03)],
            [round3(tip[0] + Math.cos(angle + 2.05) * bend * 1.35), round3(tip[1] + Math.sin(angle + 2.05) * bend * 1.2 * side), round3(tip[2] - 0.14 - (index % 2) * 0.04)]
          );
        }
        limbs.push({
          name,
          part,
          index,
          reach,
          thick,
          shaft,
          tipRadius,
          frame,
          root,
          collar,
          emerge,
          turn,
          points,
          flare: appendageRootFlare(frame.radius, shaft, 1 - alignment)
        });
      }
      for (const limb of limbs) {
        let siblingDistance = Infinity;
        for (const other of limbs) {
          if (other === limb) continue;
          siblingDistance = Math.min(siblingDistance, Math.hypot(
            limb.emerge[0] - other.emerge[0],
            limb.emerge[1] - other.emerge[1],
            limb.emerge[2] - other.emerge[2]
          ));
        }
        const flare = boundFlareBySibling(limb.flare, limb.shaft, siblingDistance);
        const radii = flaredAppendageRadii(limb.points.length, flare, limb.shaft, limb.tipRadius);
        sweeps.push({
          kind: 'sweep',
          name: limb.name,
          points: limb.points,
          radii,
          eccentricities: sweepSeries(limb.points.length, 1.08, 1.62 + (limb.index % 2) * 0.12, 1.18),
          profiles: sweepSeries(limb.points.length, 2.04, 2.28, 2.05),
          twists: sweepSeries(limb.points.length, 0.05, 0.12 + limb.index * 0.03, curled ? 0.55 : 0.22),
          smoothK: 0.11
        });
        fusedParts.push({
          name: limb.name,
          semanticId: limb.part.id,
          points: [limb.points[Math.min(limb.points.length - 2, limb.points.length > 7 ? 5 : 4)]],
          radii: [radii[Math.min(radii.length - 2, radii.length > 7 ? 5 : 4)]],
          size: [round3(limb.reach), round3(limb.thick * 2.2), round3(limb.thick * 2.4)]
        });
        joins.push(limb.collar);
        const fillet = roleFillet(limb.part.role + ' ' + core.role, flare);
        fillets.push({
          kind: 'capsule',
          start: limb.collar,
          end: limb.turn,
          radius: round3(Math.max(limb.shaft * 1.15, flare * 0.82, 0.055)),
          smoothK: round3(Math.max(fillet, 0.08))
        });
      }
    }
  }
  const primitives = [...sweeps, ...fillets];
  if (primitives.length < 1 || primitives.length > 16) return null;
  return { sweeps: primitives, fusedParts, joins, coreCenter: corePoints[1], smoothK: 0.05, resolution: 32 };
}

function compileSweptSkeletonOperations(geometry, selected, lod, requirements = '', authoredSkeleton = null) {
  const validation = authoredSkeleton == null ? null : validateAuthoredSweepSkeleton(geometry, authoredSkeleton);
  if (validation?.status === 'not_run') {
    return Object.freeze({
      schema: 'nyaninja/construction-operations/v1',
      status: 'not_run', reason: validation.reason,
      operations: Object.freeze([]), batches: Object.freeze([]),
      executed: false, verification: 'not_run', qualityPath: 'operator_authoring_required',
      recipeUsed: false, algorithms: Object.freeze(selected.map(item => item.operation).filter(Boolean))
    });
  }
  const plan = validation?.plan ?? deriveSweepSkeleton(geometry, requirements);
  if (validation?.status === 'ready') {
    const operations = [
      { op: 'reset_scene', args: {} },
      { op: 'add_sdf_mesh', args: {
        name: 'Assembly', primitives: plan.sweeps,
        resolution: plan.resolution, smoothK: plan.smoothK,
        maxVertices: plan.maxVertices
      }, method: 'sdf_swept_skeleton', reason: 'OPERATOR_AUTHORED_SWEEP_GEOMETRY' },
      {
        op: 'run_isolated_script',
        args: {
          path: 'assets/application/scripts/retain-fused-assembly.py',
          inputs: { fusedPartsJson: JSON.stringify(plan.fusedParts), remove: [] },
          source: [
            'obj = bpy.data.objects.get("Assembly")',
            'if obj is None:',
            '    raise RuntimeError("ASSEMBLY_MISSING")',
            'obj["fusedParts"] = inputs["fusedPartsJson"]',
            'result = {"fusedParts": len(inputs["fusedPartsJson"])}'
        ].join('\n')
        }
      },
      { op: 'shade_smooth', args: { name: 'Assembly' } },
      { op: 'measure_geometry', args: {} },
      { op: 'inspect', args: {} }
    ];
    return Object.freeze({
      schema: 'nyaninja/construction-operations/v1',
      status: 'ready', operations: Object.freeze(operations),
      batches: Object.freeze([Object.freeze(operations)]),
      executed: false, verification: 'not_run',
      qualityPath: 'operator_authored_swept_skeleton',
      recipeUsed: false, lod,
      algorithms: Object.freeze(selected.map(item => item.operation).filter(Boolean))
    });
  }
  if (!plan) {
    return Object.freeze({
      schema: 'nyaninja/construction-operations/v1',
      status: 'not_run',
      reason: 'MODEL_AUTHORED_STRUCTURE_REQUIRED',
      operations: Object.freeze([]),
      batches: Object.freeze([]),
      executed: false,
      verification: 'not_run',
      qualityPath: 'operator_authoring_required',
      recipeUsed: false,
      algorithms: Object.freeze(selected.map(item => item.operation).filter(Boolean))
    });
  }
  const operations = [
    { op: 'reset_scene', args: {} },
    {
      op: 'add_sdf_mesh',
      args: {
        name: 'Assembly',
        resolution: plan.resolution,
        smoothK: plan.smoothK,
        maxVertices: 10000,
        primitives: plan.sweeps
      },
      method: 'sdf_swept_skeleton',
      reason: 'VERIFIED_SWEPT_SKELETON_METHOD'
    },
    {
      op: 'run_isolated_script',
      args: {
        path: 'assets/application/scripts/retain-fused-assembly.py',
        inputs: { fusedPartsJson: JSON.stringify(plan.fusedParts), remove: [] },
        source: [
          'obj = bpy.data.objects.get("Assembly")',
          'if obj is None:',
          '    raise RuntimeError("ASSEMBLY_MISSING")',
          'obj["fusedParts"] = inputs["fusedPartsJson"]',
          'result = {"fusedParts": len(inputs["fusedPartsJson"])}'
        ].join('\n')
      }
    },
    { op: 'shade_smooth', args: { name: 'Assembly' } },
    ...plan.joins.slice(0, 1).map(center => ({
      op: 'refine_local',
      args: { name: 'Assembly', tolerance: 0.018, maxVertices: 11000, center, radius: 0.15 }
    })),
    {
      op: 'deform_region',
      args: {
        name: 'Assembly',
        mode: 'noise',
        center: plan.coreCenter,
        radius: 0.26,
        amount: 0.016,
        frequency: 5.1,
        seed: 23
      }
    },
    { op: 'add_camera', args: { name: 'Camera', location: [2.4, -2.4, 1.4], lookAt: [0, 0, 0.42] } },
    { op: 'add_light', args: { name: 'Key', kind: 'AREA', location: [2.2, -1.6, 2.2], energy: 900 } },
    { op: 'measure_coverage', args: { name: 'Assembly' } },
    { op: 'measure_features', args: { name: 'Assembly' } },
    { op: 'measure_geometry', args: {} },
    { op: 'inspect', args: {} }
  ];
  return Object.freeze({
    schema: 'nyaninja/construction-operations/v1',
    operations: Object.freeze(operations),
    batches: Object.freeze([Object.freeze(operations)]),
    status: 'ready',
    executed: false,
    verification: 'not_run',
    qualityPath: 'sdf_swept_skeleton',
    lod: lod <= 0 ? 2 : lod >= 2 ? 0 : 1,
    recipeUsed: false,
    algorithms: Object.freeze(selected.map(item => item.operation).filter(Boolean))
  });
}

function compileSmoothTransitionOperations(geometry, selected, lod) {
  const plan = smoothAssemblyPlan(geometry);
  if (!plan) {
    return Object.freeze({
      schema: 'nyaninja/construction-operations/v1',
      status: 'not_run',
      reason: 'MODEL_AUTHORED_STRUCTURE_REQUIRED',
      operations: Object.freeze([]),
      batches: Object.freeze([]),
      executed: false,
      verification: 'not_run',
      qualityPath: 'operator_authoring_required',
      recipeUsed: false,
      algorithms: Object.freeze(selected.map(item => item.operation).filter(Boolean))
    });
  }
  const operations = [
    { op: 'reset_scene', args: {} },
    {
      op: 'add_sdf_mesh',
      args: {
        name: 'Assembly',
        resolution: plan.resolution,
        smoothK: plan.smoothK,
        maxVertices: 9000,
        primitives: plan.primitives
      },
      method: 'sdf_smooth_transition',
      reason: 'VERIFIED_SMOOTH_TRANSITION_METHOD'
    },
    {
      op: 'run_isolated_script',
      args: {
        path: 'assets/application/scripts/retain-fused-assembly.py',
        inputs: { fusedPartsJson: JSON.stringify(plan.fusedParts), remove: [] },
        source: [
          'obj = bpy.data.objects.get("Assembly")',
          'if obj is None:',
          '    raise RuntimeError("ASSEMBLY_MISSING")',
          'obj["fusedParts"] = inputs["fusedPartsJson"]',
          'result = {"fusedParts": len(inputs["fusedPartsJson"])}'
        ].join('\n')
      }
    },
    { op: 'shade_smooth', args: { name: 'Assembly' } },
    ...plan.joins.slice(0, 3).map(center => ({
      op: 'refine_local',
      args: { name: 'Assembly', tolerance: 0.02, maxVertices: 10000, center, radius: 0.16 }
    })),
    {
      op: 'deform_region',
      args: {
        name: 'Assembly',
        mode: 'noise',
        center: plan.coreCenter,
        radius: 0.28,
        amount: 0.022,
        frequency: 4.4,
        seed: 17
      }
    },
    { op: 'add_camera', args: { name: 'Camera', location: [2.4, -2.4, 1.4], lookAt: [0, 0, 0.42] } },
    { op: 'add_light', args: { name: 'Key', kind: 'AREA', location: [2.2, -1.6, 2.2], energy: 900 } },
    { op: 'measure_coverage', args: { name: 'Assembly' } },
    { op: 'measure_features', args: { name: 'Assembly' } },
    { op: 'measure_geometry', args: {} },
    { op: 'inspect', args: {} }
  ];
  return Object.freeze({
    schema: 'nyaninja/construction-operations/v1',
    operations: Object.freeze(operations),
    batches: Object.freeze([Object.freeze(operations)]),
    status: 'ready',
    executed: false,
    verification: 'not_run',
    qualityPath: 'sdf_smooth_transition',
    lod: lod <= 0 ? 2 : lod >= 2 ? 0 : 1,
    recipeUsed: false,
    algorithms: Object.freeze(selected.map(item => item.operation).filter(Boolean))
  });
}

export function compileConstructionOperations({
  requirements = '',
  structure = null,
  algorithms = [],
  lod = 1,
  authoredSkeleton = null
} = {}) {
  const geometry = structure ?? deriveCreativeGeometryStructure(requirements);
  const selected = Array.isArray(algorithms) ? algorithms : [];
  const operations = [{ op: 'reset_scene', args: {} }];
  const sweptSkeleton = selected.length > 0
    && selected.every(item => item.operation === 'add_sdf_mesh' &&
      ['VERIFIED_SWEPT_SKELETON_METHOD', 'OPERATOR_AUTHORED_SWEPT_METHOD'].includes(item.reason));
  if (authoredSkeleton != null && !sweptSkeleton) {
    return Object.freeze({
      schema: 'nyaninja/construction-operations/v1',
      status: 'not_run', reason: 'AUTHORED_SWEEP_METHOD_NOT_SELECTED',
      operations: Object.freeze([]), batches: Object.freeze([]),
      executed: false, verification: 'not_run', qualityPath: 'operator_authoring_required',
      recipeUsed: false, algorithms: Object.freeze(selected.map(item => item.operation).filter(Boolean))
    });
  }
  if (sweptSkeleton) {
    return compileSweptSkeletonOperations(geometry, selected, lod, requirements, authoredSkeleton);
  }
  const smoothTransition = selected.length > 0
    && selected.every(item => item.operation === 'add_sdf_mesh' && item.reason === 'VERIFIED_SMOOTH_TRANSITION_METHOD');
  if (smoothTransition) {
    return compileSmoothTransitionOperations(geometry, selected, lod);
  }
  const primitiveOnly = selected.length > 0
    && selected.every(item => item.operation === 'add_primitive')
    && geometry.parts.every(part => part.organic !== true && part.branching !== true)
    && geometry.acceptance?.groundContact !== true
    && geometry.acceptance?.suspended !== true
    && geometry.acceptance?.connected !== true;
  if (primitiveOnly) {
    for (const part of geometry.parts) {
      const count = Math.max(1, part.count);
      for (let index = 0; index < count; index += 1) {
        const name = instanceName(part.role, index, count);
        const location = layoutPoint(part, index, count);
        operations.push({
          op: 'add_primitive',
          args: {
            kind: 'cylinder',
            name,
            semanticId: part.id,
            location,
            scale: [0.12, 0.12, 0.18]
          }
        });
        operations.push({ op: 'uv_unwrap', args: { name } });
        operations.push({ op: 'add_material', args: materialArgs(part, name) });
      }
    }
    operations.push({ op: 'add_camera', args: { name: 'Camera', location: [3.6, -3.6, 1.9], lookAt: [0, 0, 1.1] } });
    operations.push({ op: 'add_light', args: { name: 'Key', kind: 'AREA', location: [3.2, -2.4, 3.4], energy: 850 } });
    operations.push({ op: 'add_light', args: { name: 'Fill', kind: 'AREA', location: [-2.8, 2.4, 2.6], energy: 420 } });
    operations.push({ op: 'add_light', args: { name: 'Rim', kind: 'SUN', location: [-1.5, -2.8, 3.4] } });
    operations.push({ op: 'export_glb', args: { path: 'assets/application/export.glb' } });
    operations.push({ op: 'measure_geometry', args: {} });
    operations.push({ op: 'inspect', args: {} });
    const detail = lod <= 0 ? 2 : lod >= 2 ? 0 : 1;
    const batchSize = 60;
    const overBudget = operations.length > batchSize;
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
      qualityPath: 'primitive_selection',
      lod: detail,
      recipeUsed: false,
      algorithms: Object.freeze(selected.map(item => item.operation).filter(Boolean))
    });
  }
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
  // This compiler may propose geometry, but must never fabricate unsupported
  // anatomy or ground supports to make an incomplete brief appear complete.
  const ungrounded = [];
  if (!segments.length) ungrounded.push('NO_AUTHORED_SEGMENTS');
  if (segments.length > 24) ungrounded.push('SKELETON_SEGMENT_LIMIT_EXCEEDED');
  if ((geometry.parts.some(part => part.branching) || geometry.parts.some(part => (part.modifiers ?? []).includes('branching')))
      && !segments.some(segment => segment.role === 'branch')
      && !geometry.parts.some(part => /(?:deck|platform|arch)/i.test(part.role))) {
    ungrounded.push('BRANCH_TOPOLOGY_NOT_AUTHORED');
  }
  if (!hasSupport && geometry.acceptance?.groundContact) {
    ungrounded.push('GROUND_SUPPORTS_NOT_AUTHORED');
  }
  if (ungrounded.length) {
    return Object.freeze({
      schema: 'nyaninja/construction-operations/v1',
      status: 'not_run',
      reason: 'MODEL_AUTHORED_STRUCTURE_REQUIRED',
      unresolved: Object.freeze(ungrounded),
      operations: Object.freeze([]),
      batches: Object.freeze([]),
      executed: false,
      verification: 'not_run',
      qualityPath: 'operator_authoring_required',
      recipeUsed: false,
      algorithms: Object.freeze(selected.map(item => item.operation).filter(Boolean))
    });
  }
  operations.push({
    op: 'build_skeleton',
    args: { name: 'Body', semanticId: 'body', segments, voxelSize: 0.028, groundZ: 0.0, displace: 0.012 }
  });
  operations.push({ op: 'solve_ground_contact', args: { name: 'Body', groundZ: 0.0 } });
  operations.push({ op: 'shade_smooth', args: { name: 'Body' } });
  const style = materialStyle(geometry);
  operations.push({ op: 'apply_surface_material', args: { object: 'Body', style, color: materialColor(style), bake: true } });

  const payloadParts = classified.filter(item => item.role === 'suspended_payload');
  const connector = classified.find(item => item.role === 'connector');
  for (const item of payloadParts) {
    const count = Math.max(1, item.part.count ?? 1);
    for (let index = 0; index < count; index += 1) {
      const anchor = suspensionAnchor(segments, index, count);
      const payloadName = instanceName(item.part.role, index, count);
      const chainName = instanceName(connector?.part.role ?? 'chain', index, count);
      operations.push({ op: 'add_chain', args: { name: chainName, semanticId: connector?.part.id ?? 'chain', parent: 'Body', anchor, dropLength: 0.46 } });
      operations.push({
        op: 'add_suspended_payload',
        args: { name: payloadName, semanticId: item.part.id, parent: 'Body', chain: chainName, anchor, dropLength: 0.46, radius: 0.12, height: 0.28 }
      });
      operations.push({ op: 'apply_surface_material', args: { object: chainName, style: 'weathered_metal', color: [0.12, 0.12, 0.13] } });
      operations.push({ op: 'apply_surface_material', args: { object: payloadName + '_Frame', style: 'weathered_metal', color: [0.14, 0.13, 0.12] } });
      operations.push({ op: 'apply_surface_material', args: { object: payloadName + '_Glass', style: 'transmissive_enclosure', color: [1.0, 0.84, 0.56] } });
      operations.push({ op: 'apply_surface_material', args: { object: payloadName + '_Core', style: 'emissive_core', color: [1.0, 0.68, 0.25] } });
      operations.push({ op: 'shade_smooth', args: { name: chainName } });
      operations.push({ op: 'shade_smooth', args: { name: payloadName + '_Frame' } });
      operations.push({ op: 'shade_smooth', args: { name: payloadName + '_Glass' } });
      operations.push({ op: 'shade_smooth', args: { name: payloadName + '_Core' } });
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

  operations.push({ op: 'add_camera', args: { name: 'Camera', location: [4.2, -4.2, 2.2], lookAt: [0, 0, 1.05] } });
  operations.push({ op: 'add_light', args: { name: 'Key', kind: 'AREA', location: [3.4, -2.6, 3.8], energy: 1600 } });
  operations.push({ op: 'add_light', args: { name: 'Fill', kind: 'AREA', location: [-3.0, 2.6, 2.8], energy: 900 } });
  operations.push({ op: 'add_light', args: { name: 'Rim', kind: 'SUN', location: [-1.5, -2.8, 3.4], energy: 4.5 } });
  operations.push({ op: 'verify_structure', args: { name: 'Body', supports, suspended } });
  operations.push({ op: 'export_glb', args: { path: 'assets/application/export.glb' } });
  operations.push({ op: 'measure_geometry', args: {} });
  operations.push({ op: 'inspect', args: {} });
  const detail = lod <= 0 ? 2 : lod >= 2 ? 0 : 1;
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
    qualityPath: 'skeleton_manifold',
    lod: detail,
    recipeUsed: false,
    algorithms: Object.freeze(selected.map(item => item.operation).filter(Boolean))
  });
}

export function planCreativeConstructionComposition({
  requirements = '',
  structure = null,
  blenderOperations = BLENDER_BRIDGE_OPS,
  algorithmSteps = [],
  geometryAlgorithms = [],
  authoredSkeleton = null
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
      algorithms: geometryAlgorithms,
      authoredSkeleton
    }),
    composition,
    status,
    reason,
    executed: false,
    planningOnly: true,
    geometryOverride: false,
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
