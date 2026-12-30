/**
 * Application technique candidates for the existing Skill Engine.
 * Successful operations never inherit permission or verification.
 */
export function proposeApplicationTechnique({
  applicationId,
  operationId,
  prerequisites = [],
  evidenceDigests = [],
  toolchainVersion = null,
  scope = 'application.construct',
  falsifiers = []
} = {}) {
  if (typeof applicationId !== 'string' || typeof operationId !== 'string') {
    throw new Error('APPLICATION_TECHNIQUE_INVALID');
  }
  if (!Array.isArray(evidenceDigests) || evidenceDigests.length < 1) {
    return Object.freeze({
      status: 'hypothesis',
      reason: 'EVIDENCE_REQUIRED',
      grantsPermission: false,
      inheritsVerification: false
    });
  }
  return Object.freeze({
    schema: 'nyaninja/application-technique/v1',
    status: 'candidate',
    applicationId,
    operationId,
    prerequisites: Object.freeze([...prerequisites].slice(0, 12)),
    evidenceDigests: Object.freeze([...evidenceDigests].slice(0, 12)),
    toolchainVersion,
    scope,
    falsifiers: Object.freeze((falsifiers.length ? falsifiers : [
      'Independent scene observation fails',
      'Artifact hash mismatch',
      'Toolchain version differs'
    ]).slice(0, 8)),
    grantsPermission: false,
    inheritsVerification: false,
    creativeOutcome: null,
    techniqueKind: typeof scope === 'string' ? scope.slice(0, 64) : 'application.construct'
  });
}

export function proposeCreativeTechnique({
  kind = 'visual_defect_diagnosis',
  applicationId = 'blender',
  evidenceDigests = [],
  toolchainVersion = null,
  prerequisites = []
} = {}) {
  const scopes = new Set([
    'organic_geometry',
    'material_development',
    'anatomy_aware_rigging',
    'animation_repair',
    'rendering',
    'visual_defect_diagnosis',
    'targeted_refinement'
  ]);
  if (!scopes.has(kind)) throw new Error('CREATIVE_TECHNIQUE_KIND_INVALID');
  return proposeApplicationTechnique({
    applicationId,
    operationId: kind,
    prerequisites,
    evidenceDigests,
    toolchainVersion,
    scope: 'creative.' + kind,
    falsifiers: [
      'Independent visual measurement fails',
      'Scene digest mismatch',
      'Repair regenerated unaffected objects',
      'Toolchain version differs'
    ]
  });
}

export function techniqueApplicability(technique, { toolchainVersion, applicationId } = {}) {
  if (!technique || technique.schema !== 'nyaninja/application-technique/v1') {
    return Object.freeze({ applicable: false, reason: 'TECHNIQUE_MISSING', reverify: true });
  }
  if (technique.applicationId !== applicationId) {
    return Object.freeze({ applicable: false, reason: 'APPLICATION_MISMATCH', reverify: true });
  }
  if (technique.toolchainVersion != null && (!toolchainVersion || typeof toolchainVersion !== 'string')) {
    return Object.freeze({ applicable: false, reason: 'TOOLCHAIN_VERSION_UNKNOWN', reverify: true });
  }
  if (technique.toolchainVersion && toolchainVersion && technique.toolchainVersion !== toolchainVersion) {
    return Object.freeze({ applicable: false, reason: 'TOOLCHAIN_MISMATCH', reverify: true });
  }
  return Object.freeze({
    applicable: true,
    reason: null,
    reverify: true,
    grantsPermission: false,
    inheritsVerification: false
  });
}
