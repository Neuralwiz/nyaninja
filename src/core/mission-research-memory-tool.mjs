import { compileResearchMemory, verifyResearchMemory } from '../reality/research-memory.mjs';
import { hydrateResearchMemoryFromJournal, verifyResearchJournalHydration } from '../reality/research-journal-hydration.mjs';
import { compactResearchMemoryReceipt } from '../reality/research-journal-capsule.mjs';

const object = { type: 'object', additionalProperties: true };
export function createResearchMemoryTool({ emit, getJournal } = {}) {
  if (typeof emit !== 'function') throw new Error('RESEARCH_MEMORY_EMITTER_REQUIRED');
  return {
    name: 'mission_research_memory_update',
    description: 'Build a replayable research-memory snapshot from same-plan independent verification receipts. When cycles are omitted, recover verified receipts from the current Mission journal instead of requiring the model to reconstruct them. Retains successful criteria, falsifications and inconclusive outcomes; derives explicit knowledge gaps and deterministically ranks affordable next experiments by gap coverage. Does not claim statistical information gain or scientific truth.',
    risk: 'read', version: '1.1.0', capabilities: ['mission.research'], effects: [],
    inputSchema: { type: 'object', properties: {
      question: { type: 'string', minLength: 1, maxLength: 1200 },
      cycles: { type: 'array', maxItems: 12, items: object },
      knowledgeGaps: { type: 'array', maxItems: 32, items: object },
      candidates: { type: 'array', maxItems: 12, items: object },
      budget: object
    }, required: ['question','budget'], additionalProperties: false },
    toReceiptOutput: ({ output }) => compactResearchMemoryReceipt(output),
    toModelOutput: ({ output, receipt }) => JSON.stringify({ output, receipt: receipt.id }),
    execute: async input => {
      let memory;
      if (!Array.isArray(input.cycles) || input.cycles.length === 0) {
        const journal = typeof getJournal === 'function' ? getJournal() : null;
        if (!journal) throw new Error('RESEARCH_MEMORY_JOURNAL_REQUIRED');
        const hydration = await hydrateResearchMemoryFromJournal({
          journal, question: input.question, knowledgeGaps: input.knowledgeGaps,
          candidates: input.candidates, budget: input.budget
        });
        if (!verifyResearchJournalHydration(hydration)) throw new Error('RESEARCH_MEMORY_HYDRATION_FAILED');
        memory = hydration.memory;
      } else {
        memory = compileResearchMemory(input);
      }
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
