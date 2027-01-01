import { planAutonomousResearch, verifyAutonomousResearchPlan, transitionResearchLifecycle } from '../reality/autonomous-research-loop.mjs';
import { verifyResearchVerificationReceipt } from '../reality/research-result-verifier.mjs';
import { compactResearchPlanReceipt } from '../reality/research-journal-capsule.mjs';

import { selectPlanBoundActiveResearchExperiment, evaluatePlanBoundResearchDecisionValue, verifyPlanBoundResearchDecisionValue } from '../reality/active-experiment-selection.mjs';

const object = { type: 'object', additionalProperties: true };
const array = { type: 'array', maxItems: 128, items: object };
export function createAutonomousResearchTool({ emit } = {}) {
  if (typeof emit !== 'function') throw new Error('RESEARCH_LOOP_EMITTER_REQUIRED');
  return {
    name: 'mission_autonomous_research_plan',
    description: 'Compile competing research hypotheses, adversarial counterexamples, bounded experiment proposals and explicit knowledge gaps into a replayable Mission research protocol. Optionally evaluates declared decision utilities against plan-bound experiment models. Advice is not execution permission. Does not execute experiments or assert scientific conclusions.',
    risk: 'read', version: '1.0.0', capabilities: ['mission.research'], effects: [],
    inputSchema: { type: 'object', properties: { question: { type: 'string', minLength: 1, maxLength: 1200 },
      hypotheses: { type: 'array', minItems: 2, maxItems: 6, items: object },
      challenges: { type: 'array', maxItems: 24, items: object },
      experiments: { type: 'array', minItems: 1, maxItems: 12, items: object },
      evidence: array, budget: object,
      decisionModel: { type: 'object', properties: { prior: array, experiments: array, actions: array,
        maxCostUnits: { type: 'integer', minimum: 0, maximum: 100000 } },
        required: ['prior','experiments','actions','maxCostUnits'], additionalProperties: false } },
      required: ['question','hypotheses','experiments','evidence','budget'], additionalProperties: false },
    toReceiptOutput: ({ output }) => {
      const { decisionAdvice, ...plan } = output;
      return compactResearchPlanReceipt({ ...plan, schema: plan.schema ?? 'nyaninja/research/autonomous-loop/v1' });
    },
    toModelOutput: ({ output, receipt }) => JSON.stringify({ output, receipt: receipt.id }),
    execute: async input => {
      const { decisionModel, ...planInput } = input;
      const plan = planAutonomousResearch(planInput);
      if (!verifyAutonomousResearchPlan(plan)) throw new Error('RESEARCH_PLAN_VERIFICATION_FAILED');
      const receipt = { schema: plan.schema, receiptSha256: plan.receiptSha256, question: plan.question,
        hypotheses: plan.hypotheses, adversarialReview: plan.adversarialReview,
        experimentPlan: plan.experimentPlan, knowledgeState: plan.knowledgeState,
        lifecycle: plan.lifecycle, policy: plan.policy, caveat: plan.caveat };
      let decisionAdvice;
      if (decisionModel !== undefined) {
        const { prior, experiments, actions, maxCostUnits } = decisionModel;
        const selection = selectPlanBoundActiveResearchExperiment({ plan, prior, experiments, maxCostUnits });
        const decision = evaluatePlanBoundResearchDecisionValue({ plan, receipt: selection, actions });
        if (!verifyPlanBoundResearchDecisionValue(decision, plan, selection))
          throw new Error('RESEARCH_DECISION_VERIFICATION_FAILED');
        decisionAdvice = { selection, decision, changesAuthorized: false };
      }
      if (decisionAdvice) {
        emit({ type: 'mission.research_decision_advised', status: 'observed',
          researchPlanSha256: plan.receiptSha256,
          selectionReceiptSha256: decisionAdvice.selection.receiptSha256,
          decisionReceiptSha256: decisionAdvice.decision.receiptSha256,
          recommendedExperimentId: decisionAdvice.decision.decision.selectedExperimentId,
          changesAuthorized: false });
      }
      emit({ type: 'mission.autonomous_research_proposed', status: 'observed',
        receiptSha256: plan.receiptSha256, receipt });
      return decisionAdvice ? { ...receipt, decisionAdvice } : receipt;
    }
  };
}

export function createResearchLifecycleTool({ emit, authorizeTransition } = {}) {
  if (typeof emit !== 'function') throw new Error('RESEARCH_LIFECYCLE_EMITTER_REQUIRED');
  return {
    name: 'mission_research_lifecycle_transition',
    description: 'Record a research-plan lifecycle transition only when a trusted owner-approval and execution-permit verifier is injected. The tool is unavailable by default until that adapter exists; it never executes experiments or authorizes external effects.',
    risk: 'write', version: '1.0.0', capabilities: [], effects: ['mission_journal_append'],
    approvalPolicy: 'always', availability: typeof authorizeTransition === 'function',
    inputSchema: { type: 'object', properties: {
      planSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
      current: { type: 'string', enum: ['proposed','approved','running','completed','rejected','blocked'] },
      next: { type: 'string', enum: ['proposed','approved','running','completed','rejected','blocked'] },
      reason: { type: 'string', minLength: 1, maxLength: 1000 },
      approvalReceiptSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
      executionPermitSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
      verificationReceipt: object
    }, required: ['planSha256','current','next','reason'], additionalProperties: false },
    execute: async input => {
      if (typeof authorizeTransition !== 'function') throw new Error('RESEARCH_APPROVAL_VERIFIER_UNAVAILABLE');
      const authorization = await authorizeTransition(input);
      if (authorization?.allowed !== true) throw new Error('RESEARCH_TRANSITION_NOT_AUTHORIZED');
      const receipts = { ...input };
      if (input.next === 'completed') {
        if (!verifyResearchVerificationReceipt(input.verificationReceipt) ||
            input.verificationReceipt.planSha256 !== input.planSha256) {
          throw new Error('RESEARCH_VERIFICATION_RECEIPT_PLAN_MISMATCH');
        }
        receipts.independentVerificationSha256 = input.verificationReceipt.verificationSha256;
      }
      const transition = transitionResearchLifecycle(input.current, input.next, receipts);
      const receipt = { schema: 'nyaninja/research/lifecycle-transition/v1',
        planSha256: input.planSha256, transition, reason: input.reason,
        verificationSha256: input.verificationReceipt?.verificationSha256 ?? null };
      emit({ type: 'mission.research_lifecycle_transitioned', status: 'observed',
        planSha256: input.planSha256, from: input.current, to: input.next, receipt });
      return receipt;
    }
  };
}