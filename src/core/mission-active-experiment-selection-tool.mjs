import { selectActiveResearchExperiment, verifyActiveResearchSelection } from '../reality/active-experiment-selection.mjs';

const object = { type: 'object', additionalProperties: true };
export function createActiveResearchSelectionTool({ emit } = {}) {
  if (typeof emit !== 'function') throw new Error('ACTIVE_RESEARCH_SELECTION_EMITTER_REQUIRED');
  return {
    name: 'mission_active_experiment_select',
    description: 'Select the next bounded research experiment by expected information gain from an explicitly declared prior and outcome-likelihood model, adjusted for cost and constrained by budget. Independently replay-verifies its digest. The score is conditional on supplied assumptions; it does not validate the model, execute experiments or establish scientific truth.',
    risk: 'read', version: '1.0.0', capabilities: [], effects: [],
    inputSchema: { type: 'object', properties: {
      prior: { type: 'array', minItems: 2, maxItems: 8, items: object },
      experiments: { type: 'array', minItems: 1, maxItems: 12, items: object },
      maxCostUnits: { type: 'integer', minimum: 0, maximum: 100000 }
    }, required: ['prior','experiments','maxCostUnits'], additionalProperties: false },
    execute: async input => {
      const selection = selectActiveResearchExperiment(input);
      if (!verifyActiveResearchSelection(selection)) throw new Error('ACTIVE_RESEARCH_SELECTION_REPLAY_FAILED');
      const receipt = { ...selection };
      emit({ type: 'mission.active_experiment_selected', status: 'observed',
        selectionSha256: selection.selectionSha256,
        selectedExperimentId: selection.selectedExperimentId,
        statusDetail: selection.status,
        informationGainBits: selection.ranked.find(item => item.id === selection.selectedExperimentId)?.informationGainBits ?? null,
        receipt });
      return receipt;
    }
  };
}
