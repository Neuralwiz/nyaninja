import { createHash } from 'node:crypto';

export const AUTONOMOUS_RESEARCH_SCHEMA = 'nyaninja/research/autonomous-loop/v1';
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  : JSON.stringify(value);
const sha256 = value => createHash('sha256').update(canonical(value)).digest('hex');
const fail = code => { throw new Error(code); };
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const id = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{1,47}$/.test(value);
const text = (value, max = 1200) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

const STATES = new Set(['proposed','approved','running','completed','rejected','blocked']);
const TERMINAL = new Set(['completed','rejected','blocked']);
const TRANSITIONS = {
  proposed: new Set(['approved','rejected','blocked']),
  approved: new Set(['running','rejected','blocked']),
  running: new Set(['completed','blocked']),
  completed: new Set(), rejected: new Set(), blocked: new Set()
};

const normalizedEvidenceDescription = value => value.trim().toLocaleLowerCase('en-US');
const gapId = value => 'gap-' + sha256(value).slice(0, 16);

function assessRequiredEvidence(requirement, evidence) {
  const matches = evidence.filter(item =>
    normalizedEvidenceDescription(item.description) === normalizedEvidenceDescription(requirement));
  const admissible = matches.filter(item =>
    ['measured', 'published'].includes(item.status) && typeof item.sourceRef === 'string' && item.sourceRef.trim());
  if (admissible.length) return {
    requirement, status: 'satisfied', reason: null,
    evidenceRefs: admissible.map(item => item.id).sort()
  };
  const reason = matches.length === 0 ? 'required_evidence_not_found'
    : matches.some(item => ['measured', 'published'].includes(item.status))
      ? 'source_reference_missing' : 'evidence_provenance_insufficient';
  return {
    requirement, status: 'open', reason,
    evidenceRefs: matches.map(item => item.id).sort(),
    observedStatuses: [...new Set(matches.map(item => item.status))].sort()
  };
}

/**
 * Deterministic research graph. Edges encode references, proposed challenges and
 * experiment intent only; no edge asserts evidentiary support or causal truth.
 */
function compileRealityGraph({ question, hypotheses, challenges, experiments, evidence, gaps }) {
  const nodes = [
    { id: 'question:root', type: 'question', label: question, status: 'active' },
    ...hypotheses.map(item => ({ id: 'hypothesis:' + item.id, type: 'hypothesis', label: item.claim, status: 'proposed' })),
    ...evidence.map(item => ({ id: 'evidence:' + item.id, type: 'evidence', label: item.description,
      status: item.status, provenance: item.sourceRef ? 'source_referenced' : 'unreferenced' })),
    ...challenges.map(item => ({ id: 'challenge:' + item.id, type: 'challenge', label: item.counterexample, status: 'proposed' })),
    ...experiments.map(item => ({ id: 'experiment:' + item.id, type: 'experiment', label: item.question, status: item.admission })),
    ...gaps.map(item => ({ id: 'gap:' + item.id, type: 'knowledge_gap', label: item.question, status: item.status,
      reason: item.reason, priority: item.priority }))
  ].sort((a,b) => a.id.localeCompare(b.id));
  const edges = [
    ...hypotheses.flatMap(item => item.evidenceRefs.map(ref => ({
      from: 'hypothesis:' + item.id, to: 'evidence:' + ref, relation: 'references'
    }))),
    ...challenges.flatMap(item => [
      { from: 'challenge:' + item.id, to: 'hypothesis:' + item.targetHypothesisId, relation: 'challenges' },
      ...(item.evidenceRef ? [{ from: 'challenge:' + item.id, to: 'evidence:' + item.evidenceRef, relation: 'references' }] : [])
    ]),
    ...experiments.flatMap(item => item.discriminates.map(ref => ({
      from: 'experiment:' + item.id, to: 'hypothesis:' + ref, relation: 'discriminates'
    }))),
    ...gaps.flatMap(item => [
      item.type === 'hypothesis_coverage'
        ? { from: 'hypothesis:' + item.targetId, to: 'gap:' + item.id, relation: 'coverage_gap' }
        : { from: 'experiment:' + item.targetId, to: 'gap:' + item.id, relation: 'has_gap' },
      ...item.evidenceRefs.map(ref => ({ from: 'gap:' + item.id, to: 'evidence:' + ref, relation: 'observed_candidate' }))
    ])
  ].sort((a,b) => a.from.localeCompare(b.from) || a.relation.localeCompare(b.relation) || a.to.localeCompare(b.to));
  const body = {
    schema: 'nyaninja/research/reality-graph/v1',
    semantics: {
      references: 'A hypothesis cites evidence; citation alone does not establish support.',
      challenges: 'A proposed counterexample targets a hypothesis; it is not an observed refutation.',
      discriminates: 'An experiment is intended to distinguish hypotheses; it has not been run.',
      has_gap: 'An unresolved evidence gap limits the experiment.',
      coverage_gap: 'No selected experiment currently covers the hypothesis.',
      observed_candidate: 'Evidence is associated with a gap but does not necessarily resolve it.'
    },
    nodes, edges,
    counts: { nodes: nodes.length, edges: edges.length, hypotheses: hypotheses.length,
      evidence: evidence.length, experiments: experiments.length,
      openGaps: gaps.filter(item => item.status === 'open').length }
  };
  return { ...body, graphSha256: sha256(body) };
}

function verifyRealityGraph(graph) {
  if (!record(graph) || graph.schema !== 'nyaninja/research/reality-graph/v1' ||
      !Array.isArray(graph.nodes) || !Array.isArray(graph.edges) ||
      !record(graph.counts) || !record(graph.semantics) ||
      typeof graph.graphSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(graph.graphSha256)) return false;
  const { graphSha256, ...body } = graph;
  if (sha256(body) !== graphSha256 || graph.counts.nodes !== graph.nodes.length ||
      graph.counts.edges !== graph.edges.length) return false;
  const sortedNodes = [...graph.nodes].sort((a,b) => a.id.localeCompare(b.id));
  const sortedEdges = [...graph.edges].sort((a,b) =>
    a.from.localeCompare(b.from) || a.relation.localeCompare(b.relation) || a.to.localeCompare(b.to));
  return canonical(sortedNodes) === canonical(graph.nodes) && canonical(sortedEdges) === canonical(graph.edges) &&
    graph.edges.every(edge => edge.relation !== 'supports');
}

/**
 * Builds a deterministic research protocol from declared agent proposals.
 * This is a protocol compiler, not an LLM runtime: it does not invent evidence,
 * run experiments, infer probabilities or authorize external/physical actions.
 */
export function planAutonomousResearch(input = {}) {
  const { question, hypotheses, challenges = [], experiments, evidence = [], budget } = input;
  if (!text(question, 1200) || !Array.isArray(hypotheses) || hypotheses.length < 2 || hypotheses.length > 6 ||
      !Array.isArray(challenges) || challenges.length > 24 || !Array.isArray(experiments) ||
      experiments.length < 1 || experiments.length > 12 || !Array.isArray(evidence) || evidence.length > 128 ||
      !record(budget) || !Number.isSafeInteger(budget.maxExperiments) || budget.maxExperiments < 1 ||
      budget.maxExperiments > 12 || !Number.isSafeInteger(budget.maxCostUnits) || budget.maxCostUnits < 0 ||
      budget.maxCostUnits > 100000) fail('RESEARCH_INPUT_INVALID');

  const evidenceIds = new Set();
  const normalizedEvidence = evidence.map(item => {
    if (!record(item) || !id(item.id) || !text(item.kind, 64) || !text(item.description, 1000) ||
        !['measured','published','derived','assumption','generated','missing'].includes(item.status) ||
        (item.sourceRef !== undefined && item.sourceRef !== null && !text(item.sourceRef, 512))) fail('RESEARCH_EVIDENCE_INVALID');
    if (evidenceIds.has(item.id)) fail('RESEARCH_EVIDENCE_DUPLICATE');
    evidenceIds.add(item.id);
    return { id: item.id, kind: item.kind, description: item.description, status: item.status, sourceRef: item.sourceRef ?? null };
  });

  const hypothesisIds = new Set();
  const normalizedHypotheses = hypotheses.map(item => {
    if (!record(item) || !id(item.id) || !text(item.claim) || !text(item.rationale) ||
        !Array.isArray(item.predictions) || item.predictions.length < 1 || item.predictions.length > 8 ||
        !Array.isArray(item.falsifiers) || item.falsifiers.length < 1 || item.falsifiers.length > 8 ||
        !Array.isArray(item.evidenceRefs) || item.evidenceRefs.length > 16) fail('RESEARCH_HYPOTHESIS_INVALID');
    if (hypothesisIds.has(item.id)) fail('RESEARCH_HYPOTHESIS_DUPLICATE');
    hypothesisIds.add(item.id);
    if (item.evidenceRefs.some(ref => !evidenceIds.has(ref))) fail('RESEARCH_HYPOTHESIS_EVIDENCE_UNKNOWN');
    if (item.predictions.some(v => !text(v, 500)) || item.falsifiers.some(v => !text(v, 500))) fail('RESEARCH_HYPOTHESIS_INVALID');
    return { id: item.id, claim: item.claim, rationale: item.rationale,
      predictions: [...item.predictions], falsifiers: [...item.falsifiers], evidenceRefs: [...new Set(item.evidenceRefs)] };
  });

  const normalizedChallenges = challenges.map(item => {
    if (!record(item) || !id(item.id) || !hypothesisIds.has(item.targetHypothesisId) ||
        !text(item.counterexample) || !text(item.test, 700) ||
        (item.evidenceRef !== undefined && item.evidenceRef !== null && !evidenceIds.has(item.evidenceRef))) fail('RESEARCH_CHALLENGE_INVALID');
    return { id: item.id, targetHypothesisId: item.targetHypothesisId,
      counterexample: item.counterexample, test: item.test, evidenceRef: item.evidenceRef ?? null };
  });
  if (new Set(normalizedChallenges.map(v => v.id)).size !== normalizedChallenges.length) fail('RESEARCH_CHALLENGE_DUPLICATE');

  const normalizedExperiments = experiments.map(item => {
    if (!record(item) || !id(item.id) || !text(item.question) || !Array.isArray(item.discriminates) ||
        item.discriminates.length < 1 || item.discriminates.length > 6 ||
        item.discriminates.some(v => !hypothesisIds.has(v)) || !text(item.method, 1200) ||
        !Array.isArray(item.requiredEvidence) || item.requiredEvidence.length > 12 ||
        item.requiredEvidence.some(v => !text(v, 300)) || !Array.isArray(item.acceptanceCriteria) ||
        item.acceptanceCriteria.length < 1 || item.acceptanceCriteria.length > 12 ||
        item.acceptanceCriteria.some(v => !record(v) || !id(v.metric) || !['gte','lte','eq'].includes(v.operator) ||
          typeof v.threshold !== 'number' || !Number.isFinite(v.threshold) || !text(v.unit, 32)) || !text(item.falsification, 700) ||
        !Number.isSafeInteger(item.costUnits) || item.costUnits < 0 || item.costUnits > 100000 ||
        !['offline','external_data','physical'].includes(item.executionClass)) fail('RESEARCH_EXPERIMENT_INVALID');
    return { id: item.id, question: item.question, discriminates: [...new Set(item.discriminates)],
      method: item.method, requiredEvidence: [...item.requiredEvidence],
      acceptanceCriteria: item.acceptanceCriteria.map(v => ({ metric: v.metric, operator: v.operator, threshold: v.threshold, unit: v.unit })),
      falsification: item.falsification,
      costUnits: item.costUnits, executionClass: item.executionClass };
  });
  if (new Set(normalizedExperiments.map(v => v.id)).size !== normalizedExperiments.length) fail('RESEARCH_EXPERIMENT_DUPLICATE');

  const ranked = normalizedExperiments.map(item => {
    const challengeCoverage = normalizedChallenges.filter(c => item.discriminates.includes(c.targetHypothesisId)).length;
    const evidenceGapDetails = item.requiredEvidence.map(requirement => assessRequiredEvidence(requirement, normalizedEvidence));
    const evidenceGaps = evidenceGapDetails.filter(gap => gap.status === 'open').map(gap => gap.requirement);
    const externalApproval = item.executionClass !== 'offline';
    const withinBudget = item.costUnits <= budget.maxCostUnits;
    return { ...item, challengeCoverage, evidenceGaps, evidenceGapDetails, withinBudget, requiresHumanApproval: externalApproval,
      admission: !withinBudget ? 'blocked_budget' : externalApproval ? 'approval_required' : 'proposed' };
  }).sort((a,b) => Number(b.withinBudget)-Number(a.withinBudget) ||
    b.challengeCoverage-a.challengeCoverage || a.costUnits-b.costUnits || a.id.localeCompare(b.id));

  const selected = ranked.filter(item => item.withinBudget).slice(0, budget.maxExperiments);
  const uncovered = normalizedHypotheses.filter(h => !selected.some(e => e.discriminates.includes(h.id)));
  const evidenceGaps = [...new Set(selected.flatMap(e => e.evidenceGaps))];
  const knowledgeGaps = [
    ...selected.flatMap(experiment => experiment.evidenceGapDetails
      .filter(gap => gap.status === 'open')
      .map(gap => ({
        id: gapId(experiment.id + ':' + gap.requirement), type: 'required_evidence',
        targetId: experiment.id, priority: 1, status: 'open', reason: gap.reason,
        question: 'What source-linked evidence satisfies: ' + gap.requirement,
        requiredEvidence: [gap.requirement], evidenceRefs: gap.evidenceRefs,
        observedStatuses: gap.observedStatuses ?? []
      }))),
    ...uncovered.map(hypothesis => ({
      id: gapId('hypothesis-coverage:' + hypothesis.id), type: 'hypothesis_coverage',
      targetId: hypothesis.id, priority: 2, status: 'open',
      reason: 'no_selected_experiment_covers_hypothesis',
      question: 'Which bounded experiment can discriminate hypothesis ' + hypothesis.id + '?',
      requiredEvidence: [], evidenceRefs: []
    }))
  ].sort((a,b) => a.priority-b.priority || a.id.localeCompare(b.id));
  const weakEvidence = normalizedEvidence.filter(e => ['assumption','generated','derived','missing'].includes(e.status)).map(e => e.id);
  const state = selected.length ? 'proposed' : 'blocked';
  const realityGraph = compileRealityGraph({ question, hypotheses: normalizedHypotheses, challenges: normalizedChallenges,
    experiments: ranked, evidence: normalizedEvidence, gaps: knowledgeGaps });
  const body = {
    schema: AUTONOMOUS_RESEARCH_SCHEMA, question,
    hypotheses: normalizedHypotheses,
    adversarialReview: { challenges: normalizedChallenges,
      unchallengedHypotheses: normalizedHypotheses.filter(h => !normalizedChallenges.some(c => c.targetHypothesisId === h.id)).map(h => h.id) },
    experimentPlan: { ranked, selected: selected.map(e => e.id), budget: { ...budget }, uncoveredHypotheses: uncovered.map(h => h.id), evidenceGaps },
    knowledgeState: { evidence: normalizedEvidence, weakEvidenceRefs: weakEvidence, gaps: knowledgeGaps, realityGraph,
      unknowns: [...new Set([...uncovered.map(h => 'no_selected_experiment_for:' + h.id), ...evidenceGaps.map(v => 'missing_evidence:' + v)])],
      conclusion: 'undetermined_until_experiments_are_executed_and_independently_verified' },
    lifecycle: { state, allowedNext: state === 'proposed' ? ['approved','rejected','blocked'] : [] },
    policy: { externalDataCollection: 'human_approval_required', physicalActions: 'human_approval_required',
      paidCalls: 'budget_and_human_approval_required', modelScopeChanges: 'human_approval_required',
      noEvidencePromotion: true },
    caveat: 'Agent proposals are unverified inputs. Ranking is deterministic protocol prioritization, not quantified information gain. No experiment was executed and no scientific conclusion is established.'
  };
  return { ...body, receiptSha256: sha256(body) };
}

function normalizedizedUnique(values) { return [...new Set(values.map(v => v.id))]; }

export function transitionResearchLifecycle(current, next, receipts = {}) {
  if (!STATES.has(current) || !STATES.has(next) || !TRANSITIONS[current].has(next)) fail('RESEARCH_STATE_TRANSITION_INVALID');
  const validReceipt = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  if (next === 'approved' && !validReceipt(receipts.approvalReceiptSha256)) fail('RESEARCH_APPROVAL_RECEIPT_REQUIRED');
  if (next === 'running' && !validReceipt(receipts.executionPermitSha256)) fail('RESEARCH_EXECUTION_PERMIT_REQUIRED');
  if (next === 'completed' && !validReceipt(receipts.independentVerificationSha256)) fail('RESEARCH_INDEPENDENT_VERIFICATION_REQUIRED');
  return { from: current, to: next, terminal: TERMINAL.has(next), allowedNext: [...TRANSITIONS[next]],
    approvalReceiptSha256: receipts.approvalReceiptSha256 ?? null,
    executionPermitSha256: receipts.executionPermitSha256 ?? null,
    independentVerificationSha256: receipts.independentVerificationSha256 ?? null };
}

export function verifyAutonomousResearchPlan(plan) {
  try {
    if (!record(plan) || plan.schema !== AUTONOMOUS_RESEARCH_SCHEMA ||
        typeof plan.receiptSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(plan.receiptSha256)) return false;
    const { receiptSha256, ...body } = plan;
    return verifyRealityGraph(plan.knowledgeState?.realityGraph) && sha256(body) === receiptSha256;
  } catch { return false; }
}
