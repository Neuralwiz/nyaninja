import { compileResearchMemory, verifyResearchMemory } from '../reality/research-memory.mjs';

const object = { type: 'object', additionalProperties: true };
export function createResearchMemoryTool({ emit } = {}) {
  if (typeof emit !== 'function') throw new Error('RESEARCH_MEMORY_EMITTER_REQUIRED');
  return {
    name: 'mission_research_memory_update',
    description: 'Build a replayable research-memory snapshot from same-plan independent verification receipts. Retains successful criteria, falsifications and inconclusive outcomes; derives explicit knowledge gaps and deterministically ranks affordable next experiments by gap coverage. Does not claim statistical information gain or scientific truth.',
    risk: 'read', version: '1.0.0', capabilities: ['mission.research'], effects: [],
    inputSchema: { type: 'object', properties: {
      question: { type: 'string', minLength: 1, maxLength: 1200 },
      cycles: { type: 'array', maxItems: 12, items: object },
      knowledgeGaps: { type: 'array', maxItems: 32, items: object },
      candidates: { type: 'array', maxItems: 12, items: object },
      budget: object
    }, required: ['question','cycles','budget'], additionalProperties: false },
    execute: async input => {
      const memory = compileResearchMemory(input);
      if (!verifyResearchMemory(memory)) throw new Error('RESEARCH_MEMORY_REPLAY_VERIFICATION_FAILED');
      const receipt = { ...memory };
      emit({ type: 'mission.research_memory_updated', status: 'observed',
        memorySha256: memory.memorySha256, cycleCount: memory.history.cycles.length,
        outcomeCounts: memory.history.counts, unresolvedGapCount: memory.knowledgeGaps.length,
        selectedNextExperiments: memory.nextIteration.selected, receipt });
      return receipt;
    }
  };
}
