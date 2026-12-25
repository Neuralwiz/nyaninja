/**
 * Separate creative acceptance levels. A later level never inherits a pass
 * from an earlier one. Missing evidence stays not_run.
 */
export const CREATIVE_ACCEPTANCE_SCHEMA = 'nyaninja/creative-acceptance-levels/v1';

const LEVELS = Object.freeze([
  'applicationExecution',
  'technicalArtifactValidity',
  'autonomousConstruction',
  'requirementSatisfaction',
  'visualQuality',
  'animationQuality',
  'productionReadiness'
]);

const STATUSES = new Set(['passed', 'failed', 'not_run', 'unknown', 'needs_human', 'measured']);

function statusOf(value, fallback = 'not_run') {
  return STATUSES.has(value) ? value : fallback;
}

export function projectCreativeAcceptanceLevels({
  applicationExecution = 'not_run',
  technicalArtifactValidity = 'not_run',
  autonomousConstruction = 'not_run',
  requirementSatisfaction = 'not_run',
  visualQuality = 'not_run',
  animationQuality = 'not_run',
  productionReadiness = 'not_run',
  modelCalls = 0,
  ordinaryChat = 'not_run',
  independentVisualAssessment = 'not_run'
} = {}) {
  const levels = {
    applicationExecution: statusOf(applicationExecution),
    technicalArtifactValidity: statusOf(technicalArtifactValidity),
    autonomousConstruction: statusOf(autonomousConstruction),
    requirementSatisfaction: statusOf(requirementSatisfaction),
    visualQuality: statusOf(visualQuality),
    animationQuality: statusOf(animationQuality),
    productionReadiness: statusOf(productionReadiness)
  };
  if (levels.technicalArtifactValidity === 'passed' && levels.visualQuality === 'passed' &&
      independentVisualAssessment !== 'passed') {
    levels.visualQuality = 'not_run';
  }
  if (Number(modelCalls) === 0 && ordinaryChat !== 'passed') {
    if (levels.autonomousConstruction === 'passed') levels.autonomousConstruction = 'not_run';
  }
  if (levels.visualQuality !== 'passed' || levels.animationQuality !== 'passed' ||
      levels.requirementSatisfaction !== 'passed') {
    if (levels.productionReadiness === 'passed') levels.productionReadiness = 'not_run';
  }
  return Object.freeze({
    schema: CREATIVE_ACCEPTANCE_SCHEMA,
    levels: Object.freeze(levels),
    ordinaryChat: statusOf(ordinaryChat),
    independentVisualAssessment: statusOf(independentVisualAssessment),
    triangleCountIsNotVisualQuality: true,
    generatorCannotAttestAesthetics: true,
    claimsAaa: false
  });
}

export function creativeAcceptanceLevelNames() {
  return LEVELS;
}
