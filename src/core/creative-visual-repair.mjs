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
  joint_deformation: 'weights_or_bones',
  foot_sliding: 'animation',
  frozen_motion: 'animation'
});

function namedMesh(meshes, defect) {
  if (typeof defect.object === 'string') {
    const match = meshes.find(item => item.name === defect.object);
    if (match) return match;
  }
  if (Array.isArray(defect.objects)) {
    for (const name of defect.objects) {
      const match = meshes.find(item => item.name === name);
      if (match) return match;
    }
  }
  return meshes.length === 1 ? meshes[0] : null;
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
      parent: typeof defect.parent === 'string' ? defect.parent : null,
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
      renderSha256: renders.find(item => item.view === defect.view)?.sha256 ?? renders[0]?.sha256 ?? null,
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

export function proposeTargetedRepairs({ grounded = null, observation = null } = {}) {
  const defects = Array.isArray(grounded?.defects) ? grounded.defects : [];
  const operations = [];
  const used = new Set();
  for (const defect of defects) {
    const sceneWide = defect.kind === 'underexposed_presentation' || defect.kind === 'cropped_presentation' ||
      defect.kind === 'empty_silhouette';
    const key = sceneWide ? defect.kind : defect.kind + ':' + (defect.object ?? '');
    if (used.has(key)) continue;
    used.add(key);
    if (defect.kind === 'underexposed_presentation') {
      operations.push({ op: 'add_light', args: { name: 'RepairFill', kind: 'AREA', location: [-2.4, 2.2, 2.6], energy: 220 } });
      continue;
    }
    if (defect.kind === 'unnatural_connection' && defect.object) {
      const mesh = observation?.objects?.find(item => item.name === defect.object && item.type === 'MESH');
      const parent = observation?.objects?.find(item => item.name === defect.parent);
      const meshCenter = Array.isArray(mesh?.worldBounds?.center) ? mesh.worldBounds.center
        : Array.isArray(mesh?.worldLocation) ? mesh.worldLocation : null;
      const parentCenter = Array.isArray(parent?.worldBounds?.center) ? parent.worldBounds.center
        : Array.isArray(parent?.worldLocation) ? parent.worldLocation : null;
      if (mesh && meshCenter && parentCenter) {
        const local = Array.isArray(mesh.location) ? mesh.location : meshCenter;
        const next = local.map((value, axis) =>
          Number((value + (parentCenter[axis] - meshCenter[axis]) * 0.82).toFixed(4)));
        operations.push({ op: 'transform', args: { name: mesh.name, location: next } });
      }
      continue;
    }
    if (defect.kind === 'cropped_presentation' || defect.kind === 'weak_silhouette' || defect.kind === 'empty_silhouette') {
      const mesh = observation?.objects?.find(item => item.name === defect.object && item.type === 'MESH');
      if (mesh) {
        const scale = Array.isArray(mesh.scale) ? mesh.scale : [1, 1, 1];
        const factor = defect.kind === 'cropped_presentation' ? 0.86 : 1.12;
        operations.push({
          op: 'transform',
          args: { name: mesh.name, scale: scale.map(value => Number((value * factor).toFixed(4))) }
        });
      }
      if (defect.kind !== 'empty_silhouette' && defect.object) {
        operations.push({ op: 'shade_smooth', args: { name: defect.object } });
      }
      continue;
    }
    if ((defect.kind === 'surface_discontinuity' || defect.kind === 'faceted_surface') && defect.object) {
      if (defect.kind === 'surface_discontinuity') {
        operations.push({ op: 'subdivision_surface', args: { name: defect.object, levels: 1 } });
      }
      operations.push({ op: 'shade_smooth', args: { name: defect.object } });
      continue;
    }
    if (defect.kind === 'material_region' && defect.object) {
      operations.push({
        op: 'add_material',
        args: { name: defect.material || 'RepairSurface', object: defect.object, roughness: 0.48, metallic: 0.12 }
      });
      continue;
    }
    if (defect.kind === 'joint_deformation' && defect.object) {
      operations.push({ op: 'correct_weights', args: { mesh: defect.object } });
      continue;
    }
    // Motion trials are evidence only. Never replace the active clip with a generic action.
  }
  return Object.freeze({
    schema: 'nyaninja/creative-repair-brief/v1',
    regenerateEntireAsset: false,
    preserveUnaffected: true,
    operations: Object.freeze(operations.slice(0, 8)),
    visualQuality: 'not_run',
    independentVerification: 'not_run'
  });
}
