/**
 * Application technique candidates for the existing Skill Engine.
 * Successful operations never inherit permission or verification.
 */
export const CREATIVE_DOMAINS = Object.freeze(['geometry', 'uv', 'materials', 'rig', 'animation', 'placement', 'presentation']);
export function normalizeTechniqueDependencies(value) {
  if (!Array.isArray(value) || !value.length || value.some(key => !CREATIVE_DOMAINS.includes(key))) return null;
  return Object.freeze([...new Set(value)].sort());
}

export function proposeApplicationTechnique({
  applicationId,
  operationId,
  prerequisites = [],
  evidenceDigests = [],
  toolchainVersion = null,
  scope = 'application.construct',
  falsifiers = [],
  domainDependencies = null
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
    domainDependencies: normalizeTechniqueDependencies(domainDependencies),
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
  prerequisites = [],
  domainDependencies = null
} = {}) {
  const legacyDependencies = {
    organic_geometry: ['geometry'],
    material_development: ['geometry', 'uv', 'materials'],
    anatomy_aware_rigging: ['geometry', 'rig'],
    animation_repair: ['geometry', 'rig', 'animation', 'placement'],
    rendering: CREATIVE_DOMAINS,
    visual_defect_diagnosis: CREATIVE_DOMAINS,
    targeted_refinement: CREATIVE_DOMAINS
  };
  if (typeof kind !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(kind)) throw new Error('CREATIVE_TECHNIQUE_KIND_INVALID');
  const dependencies = normalizeTechniqueDependencies(domainDependencies ?? (Object.hasOwn(legacyDependencies, kind) ? legacyDependencies[kind] : null));
  if (!dependencies) throw new Error('CREATIVE_TECHNIQUE_DEPENDENCIES_REQUIRED');
  return proposeApplicationTechnique({
    applicationId,
    operationId: kind,
    prerequisites,
    evidenceDigests,
    toolchainVersion,
    scope: 'creative.' + kind,
    domainDependencies: dependencies,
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
