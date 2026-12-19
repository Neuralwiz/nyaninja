import {
  selectPlanBoundActiveResearchExperiment,
  verifyPlanBoundActiveResearchSelection
} from '../reality/active-experiment-selection.mjs';

const object = { type: 'object', additionalProperties: true };
export function createActiveResearchSelectionTool({ emit } = {}) {
  if (typeof emit !== 'function') throw new Error('ACTIVE_RESEARCH_SELECTION_EMITTER_REQUIRED');
  return {
    name: 'mission_active_experiment_select',
    description: 'Select a candidate experiment by expected information gain, cryptographically bound to a verified autonomous Mission research plan. The supplied prior must cover exactly the plan hypotheses; candidate IDs, discriminated hypotheses and costs must match the plan. The budget cannot exceed the plan budget. Probabilities remain assumptions, not measured facts. Selection does not execute experiments or establish scientific truth.',
    risk: 'read', version: '1.1.0', capabilities: ['mission.research'], effects: [],
    inputSchema: { type: 'object', properties: {
      plan: object,
      prior: { type: 'array', minItems: 2, maxItems: 8, items: object },
      experiments: { type: 'array', minItems: 1, maxItems: 12, items: object },
      maxCostUnits: { type: 'integer', minimum: 0, maximum: 100000 }
    }, required: ['plan','prior','experiments','maxCostUnits'], additionalProperties: false },
    execute: async input => {
      const receipt = selectPlanBoundActiveResearchExperiment(input);
      if (!verifyPlanBoundActiveResearchSelection(receipt, input.plan)) {
        throw new Error('ACTIVE_RESEARCH_SELECTION_REPLAY_FAILED');
      }
      emit({ type: 'mission.active_experiment_selected', status: 'observed',
        selectionSha256: receipt.selection.selectionSha256,
        researchPlanSha256: receipt.researchPlanSha256,
        receiptSha256: receipt.receiptSha256,
        selectedExperimentId: receipt.selection.selectedExperimentId,
        statusDetail: receipt.selection.status,
        informationGainBits: receipt.selection.ranked.find(item =>
          item.id === receipt.selection.selectedExperimentId)?.informationGainBits ?? null,
        receipt });
      return receipt;
    }
  };
}
