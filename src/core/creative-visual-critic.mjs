/**
 * Independent multimodal assessment of bound Blender renders.
 * The generator cannot attest aesthetic success. Pixel statistics are not
 * visual quality. Missing or unbound assessment stays not_run.
 */
const SHA256 = /^[a-f0-9]{64}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export const CREATIVE_VISUAL_CRITIC_SCHEMA = 'nyaninja/creative-visual-critic/v1';
export const CREATIVE_CRITIC_DIMENSIONS = Object.freeze([
  'originalityAndIdentity',
  'silhouette',
  'formCoherence',
  'surfaceTransitions',
  'materialQuality',
  'detailDistribution',
  'visualHierarchy',
  'articulation',
  'requirementSatisfaction'
]);
const OPTIONAL_CRITIC_DIMENSIONS = new Set(['articulation']);

// A view is an identity, not merely a hash: two legitimate viewpoints can
// produce identical bytes. Never count duplicates or silently drop a view.
export function creativeRenderCoverage(renders, assessedRenders) {
  function identities(items) {
    if (!Array.isArray(items) || !items.length || items.length > 12) return null;
    const map = new Map();
    for (const item of items) {
      if (!isRecord(item) || typeof item.view !== 'string' || !item.view.trim() ||
          item.view.length > 32 || !SHA256.test(item.sha256 ?? '') || map.has(item.view)) return null;
      map.set(item.view, item.sha256);
    }
    return map;
  }
  const expected = identities(renders);
  const actual = identities(assessedRenders);
  return !!expected && !!actual && expected.size === actual.size &&
    [...expected].every(([view, hash]) => actual.get(view) === hash);
}

function statusOf(value) {
  return ['passed', 'failed', 'not_run', 'unknown', 'needs_human', 'not_applicable'].includes(value) ? value : 'not_run';
}

export function assessCreativeVisualsIndependently({
  renders = [],
  sceneDigest = null,
  workspaceRevision = null,
  assessment = null,
  assessedRenders = null,
  assessmentSceneDigest = null,
  assessmentWorkspaceRevision = null,
  assessmentReason = null,
  assessorId = null,
  generatorId = null,
  technicalValidity = 'not_run'
} = {}) {
  const boundRenders = (Array.isArray(renders) ? renders : [])
    .filter(item => isRecord(item) && SHA256.test(item.sha256 ?? ''))
    .slice(0, 12);
  if (!boundRenders.length || !SHA256.test(sceneDigest ?? '')) {
    return Object.freeze({
      schema: CREATIVE_VISUAL_CRITIC_SCHEMA,
      status: 'not_run',
      reason: 'RENDER_EVIDENCE_UNBOUND',
      visualQuality: 'not_run',
      independentVisualAssessment: 'not_run',
      generatorAttestation: false,
      technicalValidityDoesNotImplyVisualQuality: true
    });
  }
  function unavailable(reason) {
    return Object.freeze({
      schema: CREATIVE_VISUAL_CRITIC_SCHEMA,
      status: 'not_run',
      reason,
      sceneDigest,
      workspaceRevision: Number.isSafeInteger(workspaceRevision) ? workspaceRevision : null,
      renderSha256: Object.freeze([]),
      requestedRenderSha256: Object.freeze(boundRenders.map(item => item.sha256)),
      dimensions: Object.freeze(Object.fromEntries(CREATIVE_CRITIC_DIMENSIONS.map(name => [name, 'not_run']))),
      visualQuality: 'not_run',
      independentVisualAssessment: 'not_run',
      generatorAttestation: false,
      technicalValidityDoesNotImplyVisualQuality: true,
      technicalValidity
    });
  }
  if (!isRecord(assessment)) return unavailable(assessmentReason || 'INDEPENDENT_ASSESSOR_UNAVAILABLE');
  if (typeof assessorId !== 'string' || !assessorId.trim() ||
      typeof generatorId !== 'string' || !generatorId.trim() || assessorId === generatorId) {
    return Object.freeze({
      schema: CREATIVE_VISUAL_CRITIC_SCHEMA,
      status: 'failed',
      reason: 'GENERATOR_CANNOT_ATTEST_AESTHETICS',
      visualQuality: 'not_run',
      independentVisualAssessment: 'failed',
      generatorAttestation: assessorId === generatorId,
      technicalValidityDoesNotImplyVisualQuality: true
    });
  }
  if (!creativeRenderCoverage(renders, assessedRenders)) return unavailable('ASSESSMENT_RENDER_COVERAGE_INCOMPLETE');
  if (!Number.isSafeInteger(workspaceRevision) || workspaceRevision < 0 ||
      assessmentSceneDigest !== sceneDigest || assessmentWorkspaceRevision !== workspaceRevision) {
    return unavailable('ASSESSMENT_CONTEXT_MISMATCH');
  }
  const findings = [];
  for (const finding of Array.isArray(assessment.findings) ? assessment.findings.slice(0, 12) : []) {
    if (!isRecord(finding) || !assessedRenders.some(item =>
      item.sha256 === finding.renderSha256 && item.view === finding.view)) {
      return unavailable('ASSESSMENT_FINDING_UNBOUND');
    }
    findings.push(Object.freeze({
      dimension: CREATIVE_CRITIC_DIMENSIONS.includes(finding.dimension) ? finding.dimension : 'requirementSatisfaction',
      renderSha256: finding.renderSha256,
      view: typeof finding.view === 'string' ? finding.view.slice(0, 32) : null,
      object: typeof finding.object === 'string' ? finding.object.slice(0, 63) : null,
      observation: String(finding.observation ?? '').slice(0, 240)
    }));
  }
  const dimensions = {};
  for (const name of CREATIVE_CRITIC_DIMENSIONS) {
    dimensions[name] = statusOf(assessment.dimensions?.[name]);
  }
  const failed = Object.values(dimensions).includes('failed') || findings.length > 0 && assessment.visualQuality === 'failed';
  const passed = CREATIVE_CRITIC_DIMENSIONS.every(name => {
    const status = dimensions[name];
    if (OPTIONAL_CRITIC_DIMENSIONS.has(name)) return status === 'passed' || status === 'not_applicable';
    return status === 'passed';
  }) && assessment.visualQuality === 'passed';
  return Object.freeze({
    schema: CREATIVE_VISUAL_CRITIC_SCHEMA,
    status: passed ? 'passed' : failed ? 'failed' : 'not_run',
    reason: passed || failed ? null : 'INDEPENDENT_ASSESSMENT_INCOMPLETE',
    assessorId,
    sceneDigest,
    workspaceRevision: Number.isSafeInteger(workspaceRevision) ? workspaceRevision : null,
    renderSha256: Object.freeze(assessedRenders.map(item => item.sha256)),
    assessedRenders: Object.freeze(assessedRenders.map(({ view, sha256 }) => Object.freeze({ view, sha256 }))),
    dimensions: Object.freeze(dimensions),
    findings: Object.freeze(findings),
    visualQuality: passed ? 'passed' : failed ? 'failed' : 'not_run',
    independentVisualAssessment: passed ? 'passed' : failed ? 'failed' : 'not_run',
    generatorAttestation: false,
    technicalValidityDoesNotImplyVisualQuality: true,
    claimsAaa: false
  });
}
