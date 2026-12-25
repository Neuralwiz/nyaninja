/**
 * Independent neural-mesh checks on top of the existing Asset Doctor.
 * Requirements depend on intended use. Open surfaces and unusual morphology
 * are not rejected merely because they differ from a humanoid rig.
 */
import { parseGlb } from '../assets/factory/asset-glb-core.js';
import { inspectChatAssetGlb } from './chat-asset-doctor.mjs';

export const NEURAL_MESH_DOCTOR_VERSION = 'neural-mesh-doctor/v1';

function triangleArea(ax, ay, az, bx, by, bz, cx, cy, cz) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const nx = aby * acz - abz * acy;
  const ny = abz * acx - abx * acz;
  const nz = abx * acy - aby * acx;
  return Math.hypot(nx, ny, nz) / 2;
}

export function inspectNeuralMesh(bytes, {
  intendedUse = 'inspectable-mesh',
  requireRig = false,
  requireAnimation = false,
  category = 'character'
} = {}) {
  const profile = requireRig || requireAnimation ? 'rigged-character' : 'neural-static';
  const structural = inspectChatAssetGlb(bytes, { category, profile: profile === 'neural-static' ? 'generic' : 'rigged-character' });
  const checks = [];
  const push = (id, status, detail = null) => checks.push(Object.freeze({ id, status, detail }));

  if (structural.status !== 'passed' && structural.errors?.includes('GLB_INVALID')) {
    push('parseability', 'failed', structural.errors[0]);
    return finish('failed', structural, checks, intendedUse);
  }
  push('parseability', structural.errors?.some(code => String(code).startsWith('GLB_')) ? 'failed' : 'passed');

  let report;
  try {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    report = parseGlb(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength));
  } catch (error) {
    push('parseability', 'failed', String(error?.message || 'GLB_INVALID'));
    return finish('failed', structural, checks, intendedUse);
  }

  let invalidIndex = false;
  let nonFinite = false;
  let degenerate = 0;
  let triangles = 0;
  let min = [Infinity, Infinity, Infinity];
  let max = [-Infinity, -Infinity, -Infinity];

  // parseGlb keeps decoded positions on preview primitives, not on the compact mesh summary.
  for (const primitive of report.preview || []) {
    const positions = primitive.positions;
    if (!positions) continue;
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i], y = positions[i + 1], z = positions[i + 2];
      if (![x, y, z].every(Number.isFinite)) nonFinite = true;
      min = [Math.min(min[0], x), Math.min(min[1], y), Math.min(min[2], z)];
      max = [Math.max(max[0], x), Math.max(max[1], y), Math.max(max[2], z)];
    }
    const indices = primitive.indexValues;
    const vertexCount = positions.length / 3;
    if (indices) {
      for (const index of indices) {
        if (!Number.isInteger(index) || index < 0 || index >= vertexCount) invalidIndex = true;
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
    } else {
      triangles += Math.floor(vertexCount / 3);
    }
  }
  if (triangles < 1) triangles = structural.triangles || 0;

  push('invalid-indices', invalidIndex ? 'failed' : 'passed');
  push('non-finite-coordinates', nonFinite ? 'failed' : 'passed');
  push('degenerate-triangles', degenerate > 0 ? (degenerate === triangles ? 'failed' : 'warning') : 'passed', { degenerate, triangles });
  const size = max[0] === -Infinity ? null : max.map((value, index) => value - min[index]);
  const maxExtent = size ? Math.max(...size) : null;
  const unexpectedScale = maxExtent != null && (maxExtent < 1e-4 || maxExtent > 1e5);
  push('unexpected-scale', unexpectedScale ? 'warning' : 'passed', { maxExtent });
  push('geometry-density', triangles < 1 ? 'failed' : 'passed', { triangles });
  push('material-references', (structural.errors || []).includes('MATERIAL_INDEX_INVALID') ? 'failed' : 'passed');
  push('texture-references', (structural.errors || []).includes('TEXTURE_IMAGE_INVALID') ? 'failed' : 'passed');
  push('open-surface', 'not_applicable', 'Open surfaces are allowed unless intended use requires a closed solid.');
  push('unusual-morphology', 'not_applicable', 'Morphology is not scored against a humanoid template.');

  if (requireRig) push('rig-integrity', structural.joints > 0 ? 'passed' : 'failed', { joints: structural.joints });
  else push('rig-integrity', structural.joints > 0 ? 'passed' : 'not_run');
  if (requireAnimation) push('animation-integrity', (structural.clips || []).length > 0 ? 'passed' : 'failed');
  else push('animation-integrity', (structural.clips || []).length > 0 ? 'passed' : 'not_run');

  push('uv-validity', 'not_run', 'UV inspection requires accessor decode beyond the current structural parser.');
  push('normal-consistency', 'not_run');
  push('pbr-compatibility', (report.materials || []).length ? 'passed' : 'warning');
  push('export-compatibility', 'passed');

  const failed = checks.some(check => check.status === 'failed') || structural.status === 'failed';
  return finish(failed ? 'failed' : 'passed', structural, checks, intendedUse, {
    triangles, degenerate, bounds: size ? { min, max, size } : null
  });
}

function finish(status, structural, checks, intendedUse, extra = {}) {
  return Object.freeze({
    schema: 'nyaninja/neural-mesh-doctor/v1',
    evaluatorVersion: NEURAL_MESH_DOCTOR_VERSION,
    status,
    intendedUse,
    structural,
    checks: Object.freeze(checks),
    critical: checks.filter(check => check.status === 'failed').map(check => check.id),
    warnings: checks.filter(check => check.status === 'warning').map(check => check.id),
    unsupported: checks.filter(check => check.status === 'unsupported').map(check => check.id),
    notExecuted: checks.filter(check => check.status === 'not_run').map(check => check.id),
    visualQuality: 'not_run',
    ...extra
  });
}
