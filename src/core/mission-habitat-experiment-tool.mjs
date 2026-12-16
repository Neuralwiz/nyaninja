import { runHabitatExperiment, verifyHabitatExperiment } from '../reality/mars-habitat-model.mjs';

const number = { type: 'number', minimum: 0 };
const resource = (extra = {}) => ({ type: 'object', properties: {
  capacity: { type: 'number', minimum: 0.001, maximum: 1000000 },
  initial: number,
  ...extra
}, required: ['capacity','initial', ...Object.keys(extra)], additionalProperties: false });
const habitatSchema = {
  type: 'object',
  properties: {
    crew: { type: 'integer', minimum: 1, maximum: 12 },
    power: resource({ dailyGeneration: number }),
    water: resource({ dailyRecovery: number, recoveryPower: number, recoveryEfficiency: { type:'number', minimum:0, maximum:1 }, dailyCrewUse: number }),
    oxygen: resource({ dailyGeneration: number, generationPower: number, generationEfficiency: { type:'number', minimum:0, maximum:1 }, dailyCrewUse: number }),
    food: resource({ dailyProduction: number, productionPower: number, productionEfficiency: { type:'number', minimum:0, maximum:1 }, dailyCrewUse: number }),
    thermal: { type:'object', properties: { powerDemand:number, powerEfficiency:{type:'number',minimum:0,maximum:1} },
      required:['powerDemand','powerEfficiency'], additionalProperties:false }
  },
  required:['crew','power','water','oxygen','food','thermal','spareParts'],
  additionalProperties:false
};

export function createHabitatExperimentTool({ emit } = {}) {
  if (typeof emit !== 'function') throw new Error('HABITAT_EXPERIMENT_EMITTER_REQUIRED');
  return {
    name: 'mission_habitat_experiment',
    description: 'Run a bounded deterministic conceptual Mars-habitat resource-budget experiment. Compare a baseline with 1–4 candidate configurations against the same 2–16 explicit fault scenarios. Models energy allocation, stored power, water recovery/use/leakage, oxygen generation/use, food production/use and coarse thermal power availability. Read-only; no external effects. Simulation evidence only, not life-support engineering, crew-health assessment, safety certification or flight operations. Use only for early concept screening and explicitly describe omitted physics.',
    risk: 'read',
    version: '1.0.0',
    capabilities: [],
    effects: [],
    inputSchema: {
      type:'object',
      properties: {
        baseline:habitatSchema,
        candidates:{type:'array',minItems:1,maxItems:4,items:{type:'object',properties:{id:{type:'string',pattern:'^[a-z][a-z0-9_-]{1,31}$'},config:habitatSchema},required:['id','config'],additionalProperties:false}},
        discoveryScenarios:{type:'array',minItems:2,maxItems:16,items:{type:'object',properties:{id:{type:'string',pattern:'^[a-z][a-z0-9_-]{1,31}$'},events:{type:'array',maxItems:32,items:{type:'object',properties:{day:{type:'integer',minimum:1,maximum:365},type:{type:'string',enum:['dust','water_leak','oxygen_fault','food_fault','thermal_fault']},severity:{type:'number',minimum:0,maximum:1}},required:['day','type','severity'],additionalProperties:false}}},required:['id','events'],additionalProperties:false}},
        holdoutScenarios:{type:'array',minItems:2,maxItems:16,items:{type:'object',properties:{id:{type:'string',pattern:'^[a-z][a-z0-9_-]{1,31}
      },
      required:['baseline','candidates','discoveryScenarios','holdoutScenarios'],
      additionalProperties:false
    },
    execute: async input => {
      const result = runHabitatExperiment(input);
      if (!verifyHabitatExperiment(result)) throw new Error('HABITAT_EXPERIMENT_VERIFICATION_FAILED');
      const receipt = {
        schema: result.schema, model: result.model, experimentSha256: result.experimentSha256,
        admission: result.admission, days: result.days, selection: result.selection,
        discovery: result.discovery.map(arm => ({ id:arm.id, metrics:arm.metrics, armSha256:arm.armSha256 })),
        holdout: result.holdout.map(arm => ({ id:arm.id, metrics:arm.metrics, armSha256:arm.armSha256 })),
        caveat: result.caveat
      };
      emit({ type:'mission.habitat_experiment_observed', status:'observed',
        experimentSha256:result.experimentSha256, model:result.model, receipt });
      return receipt;
    }
  };
}
},events:{type:'array',maxItems:32,items:{type:'object',properties:{day:{type:'integer',minimum:1,maximum:365},type:{type:'string',enum:['dust','water_leak','oxygen_fault','food_fault','thermal_fault']},severity:{type:'number',minimum:0,maximum:1}},required:['day','type','severity'],additionalProperties:false}}},required:['id','events'],additionalProperties:false}},
        days:{type:'integer',minimum:1,maximum:365}
      },
      required:['baseline','candidates','scenarios'],
      additionalProperties:false
    },
    execute: async input => {
      const result = runHabitatExperiment(input);
      if (!verifyHabitatExperiment(result)) throw new Error('HABITAT_EXPERIMENT_VERIFICATION_FAILED');
      const receipt = {
        schema: result.schema, model: result.model, experimentSha256: result.experimentSha256,
        admission: result.admission, days: result.days, selection: result.selection,
        arms: result.arms.map(arm => ({ id:arm.id, metrics:arm.metrics, armSha256:arm.armSha256 })),
        caveat: result.caveat
      };
      emit({ type:'mission.habitat_experiment_observed', status:'observed',
        experimentSha256:result.experimentSha256, model:result.model, receipt });
      return receipt;
    }
  };
}
