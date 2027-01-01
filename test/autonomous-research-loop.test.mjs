import test from 'node:test';
import assert from 'node:assert/strict';
import { planAutonomousResearch, verifyAutonomousResearchPlan, transitionResearchLifecycle } from '../src/reality/autonomous-research-loop.mjs';
import { createAutonomousResearchTool, createResearchLifecycleTool } from '../src/core/mission-autonomous-research-tools.mjs';
import { createHash } from 'node:crypto';
import { independentlyVerifyResearchResult, verifyResearchVerificationReceipt, verifyDecisionBoundResearchResult } from '../src/reality/research-result-verifier.mjs';
import { createResearchResultVerifierTool } from '../src/core/mission-research-verifier-tool.mjs';

const packet = {
  question: 'Which habitat insulation strategy best preserves thermal margin under a declared dust-event scenario?',
  hypotheses: [
    { id: 'baseline-insulation', claim: 'The baseline insulation retains sufficient thermal margin.',
      rationale: 'Reference configuration is the current comparison point.',
      predictions: ['Temperature remains inside declared envelope.'], falsifiers: ['A measured boundary breach occurs.'], evidenceRefs: ['baseline-test'] },
    { id: 'layered-insulation', claim: 'A layered insulation design improves thermal margin.',
      rationale: 'Additional declared insulation layers may reduce heat loss.',
      predictions: ['Thermal margin improves against baseline.'], falsifiers: ['Matched test shows no improvement.'], evidenceRefs: ['published-study'] }
  ],
  challenges: [
    { id: 'challenge-baseline', targetHypothesisId: 'baseline-insulation',
      counterexample: 'A longer dust event may reduce available generation below the assumed level.',
      test: 'Repeat with a predeclared extended dust duration.' },
    { id: 'challenge-layered', targetHypothesisId: 'layered-insulation',
      counterexample: 'Added mass may increase deployment or structural constraints.',
      test: 'Include mass and deployment constraints in a matched test.' }
  ],
  experiments: [
    { id: 'matched-offline-sim', question: 'Does the candidate improve declared thermal margin?',
      discriminates: ['baseline-insulation','layered-insulation'], method: 'Run matched deterministic scenarios with identical boundary conditions.',
      requiredEvidence: ['temperature trace'], acceptanceCriteria: [{ metric: 'thermal_margin', operator: 'gte', threshold: 5, unit: 'C' }], falsification: 'Candidate fails to improve the predeclared margin.',
      costUnits: 1, executionClass: 'offline' },
    { id: 'field-measurement', question: 'Does the physical assembly match the declared thermal properties?',
      discriminates: ['layered-insulation'], method: 'Collect instrumented thermal measurements.',
      requiredEvidence: ['calibrated sensor trace'], acceptanceCriteria: [{ metric: 'heat_loss', operator: 'lte', threshold: 2, unit: 'W' }], falsification: 'Measured properties fall outside the declared range.',
      costUnits: 5, executionClass: 'physical' }
  ],
  evidence: [
    { id: 'baseline-test', kind: 'test', description: 'Baseline conceptual run', status: 'derived' },
    { id: 'published-study', kind: 'paper', description: 'Published insulation estimate', status: 'published', sourceRef: 'paper:rev-2' },
    { id: 'thermal-measurement', kind: 'measurement', description: 'Independent thermal test data', status: 'measured', sourceRef: 'dataset:thermal-17' }
  ],
  budget: { maxExperiments: 2, maxCostUnits: 5 }
};

test('competing hypotheses, adversarial challenges and experiment design produce an auditable plan', () => {
  const plan = planAutonomousResearch(packet);
  assert.equal(plan.hypotheses.length, 2);
  assert.equal(plan.adversarialReview.challenges.length, 2);
  assert.deepEqual(plan.experimentPlan.selected, ['matched-offline-sim','field-measurement']);
  assert.equal(plan.experimentPlan.ranked[0].admission, 'proposed');
  assert.equal(plan.experimentPlan.ranked[1].admission, 'approval_required');
  assert.equal(plan.knowledgeState.conclusion, 'undetermined_until_experiments_are_executed_and_independently_verified');
  assert.equal(plan.knowledgeState.gaps.some(gap => gap.type === 'required_evidence'), true);
  const graph = plan.knowledgeState.realityGraph;
  assert.equal(graph.schema, 'nyaninja/research/reality-graph/v1');
  assert.equal(graph.counts.hypotheses, 2);
  assert.equal(graph.counts.experiments, 2);
  assert.equal(graph.counts.openGaps, plan.knowledgeState.gaps.length);
  assert.match(graph.graphSha256, /^[a-f0-9]{64}$/);
  assert.ok(graph.edges.some(edge => edge.relation === 'references'));
  assert.ok(graph.edges.some(edge => edge.relation === 'challenges'));
  assert.ok(graph.edges.some(edge => edge.relation === 'discriminates'));
  assert.ok(graph.edges.some(edge => edge.relation === 'has_gap'));
  assert.equal(graph.edges.some(edge => edge.relation === 'supports'), false);
  assert.equal(verifyAutonomousResearchPlan(plan), true);
  assert.equal(verifyAutonomousResearchPlan({ ...plan, knowledgeState: {
    ...plan.knowledgeState, realityGraph: { ...graph, nodes: [] }
  } }), false);
  assert.equal(verifyAutonomousResearchPlan({ ...plan, lifecycle: { state: 'completed' } }), false);
});

test('budget overflow blocks selection and unknown evidence references are rejected', () => {
  const plan = planAutonomousResearch({ ...packet, budget: { maxExperiments: 1, maxCostUnits: 0 } });
  assert.deepEqual(plan.experimentPlan.selected, []);
  assert.equal(plan.lifecycle.state, 'blocked');
  assert.throws(() => planAutonomousResearch({ ...packet, hypotheses: packet.hypotheses.map((h,i) => i ? { ...h, evidenceRefs: ['not-real'] } : h) }), /RESEARCH_HYPOTHESIS_EVIDENCE_UNKNOWN/);
});

test('required evidence cannot be satisfied by assumptions, generated claims or unlineaged derivations', () => {
  const input = structuredClone(packet);
  input.evidence.push(
    { id: 'temperature-assumption', kind: 'note', description: 'temperature trace', status: 'assumption', sourceRef: 'note:1' },
    { id: 'temperature-generated', kind: 'model-output', description: 'Temperature Trace', status: 'generated', sourceRef: 'model:1' },
    { id: 'temperature-derived', kind: 'calculation', description: 'temperature trace ', status: 'derived', sourceRef: 'calc:1' }
  );
  const plan = planAutonomousResearch(input);
  const experiment = plan.experimentPlan.ranked.find(item => item.id === 'matched-offline-sim');
  assert.deepEqual(experiment.evidenceGaps, ['temperature trace']);
  assert.equal(experiment.evidenceGapDetails[0].reason, 'evidence_provenance_insufficient');
  assert.deepEqual(experiment.evidenceGapDetails[0].evidenceRefs,
    ['temperature-assumption', 'temperature-derived', 'temperature-generated']);
  assert.equal(plan.knowledgeState.gaps.some(gap =>
    gap.type === 'required_evidence' && gap.targetId === 'matched-offline-sim'), true);
  assert.deepEqual(plan.knowledgeState.weakEvidenceRefs.sort(),
    ['baseline-test', 'temperature-assumption', 'temperature-derived', 'temperature-generated']);
});

test('only source-linked measurements or publications satisfy exact evidence requirements', () => {
  const input = structuredClone(packet);
  input.evidence.push(
    { id: 'trace-unlinked', kind: 'measurement', description: 'temperature trace', status: 'measured' },
    { id: 'trace-published', kind: 'paper', description: 'Temperature Trace', status: 'published', sourceRef: 'paper:thermal-3' }
  );
  const plan = planAutonomousResearch(input);
  const experiment = plan.experimentPlan.ranked.find(item => item.id === 'matched-offline-sim');
  assert.deepEqual(experiment.evidenceGaps, []);
  assert.deepEqual(experiment.evidenceGapDetails[0], {
    requirement: 'temperature trace', status: 'satisfied', reason: null,
    evidenceRefs: ['trace-published']
  });
  assert.equal(plan.knowledgeState.gaps.some(gap =>
    gap.type === 'required_evidence' && gap.targetId === 'matched-offline-sim'), false);
  assert.equal(verifyAutonomousResearchPlan(plan), true);
});

test('knowledge gaps identify uncovered hypotheses with stable deterministic IDs', () => {
  const input = structuredClone(packet);
  input.budget = { maxExperiments: 1, maxCostUnits: 0 };
  const first = planAutonomousResearch(input);
  const second = planAutonomousResearch(input);
  const coverage = first.knowledgeState.gaps.find(gap => gap.type === 'hypothesis_coverage');
  assert.ok(coverage);
  assert.equal(coverage.reason, 'no_selected_experiment_covers_hypothesis');
  assert.equal(coverage.id, second.knowledgeState.gaps.find(gap => gap.type === 'hypothesis_coverage').id);
  assert.equal(first.knowledgeState.gaps.every(gap => gap.status === 'open'), true);
});

test('lifecycle transitions are explicit and cannot skip approval or reopen terminal states', () => {
  const receipt = 'a'.repeat(64);
  assert.deepEqual(transitionResearchLifecycle('proposed','approved',{ approvalReceiptSha256: receipt }).allowedNext, ['running','rejected','blocked']);
  assert.throws(() => transitionResearchLifecycle('proposed','approved'), /RESEARCH_APPROVAL_RECEIPT_REQUIRED/);
  assert.throws(() => transitionResearchLifecycle('approved','running'), /RESEARCH_EXECUTION_PERMIT_REQUIRED/);
  assert.throws(() => transitionResearchLifecycle('running','completed'), /RESEARCH_INDEPENDENT_VERIFICATION_REQUIRED/);
  assert.throws(() => transitionResearchLifecycle('proposed','running'), /RESEARCH_STATE_TRANSITION_INVALID/);
  assert.throws(() => transitionResearchLifecycle('completed','approved'), /RESEARCH_STATE_TRANSITION_INVALID/);
});

test('Mission tools journal proposal receipts and lifecycle transitions', async () => {
  const events = [];
  const planTool = createAutonomousResearchTool({ emit: event => events.push(event) });
  const result = await planTool.execute(packet);
  assert.equal(events[0].type, 'mission.autonomous_research_proposed');
  assert.equal(events[0].receiptSha256, result.receiptSha256);
  const lifecycle = createResearchLifecycleTool({ emit: event => events.push(event),
    authorizeTransition: async input => ({ allowed: /^[a-f0-9]{64}$/.test(input.approvalReceiptSha256 ?? input.executionPermitSha256 ?? input.verificationReceipt?.verificationSha256 ?? '') }) });
  const transition = await lifecycle.execute({ planSha256: result.receiptSha256,
    current: 'proposed', next: 'approved', approvalReceiptSha256: 'b'.repeat(64), reason: 'Owner approved bounded offline experiment plan.' });
  assert.equal(transition.transition.to, 'approved');
  assert.equal(events[1].type, 'mission.research_lifecycle_transitioned');
  const running = await lifecycle.execute({ planSha256: result.receiptSha256, current: 'approved', next: 'running',
    executionPermitSha256: 'c'.repeat(64), reason: 'Offline experiment permit issued.' });
  assert.equal(running.transition.to, 'running');
  const verifier = createResearchResultVerifierTool({ emit: event => events.push(event) });
  const verification = await verifier.execute({ plan: result, experimentId: 'matched-offline-sim',
    evaluatorId: 'independent-evaluator-v1',
    observations: [{ metric: 'thermal_margin', value: 6, unit: 'C', evidenceRef: 'thermal-measurement' }] });
  const completed = await lifecycle.execute({ planSha256: result.receiptSha256, current: 'running', next: 'completed',
    verificationReceipt: verification, reason: 'Independent criteria check recorded.' });
  assert.equal(completed.transition.to, 'completed');
  assert.equal(completed.verificationSha256, verification.verificationSha256);
  assert.equal(events.at(-1).type, 'mission.research_lifecycle_transitioned');
});

test('independent verifier recomputes criteria and refuses untraceable evidence', () => {
  const plan = planAutonomousResearch(packet);
  const result = independentlyVerifyResearchResult({ plan, experimentId: 'matched-offline-sim',
    evaluatorId: 'independent-evaluator-v1',
    observations: [{ metric: 'thermal_margin', value: 6, unit: 'C', evidenceRef: 'thermal-measurement' }] });
  assert.equal(result.verdict, 'criteria_satisfied');
  assert.equal(result.checks[0].status, 'pass');
  assert.equal(independentlyVerifyResearchResult({ plan, experimentId: 'matched-offline-sim',
    evaluatorId: 'independent-evaluator-v1',
    observations: [{ metric: 'thermal_margin', value: 3, unit: 'C', evidenceRef: 'thermal-measurement' }] }).verdict, 'falsified');
  assert.throws(() => independentlyVerifyResearchResult({ plan, experimentId: 'matched-offline-sim',
    evaluatorId: 'independent-evaluator-v1',
    observations: [{ metric: 'thermal_margin', value: 6, unit: 'C', evidenceRef: 'baseline-test' }] }),
    /RESEARCH_OBSERVATION_EVIDENCE_INSUFFICIENT/);
});

test('Mission independent verifier journals the recomputed result receipt', async () => {
  const events = [];
  const plan = planAutonomousResearch(packet);
  const tool = createResearchResultVerifierTool({ emit: event => events.push(event) });
  const result = await tool.execute({ plan, experimentId: 'matched-offline-sim',
    evaluatorId: 'independent-evaluator-v1',
    observations: [{ metric: 'thermal_margin', value: 6, unit: 'C', evidenceRef: 'thermal-measurement' }] });
  assert.equal(events[0].type, 'mission.research_independently_verified');
  assert.equal(events[0].verificationSha256, result.verificationSha256);
});

test('research lifecycle transitions stay unavailable without a trusted approval and permit verifier', async () => {
  const tool = createResearchLifecycleTool({ emit: () => {} });
  assert.equal(tool.availability, false);
  await assert.rejects(() => tool.execute({ planSha256: 'a'.repeat(64), current: 'proposed',
    next: 'approved', approvalReceiptSha256: 'b'.repeat(64), reason: 'Untrusted test request.' }),
  /RESEARCH_APPROVAL_VERIFIER_UNAVAILABLE/);
});

test('plan-bound decision value retains plan identity and never grants execution authority', async () => {
  const { selectPlanBoundActiveResearchExperiment, evaluatePlanBoundResearchDecisionValue,
    verifyPlanBoundResearchDecisionValue } = await import('../src/reality/active-experiment-selection.mjs');
  const plan = planAutonomousResearch(packet);
  const ids = plan.hypotheses.map(row => row.id);
  const prior = ids.map(hypothesisId => ({ hypothesisId, probability: 0.5 }));
  const candidate = plan.experimentPlan.ranked.find(row => row.id === 'matched-offline-sim');
  const experiments = [{ id: candidate.id, costUnits: candidate.costUnits,
    discriminates: candidate.discriminates,
    outcomes: ids.map((_, i) => ({ id: 'outcome_' + i,
      likelihoods: ids.map((hypothesisId, j) => ({ hypothesisId, probability: i === j ? 1 : 0 })) })) }];
  const receipt = selectPlanBoundActiveResearchExperiment({ plan, prior, experiments, maxCostUnits: 5 });
  const actions = ids.map((_, i) => ({ id: 'action_' + i,
    utilities: Object.fromEntries(ids.map((id,j) => [id, i === j ? 1 : 0])) }));
  const result = evaluatePlanBoundResearchDecisionValue({ plan, receipt, actions });
  assert.equal(result.decision.selectedExperimentId, candidate.id);
  assert.equal(result.changesAuthorized, false);
  assert.equal(verifyPlanBoundResearchDecisionValue(JSON.parse(JSON.stringify(result)), plan, receipt), true);
  assert.equal(verifyPlanBoundResearchDecisionValue({ ...result, changesAuthorized: true }, plan, receipt), false);
  const changedPlan = planAutonomousResearch({ ...packet, budget: { maxExperiments: 1, maxCostUnits: 1 } });
  assert.equal(verifyPlanBoundResearchDecisionValue(result, changedPlan, receipt), false);
});

test('decision-bound verification rejects another experiment and rehashed false numeric checks', async () => {
  const { selectPlanBoundActiveResearchExperiment, evaluatePlanBoundResearchDecisionValue } =
    await import('../src/reality/active-experiment-selection.mjs');
  const plan = planAutonomousResearch(packet);
  const ids = plan.hypotheses.map(row => row.id);
  const candidate = plan.experimentPlan.ranked.find(row => row.id === 'matched-offline-sim');
  const selection = selectPlanBoundActiveResearchExperiment({ plan,
    prior: ids.map(hypothesisId => ({ hypothesisId, probability: 0.5 })),
    experiments: [{ id: candidate.id, costUnits: candidate.costUnits, discriminates: candidate.discriminates,
      outcomes: ids.map((_, i) => ({ id: 'outcome_' + i,
        likelihoods: ids.map((hypothesisId, j) => ({ hypothesisId, probability: i === j ? 1 : 0 })) })) }],
    maxCostUnits: 5 });
  const decision = evaluatePlanBoundResearchDecisionValue({ plan, receipt: selection,
    actions: ids.map((_, i) => ({ id: 'action_' + i,
      utilities: Object.fromEntries(ids.map((id,j) => [id, i === j ? 1 : 0])) })) });
  const verificationReceipt = independentlyVerifyResearchResult({ plan, experimentId: candidate.id,
    evaluatorId: 'independent-evaluator-v1',
    observations: [{ metric: 'thermal_margin', value: 6, unit: 'C', evidenceRef: 'thermal-measurement' }] });
  const input = { plan, selection, decision, verificationReceipt, expectedDecisionSha256: decision.receiptSha256 };
  assert.equal(verifyDecisionBoundResearchResult(input), true);
  assert.equal(verifyDecisionBoundResearchResult({ ...input, expectedDecisionSha256: 'a'.repeat(64) }), false);
  assert.equal(verifyDecisionBoundResearchResult({ ...input, expectedDecisionSha256: undefined }), false);
  const other = independentlyVerifyResearchResult({ plan, experimentId: 'field-measurement',
    evaluatorId: 'independent-evaluator-v1',
    observations: [{ metric: 'heat_loss', value: 1, unit: 'W', evidenceRef: 'thermal-measurement' }] });
  assert.equal(verifyResearchVerificationReceipt(other), true);
  assert.equal(verifyDecisionBoundResearchResult({ ...input, verificationReceipt: other }), false);
  const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
    : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
    : JSON.stringify(value);
  const rehash = receipt => {
    const { verificationSha256, ...body } = receipt;
    return { ...body, verificationSha256: createHash('sha256').update(canonical(body)).digest('hex') };
  };
  const falsePass = rehash({ ...verificationReceipt, checks: [{ ...verificationReceipt.checks[0], observed: 1 }] });
  assert.equal(verifyResearchVerificationReceipt(falsePass), false);
  const changedThreshold = rehash({ ...verificationReceipt, checks: [{ ...verificationReceipt.checks[0], threshold: 1 }] });
  assert.equal(verifyResearchVerificationReceipt(changedThreshold), true);
  assert.equal(verifyDecisionBoundResearchResult({ ...input, verificationReceipt: changedThreshold }), false);
});
