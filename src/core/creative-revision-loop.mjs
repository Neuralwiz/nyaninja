/**
 * Evidence-driven creative revision on the existing Operator path.
 * Not a second planner. Stops when requirements are satisfied, improvement
 * is unjustified, or the authorized budget is exhausted.
 */
import { createHash } from 'node:crypto';
import { repairDefectIdentity } from './creative-visual-repair.mjs';
import { canonicalJson } from './journal.mjs';
import { creativeRenderCoverage } from './creative-visual-critic.mjs';
// Measurement-only optimization helpers; final visual acceptance remains independent.
export { evaluateGeometryTradeoffs, estimateGeometrySensitivity } from './geometry-tradeoff-evaluation.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(canonicalJson(value)).digest('hex');

export function formulateCreativeRepairHypothesis({ defect = null, repair = null } = {}) {
  if (!isRecord(defect) || typeof defect.kind !== 'string') {
    return Object.freeze({ status: 'not_run', reason: 'DEFECT_MISSING' });
  }
  const trial = defect.plantTrial;
  if (defect.kind === 'foot_sliding' && trial?.status === 'measured' && trial.applied === false &&
      repairDefectIdentity(defect) !== null && trial.workspaceRevision === defect.workspaceRevision &&
      trial.sceneDigest === defect.sceneDigest && trial.bone === defect.bone && trial.armature === defect.object) {
    return Object.freeze({
      schema: 'nyaninja/creative-repair-hypothesis/v1',
      id: digest(trial).slice(0, 16), defect: defect.kind, object: defect.object,
      hypothesis: 'Holding this endpoint relative to the support should reduce planted drift.',
      trial, intervention: null, preserveUnaffected: true,
      status: trial.reviewable === true ? 'measured_only' : 'rejected',
      falsifiers: ['Contact loss', 'Increased sliding', 'Discontinuity at plant boundaries',
        'Unexpected motion of other joints', 'Unchanged or larger drift']
    });
  }
  const identity = repairDefectIdentity(defect);
  const bindings = identity && Array.isArray(repair?.operationBindings)
    ? repair.operationBindings.filter(binding => binding?.defectIdentity === identity &&
        isRecord(binding.operation) && Array.isArray(repair.operations) &&
        repair.operations.some(op => isRecord(op) && digest(op) === digest(binding.operation)))
    : [];
  const operation = bindings.length === 1 ? bindings[0].operation : null;
  const investigation = Array.isArray(repair?.investigations) ? repair.investigations.find(item =>
    item.kind === defect.kind && item.object === (defect.object ?? null) &&
    item.parent === (defect.parent ?? null) && item.bone === (defect.bone ?? null) &&
    item.view === (defect.view ?? null) && item.sceneDigest === defect.sceneDigest &&
    item.workspaceRevision === defect.workspaceRevision) ?? null : null;
  return Object.freeze({
    schema: 'nyaninja/creative-repair-hypothesis/v1',
    id: digest({ kind: defect.kind, object: defect.object ?? null, parent: defect.parent ?? null,
      bone: defect.bone ?? null, view: defect.view ?? null, sceneDigest: defect.sceneDigest ?? null,
      workspaceRevision: defect.workspaceRevision ?? null, intervention: operation }).slice(0, 16),
    defect: defect.kind,
    object: defect.object ?? null,
    hypothesis: operation ? 'A targeted ' + operation.op + ' on ' + (defect.object ?? 'the bound object') +
      ' should reduce ' + defect.kind + ' without regenerating unaffected work.' : null,
    investigation,
    next: operation ? 'test_intervention' : investigation ? 'formulate_and_test_intervention' : 'obtain_grounded_evidence',
    intervention: operation,
    preserveUnaffected: true,
    falsifiers: Object.freeze([
      'Independent before/after comparison shows no defect reduction',
      'Unaffected objects change',
      'Scene digest is unbound'
    ]),
    status: operation ? 'open' : 'not_run'
  });
}

function boundVerdict(observation, critic) {
  const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  if (!critic || !['passed', 'failed'].includes(critic.visualQuality) ||
      critic.independentVisualAssessment !== critic.visualQuality ||
      !validHash(observation.sceneDigest) || observation.sceneDigest !== critic.sceneDigest ||
      !Array.isArray(observation.views) || !observation.views.length ||
      !observation.views.every(view => view?.status === 'measured' && typeof view.view === 'string') ||
      !Number.isSafeInteger(observation.workspaceRevision) || observation.workspaceRevision < 0 ||
      observation.workspaceRevision !== critic.workspaceRevision) return false;
  return creativeRenderCoverage(observation.views, critic.assessedRenders);
}

export function judgeCreativeRevision({
  before = null,
  after = null,
  independentBefore = null,
  independentAfter = null,
  remainingUsd = null,
  revisionCount = 0,
  maxRevisions = 4,
  significant = false,
  geometryTradeoffs = null
} = {}) {
  if (Number.isFinite(remainingUsd) && remainingUsd <= 0) {
    return Object.freeze({
      schema: 'nyaninja/creative-revision-judgment/v1',
      decision: 'stop',
      reason: 'AUTHORIZED_BUDGET_EXHAUSTED',
      accepted: false
    });
  }
  if (revisionCount >= maxRevisions) {
    return Object.freeze({
      schema: 'nyaninja/creative-revision-judgment/v1',
      decision: 'stop',
      reason: 'REVISION_BUDGET_EXHAUSTED',
      accepted: false
    });
  }
  if (!isRecord(before) || !isRecord(after)) {
    return Object.freeze({
      schema: 'nyaninja/creative-revision-judgment/v1',
      decision: 'not_run',
      reason: 'REVISION_EVIDENCE_INCOMPLETE',
      accepted: false
    });
  }
  const beforeDefects = Array.isArray(before.defects) ? before.defects.length : null;
  const afterDefects = Array.isArray(after.defects) ? after.defects.length : null;
  const measuredImproved = Number.isInteger(beforeDefects) && Number.isInteger(afterDefects) && afterDefects < beforeDefects;
  const viewNames = observation => JSON.stringify(observation.views.map(view => view.view).sort());
  const hasVerdict = critic => ['passed', 'failed'].includes(critic?.independentVisualAssessment);
  if (hasVerdict(independentBefore) || hasVerdict(independentAfter)) {
    if (!boundVerdict(before, independentBefore) || !boundVerdict(after, independentAfter) ||
        viewNames(before) !== viewNames(after) || beforeDefects == null || afterDefects == null) {
      return Object.freeze({
        schema: 'nyaninja/creative-revision-judgment/v1',
        decision: 'not_run', accepted: false, visualQuality: 'not_run',
        reason: 'COMPARABLE_INDEPENDENT_EVIDENCE_REQUIRED'
      });
    }
    // An optional measured geometry contract is an additional gate, not a visual verdict.
    // Unknown or unrelated scene measurements can never waive this gate.
    const geometryBound = geometryTradeoffs === null ||
      (geometryTradeoffs?.schema === 'nyaninja/geometry-tradeoffs/v1' &&
       geometryTradeoffs.status === 'measured_improvement' &&
       geometryTradeoffs.baselineSceneDigest === before.sceneDigest &&
       geometryTradeoffs.selectedSceneDigest === after.sceneDigest &&
       geometryTradeoffs.selected != null);
    // Reduced measured defects are not proof of aesthetic improvement, but
    // neither are two failed absolute verdicts proof of a failed intervention.
    if (geometryBound && measuredImproved &&
        independentBefore.visualQuality === 'failed' && independentAfter.visualQuality === 'failed') {
      return Object.freeze({
        schema: 'nyaninja/creative-revision-judgment/v1',
        decision: 'measured_only',
        reason: 'MEASURED_DEFECTS_REDUCED_VISUAL_ACCEPTANCE_PENDING',
        accepted: false,
        status: 'needs_human',
        independentComparisonVerified: true,
        visualQuality: 'failed',
        measuredDefectsAreNotVisualQuality: true
      });
    }
    const improved = independentAfter.visualQuality === 'passed' && independentBefore.visualQuality === 'failed' &&
      afterDefects <= beforeDefects && geometryBound;
    return Object.freeze({
      schema: 'nyaninja/creative-revision-judgment/v1',
      decision: improved ? 'accept' : 'reject',
      reason: improved ? 'INDEPENDENT_ASSESSMENT_IMPROVED' : !geometryBound ? 'GEOMETRY_TRADEOFF_UNRESOLVED' : 'INDEPENDENT_ASSESSMENT_DID_NOT_IMPROVE',
      accepted: improved,
      independentComparisonVerified: true,
      visualQuality: independentAfter?.visualQuality ?? 'not_run',
      measuredDefectsAreNotVisualQuality: true
    });
  }
  if (significant === true) {
    return Object.freeze({
      schema: 'nyaninja/creative-revision-judgment/v1',
      decision: 'not_run',
      reason: 'INDEPENDENT_IMPROVEMENT_EVIDENCE_REQUIRED',
      accepted: false,
      visualQuality: 'not_run',
      measuredDefectsAreNotVisualQuality: true
    });
  }
  if (measuredImproved) {
    return Object.freeze({
      schema: 'nyaninja/creative-revision-judgment/v1',
      decision: 'measured_only',
      reason: 'MEASURED_DEFECTS_REDUCED_VISUAL_QUALITY_NOT_RUN',
      accepted: false,
      status: 'needs_human',
      visualQuality: 'not_run',
      measuredDefectsAreNotVisualQuality: true
    });
  }
  return Object.freeze({
    schema: 'nyaninja/creative-revision-judgment/v1',
    decision: afterDefects === 0 ? 'stop' : 'reject',
    reason: afterDefects === 0 ? 'NO_MEASURED_DEFECTS_REMAINING' : 'REVISION_DID_NOT_REDUCE_DEFECTS',
    accepted: false,
    visualQuality: 'not_run',
    measuredDefectsAreNotVisualQuality: true
  });
}

export function projectRejectedCreativeRepair({ hypothesis = null, judgment = null } = {}) {
  // Only a definitive, independently evaluated rejection is negative knowledge.
  // Incomplete observation, budget stop and measured-only review are not failed techniques.
  if (!isRecord(hypothesis) || !isRecord(judgment) || judgment.decision !== 'reject' || judgment.accepted !== false ||
      judgment.independentComparisonVerified !== true ||
      judgment.reason !== 'INDEPENDENT_ASSESSMENT_DID_NOT_IMPROVE' ||
      hypothesis.status !== 'open' || !isRecord(hypothesis.intervention)) {
    return Object.freeze({ status: 'not_run', reason: 'NO_REJECTED_REPAIR' });
  }
  return Object.freeze({
    schema: 'nyaninja/creative-negative-knowledge/v1',
    status: 'recorded',
    hypothesisId: hypothesis.id ?? null,
    defect: hypothesis.defect ?? null,
    intervention: hypothesis.intervention ?? null,
    reason: judgment?.reason ?? 'REVISION_REJECTED',
    retrySameIntervention: false
  });
}
