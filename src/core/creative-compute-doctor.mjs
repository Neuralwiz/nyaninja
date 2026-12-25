/**
 * Doctor profiles for Creative Compute Fabric outputs.
 * Reuses the existing chat GLB inspector. Neural drafts are static meshes;
 * procedural factory outputs remain rigged-character candidates.
 */
import { inspectChatAssetGlb } from './chat-asset-doctor.mjs';

export const CREATIVE_DOCTOR_PROFILES = Object.freeze({
  neural_static: 'generic',
  procedural_rigged: 'rigged-character'
});

const NEURAL_TRIANGLE_HARD_LIMIT = 180_000;
const NEURAL_TRIANGLE_SOFT_LIMIT = 80_000;

export function inspectCreativeComputeGlb(bytes, { profile = 'neural_static', category = 'character' } = {}) {
  const doctorProfile = CREATIVE_DOCTOR_PROFILES[profile] ?? profile;
  const report = inspectChatAssetGlb(bytes, { category, profile: doctorProfile });
  const errors = [...(report.errors || [])];
  const warnings = [...(report.warnings || [])];
  if (profile === 'neural_static') {
    if (report.triangles > NEURAL_TRIANGLE_HARD_LIMIT) errors.push('NEURAL_TRIANGLE_BUDGET');
    else if (report.triangles > NEURAL_TRIANGLE_SOFT_LIMIT) warnings.push('NEURAL_TRIANGLE_DENSITY');
    if (report.joints > 0) warnings.push('UNEXPECTED_SKIN');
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
