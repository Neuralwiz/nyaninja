import { runAdaptiveDiscoveryCycle, verifyAdaptiveDiscoveryCycle } from './adaptive-discovery-cycle.mjs';

const config = {
  type: 'object',
  properties: {
    comOffset: { type: 'number', minimum: -1, maximum: 1 },
    footSpan: { type: 'number', minimum: 0.2, maximum: 1.5 },
    jointGain: { type: 'number', minimum: 0, maximum: 2 }
  },
  required: ['comOffset', 'footSpan', 'jointGain'],
  additionalProperties: false
};

export function createAdaptiveDiscoveryCycleTool({ emit } = {}) {
  if (typeof emit !== 'function') throw new Error('DISCOVERY_CYCLE_EMITTER_REQUIRED');
  return {
    name: 'mission_discovery_cycle',
    description: 'Run one bounded discovery cycle inside the current Mission. Observe a declared weakness, test 2–4 hypotheses on a registered runtime, verify the receipts, retain a change only when the sealed holdout improves, and name the next weakness. Domains: balance_fixture for the deterministic upright-time fixture, deterministic_world for the existing arena experiment. A lesson from another domain stays unverified until this cycle retests it. Results are simulation evidence only, not a causal lesson, robot controller, physics engine or gameplay proof. The cycle does not edit project files.',
    risk: 'read',
    version: '1.0.0',
    capabilities: ['mission.research'],
    effects: [],
    inputSchema: {
      type: 'object',
      properties: {
        cycleId: { type: 'string', pattern: '^[a-z][a-z0-9._-]{1,63}$' },
        domain: { type: 'string', enum: ['balance_fixture', 'deterministic_world'] },
        observation: {
          type: 'object',
          properties: { summary: { type: 'string', minLength: 8, maxLength: 400 } },
          required: ['summary'],
          additionalProperties: false
        },
        baseline: config,
        hypotheses: {
          type: 'array', minItems: 2, maxItems: 4,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', pattern: '^[a-z][a-z0-9._-]{1,63}$' },
              statement: { type: 'string', minLength: 8, maxLength: 280 },
              config
            },
            required: ['id', 'statement', 'config'],
            additionalProperties: false
          }
        },
        discoverySeeds: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'integer', minimum: 0 } },
        holdoutSeeds: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'integer', minimum: 0 } },
        maxTicks: { type: 'integer', minimum: 1, maximum: 200 },
        worldExperiment: { type: 'object' },
        priorLesson: {
          type: 'object',
          properties: {
            domain: { type: 'string', minLength: 2, maxLength: 64 },
            claim: { type: 'string', minLength: 4, maxLength: 280 },
            evidenceDigest: { type: 'string', minLength: 64, maxLength: 64 }
          },
          required: ['domain', 'claim', 'evidenceDigest'],
          additionalProperties: false
        }
      },
      required: ['cycleId', 'domain', 'observation'],
      additionalProperties: false
    },
    execute: async input => {
      const result = runAdaptiveDiscoveryCycle(input);
      if (!verifyAdaptiveDiscoveryCycle(result)) throw new Error('DISCOVERY_CYCLE_VERIFICATION_FAILED');
      emit({
        type: 'mission.discovery_cycle_observed',
        cycleId: result.cycleId,
        cycleDigest: result.cycleDigest,
        domain: result.domain,
        runtime: result.runtime,
        outcome: result.outcome,
        selectedHypothesisId: result.selectedHypothesisId,
        supervisor: result.supervisor,
        transferStatus: result.transfer.status,
        admission: result.admission
      });
      return result;
    }
  };
}
