import { runHabitatExperiment, verifyHabitatExperiment } from '../reality/mars-habitat-model.mjs';

const nonNegative = { type: 'number', minimum: 0 };
const efficiency = { type: 'number', minimum: 0, maximum: 1 };
const idSchema = { type: 'string', pattern: '^[a-z][a-z0-9_-]{1,31}$' };
const resource = extra => ({
  type: 'object',
  properties: { capacity: { type: 'number', minimum: 0.001, maximum: 1000000 }, initial: nonNegative, ...extra },
  required: ['capacity', 'initial', ...Object.keys(extra)],
  additionalProperties: false
});
const habitatSchema = {
  type: 'object',
  properties: {
    crew: { type: 'integer', minimum: 1, maximum: 12 },
    power: resource({ dailyGeneration: nonNegative }),
    water: resource({ dailyRecovery: nonNegative, recoveryPower: nonNegative, recoveryEfficiency: efficiency, dailyCrewUse: nonNegative }),
    oxygen: resource({ dailyGeneration: nonNegative, generationPower: nonNegative, generationEfficiency: efficiency, dailyCrewUse: nonNegative }),
    food: resource({ dailyProduction: nonNegative, productionPower: nonNegative, productionEfficiency: efficiency, dailyCrewUse: nonNegative }),
    thermal: {
      type: 'object',
      properties: { powerDemand: nonNegative, powerEfficiency: efficiency },
      required: ['powerDemand', 'powerEfficiency'],
      additionalProperties: false
    }
  },
  required: ['crew', 'power', 'water', 'oxygen', 'food', 'thermal'],
  additionalProperties: false
};
const eventSchema = {
  type: 'object',
  properties: {
    day: { type: 'integer', minimum: 1, maximum: 365 },
    type: { type: 'string', enum: ['dust', 'water_leak', 'oxygen_fault', 'food_fault', 'thermal_fault'] },
    severity: efficiency
  },
  required: ['day', 'type', 'severity'],
  additionalProperties: false
};
const scenarioSchema = {
  type: 'object',
  properties: { id: idSchema, events: { type: 'array', maxItems: 32, items: eventSchema } },
  required: ['id', 'events'],
  additionalProperties: false
};

export function createHabitatExperimentTool({ emit } = {}) {
  if (typeof emit !== 'function') throw new Error('HABITAT_EXPERIMENT_EMITTER_REQUIRED');
  return {
    name: 'mission_habitat_experiment',
    description: 'Run a bounded deterministic conceptual Mars-habitat resource-budget experiment. Compare a baseline and 1–4 candidates on matched discovery scenarios, select using discovery metrics only, then evaluate only the baseline and selected candidate on disjoint sealed holdout scenarios. Models power, water, oxygen, food and coarse thermal availability. Read-only, no external effects. Simulation evidence only; not life-support engineering, crew-health assessment, safety certification or flight operations.',
    risk: 'read',
    version: '2.0.0',
    capabilities: ['mission.research'],
    effects: [],
    inputSchema: {
      type: 'object',
      properties: {
        baseline: habitatSchema,
        candidates: {
          type: 'array', minItems: 1, maxItems: 4,
          items: { type: 'object', properties: { id: idSchema, config: habitatSchema },
            required: ['id', 'config'], additionalProperties: false }
        },
        discoveryScenarios: { type: 'array', minItems: 2, maxItems: 16, items: scenarioSchema },
        holdoutScenarios: { type: 'array', minItems: 2, maxItems: 16, items: scenarioSchema },
        days: { type: 'integer', minimum: 1, maximum: 365 }
      },
      required: ['baseline', 'candidates', 'discoveryScenarios', 'holdoutScenarios'],
      additionalProperties: false
    },
    execute: async input => {
      const result = runHabitatExperiment(input);
      if (!verifyHabitatExperiment(result)) throw new Error('HABITAT_EXPERIMENT_VERIFICATION_FAILED');
      const receipt = {
        schema: result.schema,
        model: result.model,
        experimentSha256: result.experimentSha256,
        admission: result.admission,
        days: result.days,
        selection: result.selection,
        discovery: result.discovery.map(arm => ({ id: arm.id, metrics: arm.metrics, armSha256: arm.armSha256 })),
        holdout: result.holdout.map(arm => ({ id: arm.id, metrics: arm.metrics, armSha256: arm.armSha256 })),
        caveat: result.caveat
      };
      emit({
        type: 'mission.habitat_experiment_observed',
        status: 'observed',
        experimentSha256: result.experimentSha256,
        model: result.model,
        receipt
      });
      return receipt;
    }
  };
}
