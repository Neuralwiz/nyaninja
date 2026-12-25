/**
 * Doctor profiles for Creative Compute Fabric outputs.
 * Reuses the existing chat GLB inspector. Neural drafts are static meshes;
 * procedural factory outputs remain rigged-character candidates.
 * Open surfaces and unusual morphology are not rejected unless intended use asks for them.
 */
import { parseGlb } from '../assets/factory/asset-glb-core.js';
import { inspectChatAssetGlb } from './chat-asset-doctor.mjs';

export const CREATIVE_DOCTOR_PROFILES = Object.freeze({
  neural_static: 'generic',
  procedural_rigged: 'rigged-character'
});

const NEURAL_TRIANGLE_HARD_LIMIT = 180_000;
const NEURAL_TRIANGLE_SOFT_LIMIT = 80_000;

function triangleArea(ax, ay, az, bx, by, bz, cx, cy, cz) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const nx = aby * acz - abz * acy;
  const ny = abz * acx - abx * acz;
  const nz = abx * acy - aby * acx;
  return Math.hypot(nx, ny, nz) / 2;
}

function inspectNeuralMeshIntegrity(bytes) {
  const errors = [];
  const warnings = [];
  let report;
  try {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    report = parseGlb(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength));
  } catch {
    return { errors, warnings, degenerate: 0, triangles: 0 };
  }
  let degenerate = 0;
  let triangles = 0;
  for (const primitive of report.preview || []) {
    const positions = primitive.positions;
    if (!positions) continue;
    const indices = primitive.indexValues;
    if (!indices) {
      triangles += Math.floor(positions.length / 9);
      continue;
    }
    for (let i = 0; i + 2 < indices.length; i += 3) {
      triangles += 1;
      const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
      const area = triangleArea(
        positions[a], positions[a + 1], positions[a + 2],
        positions[b], positions[b + 1], positions[b + 2],
        positions[c], positions[c + 1], positions[c + 2]
      );
      if (!(area > 1e-12)) degenerate += 1;
    }
  }
  if (triangles > 0 && degenerate === triangles) errors.push('NEURAL_MESH_DEGENERATE');
  else if (degenerate > 0) warnings.push('NEURAL_MESH_DEGENERATE_TRIANGLES');
  const size = report.bounds?.size;
  const maxExtent = Array.isArray(size) ? Math.max(...size) : null;
  if (maxExtent != null && (maxExtent < 1e-4 || maxExtent > 1e5)) warnings.push('NEURAL_MESH_UNEXPECTED_SCALE');
  return { errors, warnings, degenerate, triangles };
}

export function inspectCreativeComputeGlb(bytes, { profile = 'neural_static', category = 'character' } = {}) {
  const doctorProfile = CREATIVE_DOCTOR_PROFILES[profile] ?? profile;
  const report = inspectChatAssetGlb(bytes, { category, profile: doctorProfile });
  const errors = [...(report.errors || [])];
  const warnings = [...(report.warnings || [])];
  if (profile === 'neural_static') {
    if (report.triangles > NEURAL_TRIANGLE_HARD_LIMIT) errors.push('NEURAL_TRIANGLE_BUDGET');
    else if (report.triangles > NEURAL_TRIANGLE_SOFT_LIMIT) warnings.push('NEURAL_TRIANGLE_DENSITY');
    if (report.joints > 0) warnings.push('UNEXPECTED_SKIN');
    const integrity = inspectNeuralMeshIntegrity(bytes);
    errors.push(...integrity.errors);
    warnings.push(...integrity.warnings);
  }
  return Object.freeze({
    ...report,
    errors,
    warnings,
    status: errors.length ? 'failed' : 'passed',
    profile,
    visualQuality: 'not_run',
    rigging: profile === 'procedural_rigged' ? (report.joints ? 'present' : 'missing') : 'not_run',
    animation: profile === 'procedural_rigged' ? ((report.clips || []).length >= 2 ? 'present' : 'missing') : 'not_run'
  });
}

export function selectCreativeCandidate(candidates) {
  const rows = (Array.isArray(candidates) ? candidates : []).filter(item => item?.doctor?.status === 'passed' && item?.sha256);
  if (!rows.length) return null;
  return rows.slice().sort((a, b) => {
    const density = (a.doctor.triangles ?? 0) - (b.doctor.triangles ?? 0);
    if (density !== 0) return density;
    return String(a.sha256).localeCompare(String(b.sha256));
  })[0];
}
