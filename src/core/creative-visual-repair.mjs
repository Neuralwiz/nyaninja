/**
 * Bind rendered defects to Blender objects, materials, bones and animation
 * channels, then propose targeted operations that preserve unaffected work.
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

export function groundVisualDefects({
  defects = [],
  observation = null,
  sceneDigest = null,
  renders = []
} = {}) {
  const objects = Array.isArray(observation?.objects) ? observation.objects : [];
  const meshes = objects.filter(item => item?.type === 'MESH');
  const armatures = objects.filter(item => item?.type === 'ARMATURE');
  const bones = armatures.flatMap(item => Array.isArray(item.bones) ? item.bones : []);
  const grounded = [];
  for (const defect of Array.isArray(defects) ? defects.slice(0, 16) : []) {
    if (!isRecord(defect) || typeof defect.kind !== 'string') continue;
    const targetMesh = defect.object && meshes.find(item => item.name === defect.object)
      ? defect.object
      : meshes[0]?.name ?? null;
    grounded.push(Object.freeze({
      kind: defect.kind,
      repairClass: REPAIRABLE[defect.kind] ?? 'inspect',
      sceneDigest: sceneDigest ?? observation?.sceneDigest ?? null,
      view: defect.view ?? null,
      object: targetMesh,
      material: meshes.find(item => item.name === targetMesh)?.materials?.[0] ?? null,
      bone: defect.bone && bones.some(item => item.name === defect.bone) ? defect.bone : (bones[0]?.name ?? null),
      camera: renders.find(item => item.view === defect.view)?.camera ?? observation?.activeCamera ?? null,
      preservedObjects: meshes.filter(item => item.name !== targetMesh).map(item => item.name).slice(0, 16)
    }));
  }
  return Object.freeze({
    schema: 'nyaninja/creative-grounded-defects/v1',
    sceneDigest: sceneDigest ?? observation?.sceneDigest ?? null,
    defects: Object.freeze(grounded)
  });
}

export function proposeTargetedRepairs({ grounded = null, observation = null } = {}) {
  const defects = Array.isArray(grounded?.defects) ? grounded.defects : [];
  const operations = [];
  const used = new Set();
  for (const defect of defects) {
    if (used.has(defect.kind)) continue;
    used.add(defect.kind);
    if (defect.kind === 'underexposed_presentation') {
      operations.push({ op: 'add_light', args: { name: 'RepairFill', kind: 'AREA', location: [-2.4, 2.2, 2.6], energy: 220 } });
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
      if (defect.kind !== 'empty_silhouette') {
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
    if ((defect.kind === 'foot_sliding' || defect.kind === 'frozen_motion') && defect.bone) {
      operations.push({
        op: 'add_action',
        args: {
          armature: observation?.objects?.find(item => item.type === 'ARMATURE')?.name,
          name: 'RepairMotion',
          keyframes: [
            { bone: defect.bone, frame: 1, location: [0, 0, 0] },
            { bone: defect.bone, frame: 12, location: [0, 0, 0.02] },
            { bone: defect.bone, frame: 24, location: [0, 0, 0] }
          ]
        }
      });
    }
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
