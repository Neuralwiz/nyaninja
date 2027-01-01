import { createHash } from 'node:crypto';
import { verifyAutonomousResearchPlan } from './autonomous-research-loop.mjs';
import { verifyPlanBoundResearchDecisionValue } from './active-experiment-selection.mjs';

const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  : JSON.stringify(value);
const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
const fail = code => { throw new Error(code); };
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validId = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{1,47}$/.test(value);

/** Re-evaluates predeclared numeric criteria against separately supplied, source-linked observations. */
export function independentlyVerifyResearchResult({ plan, experimentId, observations, evaluatorId } = {}) {
  if (!verifyAutonomousResearchPlan(plan) || !validId(experimentId) || !Array.isArray(observations) ||
      observations.length < 1 || observations.length > 32 || typeof evaluatorId !== 'string' ||
      !evaluatorId.trim() || evaluatorId.length > 120) fail('RESEARCH_VERIFICATION_INPUT_INVALID');
  const experiment = plan.experimentPlan.ranked.find(item => item.id === experimentId);
  if (!experiment) fail('RESEARCH_VERIFICATION_EXPERIMENT_UNKNOWN');
  const evidence = new Map(plan.knowledgeState.evidence.map(item => [item.id, item]));
  const seen = new Set();
  const normalized = observations.map(item => {
    if (!record(item) || !validId(item.metric) || typeof item.value !== 'number' || !Number.isFinite(item.value) ||
        typeof item.unit !== 'string' || item.unit.length > 32 || !validId(item.evidenceRef)) fail('RESEARCH_OBSERVATION_INVALID');
    if (seen.has(item.metric)) fail('RESEARCH_OBSERVATION_DUPLICATE');
    seen.add(item.metric);
    const source = evidence.get(item.evidenceRef);
    if (!source || !['measured','published'].includes(source.status) || !source.sourceRef) fail('RESEARCH_OBSERVATION_EVIDENCE_INSUFFICIENT');
    return { metric: item.metric, value: item.value, unit: item.unit, evidenceRef: item.evidenceRef };
  });
  const checks = experiment.acceptanceCriteria.map(criteria => {
    const observation = normalized.find(item => item.metric === criteria.metric);
    if (!observation) return { metric: criteria.metric, status: 'unknown', reason: 'observation_missing' };
    if (observation.unit !== criteria.unit) return { metric: criteria.metric, status: 'unknown', reason: 'unit_mismatch' };
    const passed = criteria.operator === 'gte' ? observation.value >= criteria.threshold
      : criteria.operator === 'lte' ? observation.value <= criteria.threshold : observation.value === criteria.threshold;
    return { metric: criteria.metric, status: passed ? 'pass' : 'fail', operator: criteria.operator,
      threshold: criteria.threshold, observed: observation.value, unit: observation.unit, evidenceRef: observation.evidenceRef };
  });
  const verdict = checks.some(item => item.status === 'fail') ? 'falsified'
    : checks.every(item => item.status === 'pass') ? 'criteria_satisfied' : 'inconclusive';
  const body = { schema: 'nyaninja/research/independent-verification/v1', planSha256: plan.receiptSha256,
    experimentId, evaluatorId, checks, verdict,
    limitations: ['This verifier recomputes declared numeric criteria; it does not authenticate source documents or sensor calibration.',
      'A criteria_satisfied verdict is limited to the supplied observations and declared criteria; it is not scientific truth or safety approval.'] };
  return { ...body, verificationSha256: digest(body) };
}

export function verifyResearchVerificationReceipt(receipt) {
  try {
    if (!record(receipt) || receipt.schema !== 'nyaninja/research/independent-verification/v1' ||
        typeof receipt.verificationSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.verificationSha256) ||
        typeof receipt.planSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.planSha256) ||
        !validId(receipt.experimentId) || typeof receipt.evaluatorId !== 'string' ||
        !receipt.evaluatorId.trim() || receipt.evaluatorId.length > 120 ||
        !Array.isArray(receipt.checks) || receipt.checks.length < 1 || receipt.checks.length > 12 ||
        !['criteria_satisfied','falsified','inconclusive'].includes(receipt.verdict)) return false;
    const seen = new Set();
    for (const check of receipt.checks) {
      if (!record(check) || !validId(check.metric) || !['pass','fail','unknown'].includes(check.status) || seen.has(check.metric)) return false;
      seen.add(check.metric);
      if (check.status === 'unknown' && !['observation_missing','unit_mismatch'].includes(check.reason)) return false;
      if (check.status !== 'unknown' && (typeof check.operator !== 'string' ||
          !['gte','lte','eq'].includes(check.operator) || typeof check.threshold !== 'number' ||
          !Number.isFinite(check.threshold) || typeof check.observed !== 'number' ||
          !Number.isFinite(check.observed) || typeof check.unit !== 'string' ||
          !validId(check.evidenceRef))) return false;
      if (check.status !== 'unknown') {
        const passed = check.operator === 'gte' ? check.observed >= check.threshold
          : check.operator === 'lte' ? check.observed <= check.threshold : check.observed === check.threshold;
        if (check.status !== (passed ? 'pass' : 'fail')) return false;
      }
    }
    const expectedVerdict = receipt.checks.some(check => check.status === 'fail') ? 'falsified'
      : receipt.checks.every(check => check.status === 'pass') ? 'criteria_satisfied' : 'inconclusive';
    if (receipt.verdict !== expectedVerdict) return false;
    const { verificationSha256, ...body } = receipt;
    return digest(body) === verificationSha256;
  } catch { return false; }
}

/** Structural binding only. The expected decision hash must come from trusted
 * execution history, not the result submitter. Source authentication and
 * replay protection remain the responsibility of the learning admission gate. */
export function verifyDecisionBoundResearchResult({ plan, selection, decision, verificationReceipt,
  expectedDecisionSha256 } = {}) {
  try {
    if (!verifyPlanBoundResearchDecisionValue(decision, plan, selection) ||
        decision.receiptSha256 !== expectedDecisionSha256 ||
        !verifyResearchVerificationReceipt(verificationReceipt) ||
        verificationReceipt.planSha256 !== plan.receiptSha256 ||
        verificationReceipt.experimentId !== decision.decision.selectedExperimentId ||
        verificationReceipt.verdict === 'inconclusive') return false;
    const experiment = plan.experimentPlan.ranked.find(row => row.id === verificationReceipt.experimentId);
    if (!experiment || !plan.experimentPlan.selected.includes(experiment.id) ||
        verificationReceipt.checks.length !== experiment.acceptanceCriteria.length) return false;
    const evidence = new Map(plan.knowledgeState.evidence.map(row => [row.id, row]));
    return experiment.acceptanceCriteria.every(criteria => {
      const check = verificationReceipt.checks.find(row => row.metric === criteria.metric);
      const source = evidence.get(check?.evidenceRef);
      return check && check.status !== 'unknown' && check.operator === criteria.operator &&
        check.threshold === criteria.threshold && check.unit === criteria.unit &&
        source && ['measured', 'published'].includes(source.status) && Boolean(source.sourceRef);
    });
  } catch { return false; }
}
