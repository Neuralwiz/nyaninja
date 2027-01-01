/**
 * Bind rendered defects to Blender objects, mesh regions, materials, modifiers,
 * bones, weights, animation channels, lights and cameras, then propose targeted
 * operations that preserve unaffected work.
 */
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const REPAIRABLE = Object.freeze({
  empty_silhouette: 'presentation_or_geometry',
  weak_silhouette: 'silhouette',
  cropped_presentation: 'camera_or_scale',
  underexposed_presentation: 'lighting',
  unnatural_connection: 'mesh_region',
  surface_discontinuity: 'mesh_region',
  faceted_surface: 'mesh_region',
  material_region: 'material',
  low_silhouette_complexity: 'silhouette',
  flat_surface_response: 'material',
  joint_deformation: 'weights_or_bones',
  foot_sliding: 'animation',
  frozen_motion: 'animation'
});

function namedMesh(meshes, defect) {
  if (typeof defect.object === 'string') {
    const match = meshes.find(item => item.name === defect.object);
    return match ?? null;
  }
  if (Array.isArray(defect.objects)) {
    for (const name of defect.objects) {
      const match = meshes.find(item => item.name === name);
      if (match) return match;
    }
  }
  return meshes.length === 1 ? meshes[0] : null;
}

function measuredBounds(object) {
  const box = object?.worldBounds;
  if (!box || !Array.isArray(box.min) || !Array.isArray(box.max) ||
      box.min.length !== 3 || box.max.length !== 3 ||
      ![...box.min, ...box.max].every(Number.isFinite) ||
      !box.min.every((v, axis) => v <= box.max[axis])) return null;
  return box;
}

function measuredConnectionMove(defect, observation) {
  // A bounding box can nominate a correction, never prove physical contact.
  // Refuse to mutate on names/positions alone or on stale scene evidence.
  if (!/^[a-f0-9]{64}$/.test(defect.sceneDigest ?? '') ||
      defect.sceneDigest !== observation?.sceneDigest ||
      !Number.isSafeInteger(defect.workspaceRevision) || defect.workspaceRevision < 0 ||
      defect.workspaceRevision !== observation?.workspaceRevision) return null;
  const objects = Array.isArray(observation?.objects) ? observation.objects : [];
  const child = objects.find(o => o.type === 'MESH' && o.name === defect.object);
  const parent = objects.find(o => o.type === 'MESH' && o.name === defect.parent);
  if (!child || !parent || child === parent ||
      child.meshIdentity !== defect.meshIdentity ||
      parent.meshIdentity !== defect.parentMeshIdentity ||
      !/^[a-f0-9]{64}$/.test(child.meshIdentity ?? '') ||
      !/^[a-f0-9]{64}$/.test(parent.meshIdentity ?? '')) return null;
  const a = measuredBounds(child);
  const b = measuredBounds(parent);
  const worldOrigin = Array.isArray(child.worldLocation) && child.worldLocation.length === 3 && child.worldLocation.every(Number.isFinite)
    ? child.worldLocation
    : (!child.parent && Array.isArray(child.location) && child.location.length === 3 && child.location.every(Number.isFinite)
      ? child.location
      : null);
  if (!a || !b || !worldOrigin) return null;
  // Minimum per-axis translation to make the two world AABBs meet.
  const delta = [0, 1, 2].map(axis => a.max[axis] < b.min[axis]
    ? b.min[axis] - a.max[axis]
    : a.min[axis] > b.max[axis] ? b.max[axis] - a.min[axis] : 0);
  if (!delta.some(x => Math.abs(x) > 0.02)) return null;
  if (child.parent) {
    const location = worldOrigin.map((v, axis) => Number((v + delta[axis]).toFixed(4)));
    return { op: 'transform', args: { name: child.name, space: 'world', location } };
  }
  if (!Array.isArray(child.location) || child.location.length !== 3 || !child.location.every(Number.isFinite)) return null;
  const location = child.location.map((v, axis) => Number((v + delta[axis]).toFixed(4)));
  return { op: 'transform', args: { name: child.name, location } };
}

export function groundVisualDefects({
  defects = [],
  observation = null,
  sceneDigest = null,
  renders = [],
  workspaceRevision = null
} = {}) {
  const objects = Array.isArray(observation?.objects) ? observation.objects : [];
  const meshes = objects.filter(item => item?.type === 'MESH');
  const armatures = objects.filter(item => item?.type === 'ARMATURE');
  const bones = armatures.flatMap(item => Array.isArray(item.bones) ? item.bones : []);
  const lights = Array.isArray(observation?.lights) ? observation.lights : [];
  const actions = Array.isArray(observation?.actions) ? observation.actions : [];
  const grounded = [];
  for (const defect of Array.isArray(defects) ? defects.slice(0, 16) : []) {
    if (!isRecord(defect) || typeof defect.kind !== 'string') continue;
    const isMotion = REPAIRABLE[defect.kind] === 'animation';
    const rig = isMotion ? armatures.find(item => item.name === defect.armature) : null;
    const mesh = isMotion ? null : namedMesh(meshes, defect);
    const candidates = isMotion ? (Array.isArray(rig?.bones) ? rig.bones : []) : bones;
    const bone = typeof defect.bone === 'string' && candidates.some(item => item.name === defect.bone)
      ? defect.bone
      : null;
    grounded.push(Object.freeze({
      kind: defect.kind,
      repairClass: REPAIRABLE[defect.kind] ?? 'inspect',
      sceneDigest: sceneDigest ?? observation?.sceneDigest ?? null,
      workspaceRevision: Number.isSafeInteger(workspaceRevision) ? workspaceRevision : null,
      view: defect.view ?? null,
      object: rig?.name ?? mesh?.name ?? null,
      parent: typeof defect.parent === 'string' &&
        objects.some(item => item.name === defect.parent && item.type === 'MESH') ? defect.parent : null,
      meshIdentity: mesh?.meshIdentity ?? null,
      parentMeshIdentity: objects.find(item => item.type === 'MESH' && item.name === defect.parent)?.meshIdentity ?? null,
      worldBounds: measuredBounds(mesh),
      ...(isMotion && bone && defect.plantTrial?.sceneDigest === sceneDigest &&
        defect.plantTrial?.workspaceRevision === workspaceRevision && defect.plantTrial?.armature === rig.name &&
        defect.plantTrial?.bone === bone ? { plantTrial: defect.plantTrial } : {}),
      meshRegion: mesh?.name ?? null,
      material: typeof defect.material === 'string' ? defect.material : (mesh?.materials?.[0] ?? null),
      materialSlots: Object.freeze(Array.isArray(mesh?.materials) ? mesh.materials.slice(0, 8) : []),
      modifiers: Object.freeze(Array.isArray(mesh?.modifiers) ? mesh.modifiers.slice(0, 8) : []),
      vertexGroups: Object.freeze(Array.isArray(mesh?.vertexGroups) ? mesh.vertexGroups.slice(0, 16) : []),
      weightSummary: Object.freeze(Array.isArray(mesh?.weightSummary) ? mesh.weightSummary.slice(0, 16) : []),
      bone,
      animationChannels: Object.freeze(actions.filter(item => !isMotion || item.name === defect.plantTrial?.action).flatMap(item => Array.isArray(item.channels) ? item.channels : []).slice(0, 16)),
      lights: Object.freeze(lights.slice(0, 8)),
      camera: renders.find(item => item.view === defect.view)?.camera ?? observation?.activeCamera ?? null,
      renderSha256: renders.find(item => item.view === defect.view)?.sha256 ?? null,
      preservedObjects: meshes.filter(item => item.name !== mesh?.name).map(item => item.name).slice(0, 16)
    }));
  }
  return Object.freeze({
    schema: 'nyaninja/creative-grounded-defects/v1',
    sceneDigest: sceneDigest ?? observation?.sceneDigest ?? null,
    workspaceRevision: Number.isSafeInteger(workspaceRevision) ? workspaceRevision : null,
    defects: Object.freeze(grounded)
  });
}

// Necessary (not sufficient) condition for simultaneous mesh contact:
 // the translated child AABB must intersect every parent AABB.
function jointTranslationRegion(object, parents, observation) {
  const meshes = (observation?.objects ?? []).filter(o => o.type === 'MESH');
  const child = measuredBounds(meshes.find(o => o.name === object));
  const bounds = parents.map(name => measuredBounds(meshes.find(o => o.name === name)));
  if (!child || bounds.some(b => !b)) return { status: 'not_run', reason: 'BOUNDS_MISSING' };
  const min = [0, 1, 2].map(axis => Math.max(...bounds.map(b => b.min[axis] - child.max[axis])));
  const max = [0, 1, 2].map(axis => Math.min(...bounds.map(b => b.max[axis] - child.min[axis])));
  if (![...min, ...max].every(Number.isFinite)) return { status: 'not_run', reason: 'BOUNDS_INVALID' };
  if (min.some((v, axis) => v > max[axis])) return { status: 'infeasible_translation', min, max, contactVerified: false };
  return { status: 'candidate_region', min, max,
    candidateDelta: min.map((v, axis) => Math.max(v, Math.min(0, max[axis]))),
    contactVerified: false };
}

export function repairDefectIdentity(defect) {
  if (!/^[a-f0-9]{64}$/.test(defect?.sceneDigest ?? '') ||
      !Number.isSafeInteger(defect.workspaceRevision) || defect.workspaceRevision < 0) return null;
  return JSON.stringify([defect.kind, defect.object ?? null, defect.parent ?? null,
    defect.bone ?? null, defect.view ?? null, defect.sceneDigest, defect.workspaceRevision,
    defect.meshIdentity ?? null, defect.parentMeshIdentity ?? null, defect.renderSha256 ?? null]);
}

export function proposeTargetedRepairs({ grounded = null, observation = null } = {}) {
  const defects = Array.isArray(grounded?.defects) ? grounded.defects : [];
  const operations = [];
  const operationBindings = [];
  const investigations = [];
  const used = new Set();
  // All connection constraints on a child share the same starting geometry.
  // Multiple parents require a joint experiment, not sequential absolute moves.
  const parentsByObject = new Map();
  for (const defect of defects) {
    if (defect.kind !== 'unnatural_connection' || !defect.object || !defect.parent ||
        defect.sceneDigest !== observation?.sceneDigest ||
        defect.workspaceRevision !== observation?.workspaceRevision) continue;
    if (!parentsByObject.has(defect.object)) parentsByObject.set(defect.object, new Set());
    parentsByObject.get(defect.object).add(defect.parent);
  }
  for (const defect of defects) {
    if (!/^[a-f0-9]{64}$/.test(defect.sceneDigest ?? '') || defect.sceneDigest !== observation?.sceneDigest ||
        !Number.isSafeInteger(defect.workspaceRevision) || defect.workspaceRevision < 0 ||
        defect.workspaceRevision !== observation?.workspaceRevision) continue;
    const sceneWide = ['underexposed_presentation', 'cropped_presentation', 'empty_silhouette'].includes(defect.kind);
    const key = JSON.stringify([defect.kind, sceneWide ? null : defect.object ?? null,
      defect.parent ?? null, defect.bone ?? null, defect.view ?? null]);
    if (used.has(key)) continue;
    used.add(key);
    if (defect.kind === 'unnatural_connection' && (parentsByObject.get(defect.object)?.size ?? 0) <= 1) {
      const correction = measuredConnectionMove(defect, observation);
      if (correction) {
        operations.push(correction);
        operationBindings.push(Object.freeze({ defectIdentity: repairDefectIdentity(defect), operation: correction }));
        continue;
      }
    }
    // Creative choices require context-specific experiments, not preset edits.
    investigations.push(Object.freeze({
      kind: defect.kind, repairClass: defect.repairClass ?? 'inspect',
      object: defect.object ?? null, parent: defect.parent ?? null,
      bone: defect.bone ?? null, view: defect.view ?? null,
      sceneDigest: defect.sceneDigest, workspaceRevision: defect.workspaceRevision,
      ...(defect.kind === 'unnatural_connection' && (parentsByObject.get(defect.object)?.size ?? 0) > 1 ? {
        jointConstraintParents: Object.freeze([...parentsByObject.get(defect.object)].sort()),
        translationRegion: Object.freeze(jointTranslationRegion(defect.object, [...parentsByObject.get(defect.object)], observation))
      } : {}),
      next: 'formulate_and_test_intervention',
      preserveUnaffected: true
    }));
    // Motion trials are evidence only. Never replace the active clip with a generic action.
  }
  return Object.freeze({
    schema: 'nyaninja/creative-repair-brief/v1',
    regenerateEntireAsset: false,
    preserveUnaffected: true,
    operations: Object.freeze(operations.slice(0, 8)),
    operationBindings: Object.freeze(operationBindings.slice(0, 8)),
    investigations: Object.freeze(investigations.slice(0, 8)),
    visualQuality: 'not_run',
    independentVerification: 'not_run'
  });
}
