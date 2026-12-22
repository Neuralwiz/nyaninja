/**
 * Asset Doctor for chat-produced GLBs.
 * Adapts the inspection invariants from Neuralwiz/Ninja asset-doctor-core and asset-glb-core:
 * real bytes, skin, clips and finite geometry. A failed check is not a preview.
 */
import { parseGlb } from '../assets/factory/asset-glb-core.js';

export function inspectChatAssetGlb(bytes, { category = 'character', profile = 'rigged-character' } = {}) {
  const errors = [];
  const warnings = [];
  let report;
  try {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    report = parseGlb(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength));
  }
  catch (error) {
    return { status: 'failed', errors: [String(error?.message || 'GLB_INVALID')], warnings, clips: [], joints: 0, triangles: 0 };
  }
  for (const item of report.diagnostics || []) {
    if (item.severity === 'error') errors.push(item.code);
    else warnings.push(item.code);
  }
  const triangles = (report.meshes || []).reduce((sum, mesh) => sum + mesh.primitives.reduce((inner, prim) => inner + Math.floor((prim.indices || 0) / 3), 0), 0);
  const joints = report.counts?.joints || report.skins?.[0]?.joints || 0;
  const clips = (report.animations || []).map(clip => clip.name);
  if (profile === 'rigged-character') {
    if (!joints) errors.push('RIG_MISSING');
    if (!clips.includes('Idle')) errors.push('IDLE_CLIP_MISSING');
    if (clips.length < 2) errors.push('ANIMATION_CLIPS_MISSING');
  }
  const budget = category === 'boss' ? 220000 : 150000;
  if (profile === 'rigged-character') {
    if (triangles < 500) errors.push('MESH_TOO_SMALL');
    if (triangles > budget) errors.push('TRIANGLE_BUDGET');
  } else {
    if (!report.meshes?.length) errors.push('MESH_MISSING');
    if (triangles > budget) warnings.push('TRIANGLE_BUDGET');
  }
  return {
    status: errors.length ? 'failed' : 'passed',
    errors,
    warnings,
    clips,
    joints,
    triangles,
    profile,
    heightHint: null
  };
}
