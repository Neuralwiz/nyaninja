import { createHash } from 'node:crypto';

export const MODEL_ADEQUACY_SCHEMA = 'nyaninja/research/model-adequacy-review/v1';
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  : JSON.stringify(value);
const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
const fail = code => { throw new Error(code); };
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validId = value => typeof value === 'string' && /^[a-z][A-Za-z0-9._-]{1,63}$/.test(value);
const EVIDENCE = new Set(['L0','L1','L2','L3','L4','L5']);
const PROVENANCE = new Set(['measured','published_estimate','assumption','generated_hypothesis','missing']);
const IMPACT = new Set(['exploratory','engineering','safety_critical']);

function normalizeManifest(input) {
  if (!isRecord(input) || !validId(input.id) || typeof input.version !== 'string' ||
      input.version.length < 1 || input.version.length > 64 ||
      typeof input.domain !== 'string' || input.domain.length < 1 || input.domain.length > 160 ||
      !isRecord(input.operatingEnvelope) || !Array.isArray(input.supportedOutputs) ||
      input.supportedOutputs.length < 1 || input.supportedOutputs.length > 32 ||
      !Array.isArray(input.requiredInputs) || input.requiredInputs.length > 64 ||
      !Array.isArray(input.knownLimitations) || input.knownLimitations.length > 64 ||
      !isRecord(input.validation)) fail('MODEL_MANIFEST_INVALID');
  const operatingEnvelope = {};
  for (const [key, range] of Object.entries(input.operatingEnvelope)) {
    if (!validId(key) || !isRecord(range) || typeof range.unit !== 'string' ||
        range.unit.length > 32 || typeof range.min !== 'number' || !Number.isFinite(range.min) ||
        typeof range.max !== 'number' || !Number.isFinite(range.max) || range.min > range.max) {
      fail('MODEL_ENVELOPE_INVALID');
    }
    operatingEnvelope[key] = { min: range.min, max: range.max, unit: range.unit };
  }
  const supportedOutputs = [...new Set(input.supportedOutputs)];
  if (supportedOutputs.length !== input.supportedOutputs.length ||
      supportedOutputs.some(value => !validId(value))) fail('MODEL_OUTPUTS_INVALID');
  const requiredInputs = input.requiredInputs.map(row => {
    if (!isRecord(row) || !validId(row.id) || typeof row.unit !== 'string' ||
        row.unit.length > 32 || !PROVENANCE.has(row.provenance) ||
        (row.sourceRef !== undefined && row.sourceRef !== null && (typeof row.sourceRef !== 'string' || row.sourceRef.length > 512))) {
      fail('MODEL_INPUT_PROVENANCE_INVALID');
    }
    return { id: row.id, unit: row.unit, provenance: row.provenance, sourceRef: row.sourceRef ?? null };
  });
  if (new Set(requiredInputs.map(row => row.id)).size !== requiredInputs.length) fail('MODEL_INPUT_DUPLICATE');
  const validation = input.validation;
  if (!EVIDENCE.has(validation.level) || !Number.isSafeInteger(validation.benchmarkCount) ||
      validation.benchmarkCount < 0 || validation.benchmarkCount > 10000 ||
      typeof validation.independentVerification !== 'boolean' ||
      typeof validation.sensitivityCharacterized !== 'boolean') fail('MODEL_VALIDATION_INVALID');
  const knownLimitations = input.knownLimitations.map(value => {
    if (typeof value !== 'string' || value.length < 1 || value.length > 500) fail('MODEL_LIMITATION_INVALID');
    return value;
  });
  return { id: input.id, version: input.version, domain: input.domain,
    operatingEnvelope, supportedOutputs, requiredInputs, knownLimitations,
    validation: { level: validation.level, benchmarkCount: validation.benchmarkCount,
      independentVerification: validation.independentVerification,
      sensitivityCharacterized: validation.sensitivityCharacterized } };
}

function buildProposals({ outOfEnvelope, unsupportedOutputs, missingInputs, weakProvenance, validation, impact }) {
  const proposals = [];
  if (outOfEnvelope.length) proposals.push({
    id: 'characterize-operating-boundary', priority: 1, kind: 'domain_characterization',
    question: 'Where does the current model stop matching the intended operating domain?',
    requiredEvidence: ['independent measurements or authoritative reference cases', 'declared boundary conditions', 'residuals across the boundary'],
    blocking: true
  });
  if (missingInputs.length || weakProvenance.length) proposals.push({
    id: 'resolve-input-pedigree', priority: 2, kind: 'parameter_provenance',
    question: 'Which required inputs can be traced to measurements or versioned published sources, and which remain assumptions?',
    requiredEvidence: ['source and revision', 'retrieval date and exact location', 'units and transformation record', 'owner-approved disposition for unresolved assumptions'],
    blocking: true
  });
  if (unsupportedOutputs.length) proposals.push({
    id: 'extend-model-contract', priority: 3, kind: 'model_scope_extension',
    question: 'What equations, state variables and validation data are needed to support the requested outputs?',
    requiredEvidence: ['explicit model change proposal', 'new supported-range contract', 'tests and independent benchmark cases'],
    blocking: true
  });
  if (validation.benchmarkCount === 0 || !validation.independentVerification) proposals.push({
    id: 'independent-benchmark-reproduction', priority: 4, kind: 'independent_verification',
    question: 'Can an independent implementation or evaluator reproduce named reference cases within declared tolerances?',
    requiredEvidence: ['versioned reference cases', 'independent evaluator identity', 'predeclared tolerances', 'reproduction residuals'],
    blocking: impact !== 'exploratory'
  });
  if (!validation.sensitivityCharacterized) proposals.push({
    id: 'sensitivity-and-uncertainty', priority: 5, kind: 'sensitivity_experiment',
    question: 'Which declared uncertain inputs materially change the result within the supported envelope?',
    requiredEvidence: ['declared input ranges and provenance', 'predeclared perturbation design', 'per-output sensitivity results'],
    blocking: impact !== 'exploratory'
  });
  if (!proposals.length) proposals.push({
    id: 'challenge-model-envelope', priority: 6, kind: 'adversarial_counterexample_search',
    question: 'Can bounded, documented counterexample searches find cases that violate the model contract?',
    requiredEvidence: ['search bounds', 'counterexample or exhausted-search receipt', 'replayable inputs and outputs'],
    blocking: false
  });
  return proposals;
}

/**
 * Reviews declared model scope and evidence. This does not infer scientific truth,
 * estimate probabilities or run the proposed follow-up experiments.
 */
export function reviewModelAdequacy({ model, question } = {}) {
  const manifest = normalizeManifest(model);
  if (!isRecord(question) || !isRecord(question.operatingPoint) ||
      !Array.isArray(question.requestedOutputs) || question.requestedOutputs.length < 1 ||
      question.requestedOutputs.length > 32 || !IMPACT.has(question.decisionImpact)) {
    fail('MODEL_REVIEW_QUESTION_INVALID');
  }
  const requestedOutputs = [...new Set(question.requestedOutputs)];
  if (requestedOutputs.length !== question.requestedOutputs.length ||
      requestedOutputs.some(value => !validId(value))) fail('MODEL_REVIEW_OUTPUTS_INVALID');
  const outOfEnvelope = [];
  for (const [key, value] of Object.entries(question.operatingPoint)) {
    if (typeof value !== 'number' || !Number.isFinite(value)) fail('MODEL_REVIEW_OPERATING_POINT_INVALID');
    const range = manifest.operatingEnvelope[key];
    if (!range) outOfEnvelope.push({ variable: key, value, reason: 'not_in_declared_envelope' });
    else if (value < range.min || value > range.max) outOfEnvelope.push({
      variable: key, value, unit: range.unit, supportedMin: range.min, supportedMax: range.max,
      reason: 'outside_declared_range'
    });
  }
  const unsupportedOutputs = requestedOutputs.filter(value => !manifest.supportedOutputs.includes(value));
  const supplied = new Set(Object.keys(question.operatingPoint));
  const missingInputs = manifest.requiredInputs.filter(row => !supplied.has(row.id) && row.provenance !== 'missing')
    .map(row => ({ id: row.id, unit: row.unit }));
  const weakProvenance = manifest.requiredInputs.filter(row =>
    ['assumption','generated_hypothesis','missing'].includes(row.provenance))
    .map(row => ({ id: row.id, unit: row.unit, provenance: row.provenance }));
  const blockingReasons = [];
  if (outOfEnvelope.length) blockingReasons.push('operating_point_outside_declared_envelope');
  if (unsupportedOutputs.length) blockingReasons.push('requested_output_not_supported');
  if (missingInputs.length) blockingReasons.push('required_input_not_supplied');
  if (weakProvenance.some(row => row.provenance === 'missing')) blockingReasons.push('required_input_has_no_value_or_provenance');
  if (question.decisionImpact !== 'exploratory' &&
      (manifest.validation.level === 'L0' || manifest.validation.level === 'L1' ||
       !manifest.validation.independentVerification || manifest.validation.benchmarkCount === 0)) {
    blockingReasons.push('evidence_level_insufficient_for_declared_decision_impact');
  }
  if (question.decisionImpact === 'safety_critical') {
    blockingReasons.push('safety_critical_decisions_are_out_of_scope_for_this_reviewer');
  }
  const proposals = buildProposals({ outOfEnvelope, unsupportedOutputs, missingInputs, weakProvenance,
    validation: manifest.validation, impact: question.decisionImpact });
  const disposition = blockingReasons.length ? 'insufficient_model' : 'scoped_review_only';
  const body = {
    schema: MODEL_ADEQUACY_SCHEMA, model: manifest,
    question: { operatingPoint: question.operatingPoint, requestedOutputs, decisionImpact: question.decisionImpact },
    findings: { outOfEnvelope, unsupportedOutputs, missingInputs, weakProvenance,
      knownLimitations: manifest.knownLimitations, validation: manifest.validation },
    disposition, blockingReasons, proposedNextExperiments: proposals,
    admission: 'model_scope_and_evidence_review_only',
    caveat: 'This review checks declared metadata and evidence fields only. It does not validate equations, establish scientific truth, estimate real-world risk or execute proposed experiments. A scoped_review_only result is not engineering approval or a safety assessment.'
  };
  return { ...body, reviewSha256: digest(body) };
}

export function verifyModelAdequacyReview(result) {
  try {
    if (!isRecord(result) || result.schema !== MODEL_ADEQUACY_SCHEMA ||
        typeof result.reviewSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(result.reviewSha256)) return false;
    const { reviewSha256, ...body } = result;
    if (digest(body) !== reviewSha256) return false;
    // The digest binds the complete canonical receipt. Replaying normalization here can
    // introduce representation-only differences (for example omitted optional sourceRef
    // fields), so integrity is checked against the exact canonical body above.
    return true;
  } catch { return false; }
}
