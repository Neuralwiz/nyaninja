import test from 'node:test';
import assert from 'node:assert/strict';
import { planAutonomousResearch, verifyAutonomousResearchPlan, transitionResearchLifecycle } from '../src/reality/autonomous-research-loop.mjs';
import { createAutonomousResearchTool, createResearchLifecycleTool } from '../src/core/mission-autonomous-research-tools.mjs';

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
      requiredEvidence: ['temperature trace'], falsification: 'Candidate fails to improve the predeclared margin.',
      costUnits: 1, executionClass: 'offline' },
    { id: 'field-measurement', question: 'Does the physical assembly match the declared thermal properties?',
      discriminates: ['layered-insulation'], method: 'Collect instrumented thermal measurements.',
      requiredEvidence: ['calibrated sensor trace'], falsification: 'Measured properties fall outside the declared range.',
      costUnits: 5, executionClass: 'physical' }
  ],
  evidence: [
    { id: 'baseline-test', kind: 'test', description: 'Baseline conceptual run', status: 'derived' },
    { id: 'published-study', kind: 'paper', description: 'Published insulation estimate', status: 'published', sourceRef: 'paper:rev-2' }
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
  assert.equal(verifyAutonomousResearchPlan(plan), true);
  assert.equal(verifyAutonomousResearchPlan({ ...plan, lifecycle: { state: 'completed' } }), false);
});

test('budget overflow blocks selection and unknown evidence references are rejected', () => {
  const plan = planAutonomousResearch({ ...packet, budget: { maxExperiments: 1, maxCostUnits: 0 } });
  assert.deepEqual(plan.experimentPlan.selected, []);
  assert.equal(plan.lifecycle.state, 'blocked');
  assert.throws(() => planAutonomousResearch({ ...packet, hypotheses: packet.hypotheses.map((h,i) => i ? { ...h, evidenceRefs: ['not-real'] } : h) }), /RESEARCH_HYPOTHESIS_EVIDENCE_UNKNOWN/);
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
  const lifecycle = createResearchLifecycleTool({ emit: event => events.push(event) });
  const transition = await lifecycle.execute({ planSha256: result.receiptSha256,
    current: 'proposed', next: 'approved', approvalReceiptSha256: 'b'.repeat(64), reason: 'Owner approved bounded offline experiment plan.' });
  assert.equal(transition.transition.to, 'approved');
  assert.equal(events[1].type, 'mission.research_lifecycle_transitioned');
});
