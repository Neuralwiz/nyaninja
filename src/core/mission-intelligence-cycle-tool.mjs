import { runMissionIntelligenceCycle } from './mission-intelligence-cycle.mjs';

const object = { type: 'object', additionalProperties: true };

export function createIntelligenceCycleTool({ emit, getJournal, registry } = {}) {
  if (typeof emit !== 'function') throw new Error('INTELLIGENCE_CYCLE_EMITTER_REQUIRED');
  if (typeof getJournal !== 'function') throw new Error('INTELLIGENCE_CYCLE_JOURNAL_REQUIRED');
  return {
    name: 'mission_intelligence_cycle',
    description: 'Run or resume one bounded, journal-backed intelligence cycle: observe Mission receipts, consolidate verified experience, hydrate Research Memory from the journal, rank the research frontier, optionally extract untrusted external mechanisms, bind adaptive experiments to registered adapters, and independently evaluate isolated evolution candidates. Does not promote code, grant authority or treat model prose as evidence.',
    risk: 'read', version: '1.0.0', capabilities: ['mission.research'], effects: ['mission_journal_append'],
    inputSchema: {
      type: 'object',
      properties: {
        missionId: { type: 'string', minLength: 1, maxLength: 128 },
        projectId: { type: 'string', minLength: 1, maxLength: 128 },
        cycleId: { type: 'string', minLength: 1, maxLength: 128 },
        question: { type: 'string', minLength: 1, maxLength: 1200 },
        frontierQuestions: { type: 'array', maxItems: 24, items: object },
        priorEvidence: { type: 'array', maxItems: 48, items: object },
        calibration: object,
        externalSources: { type: 'array', maxItems: 12, items: object },
        researchPlanInput: object,
        adaptiveExperiment: object,
        adaptiveFence: object,
        allowedCapabilities: { type: 'array', maxItems: 32, items: { type: 'string' } },
        evolution: object,
        candidateReports: { type: 'array', maxItems: 6, items: object },
        laboratoryObservations: { type: 'array', maxItems: 12, items: object },
        laboratoryHypotheses: { type: 'array', maxItems: 12, items: object },
        laboratoryEvolution: object,
        budget: object,
        interruptAfter: { type: 'string', enum: ['observe', 'consolidate', 'hydrate', 'frontier', 'research', 'hypothesize', 'bind', 'evaluate', 'decide'] }
      },
      required: ['missionId', 'projectId', 'cycleId', 'question', 'budget'],
      additionalProperties: false
    },
    execute: async input => {
      const journal = getJournal();
      const result = await runMissionIntelligenceCycle({
        ...input, journal, registry, maxModelCalls: 0
      });
      emit({
        type: 'mission.intelligence_cycle_checkpointed',
        status: result.status === 'completed' || result.status === 'already_completed' ? 'observed' : 'unknown',
        cycleId: input.cycleId,
        cycleStatus: result.status,
        nextQuestionId: result.nextQuestionId ?? result.checkpoint?.nextQuestionId ?? null,
        hydrationSha256: result.hydration?.hydrationSha256 ?? result.checkpoint?.hydrationSha256 ?? null,
        decisionDigest: result.decision?.decisionDigest ?? result.checkpoint?.decisionDigest ?? null
      });
      return result;
    }
  };
}
