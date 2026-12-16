import { runEcosystemExperiment, verifyEcosystemExperiment } from '../reality/ecosystem-world.mjs';

const speciesSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', pattern: '^[a-z][a-z0-9_-]{1,31}
    name: 'game_ecosystem_experiment',
    description: 'Run a bounded deterministic resource-competition ecosystem experiment. Compare one baseline world with 1–4 candidate configurations on disjoint discovery and holdout seeds. Use only when the project question can be represented by this explicit population/resource model. Results are simulation evidence only: not biological truth, not a general agent society, not game playtest, not ecological stability certification and not an admitted causal lesson.',
    risk: 'read', version: '1.0.0',
    capabilities: [], effects: [],
    inputSchema: {
      type: 'object',
      properties: {
        baseline: worldSchema,
        candidates: { type: 'array', minItems: 1, maxItems: 4, items: {
          type: 'object', properties: { id: { type: 'string', pattern: '^[a-z][a-z0-9_-]{1,31}
          required: ['id','world'], additionalProperties: false
        } },
        discoverySeeds: { type: 'array', minItems: 2, maxItems: 6, items: { type: 'integer', minimum: 0, maximum: 4294967295 } },
        holdoutSeeds: { type: 'array', minItems: 2, maxItems: 6, items: { type: 'integer', minimum: 0, maximum: 4294967295 } },
        maxTicks: { type: 'integer', minimum: 1, maximum: 250 },
        pressureSchedule: { type: 'array', maxItems: 250, items: { type: 'object', properties: {
          tick: { type: 'integer', minimum: 1, maximum: 250 }, pressure: { type: 'number', minimum: 0, maximum: 1 }
        }, required: ['tick','pressure'], additionalProperties: false } }
      },
      required: ['baseline','candidates','discoverySeeds','holdoutSeeds'], additionalProperties: false
    },
    execute: async input => {
      const result = runEcosystemExperiment(input);
      if (!verifyEcosystemExperiment(result)) throw new Error('ECOSYSTEM_EXPERIMENT_VERIFICATION_FAILED');
      const receipt = {
        schema: 'nyaninja/game-ecosystem-receipt/v1',
        experimentSha256: result.experimentSha256,
        admission: result.admission, causalLesson: result.causalLesson,
        bounds: result.bounds,
        selection: result.selection,
        discovery: result.discovery.map(row => ({ id: row.id, aggregate: row.aggregate, armSha256: row.armSha256 })),
        holdout: result.holdout.map(row => ({ id: row.id, aggregate: row.aggregate, armSha256: row.armSha256 })),
        caveat: result.caveat
      };
      emit({ type: 'gameplay.ecosystem_experiment_observed', status: 'observed',
        experimentSha256: result.experimentSha256, receipt });
      return receipt;
    }
  };
}
 },
    population: { type: 'number', minimum: 0, maximum: 100000 },
    consumption: { type: 'number', minimum: 0, maximum: 100 },
    reproduction: { type: 'number', minimum: 0, maximum: 0.25 },
    resilience: { type: 'number', minimum: 0, maximum: 1 }
  },
  required: ['id','population','consumption','reproduction','resilience'], additionalProperties: false
};
const worldSchema = {
  type: 'object', properties: {
    resourceCapacity: { type: 'number', minimum: 1, maximum: 1000000 },
    regeneration: { type: 'number', minimum: 0, maximum: 500000 },
    species: { type: 'array', minItems: 1, maxItems: 6, items: speciesSchema }
  }, required: ['resourceCapacity','regeneration','species'], additionalProperties: false
};

export function createEcosystemExperimentTool({ emit } = {}) {
  if (typeof emit !== 'function') throw new Error('ECOSYSTEM_EXPERIMENT_EMITTER_REQUIRED');
  return {
    name: 'game_ecosystem_experiment',
    description: 'Run a bounded deterministic resource-competition ecosystem experiment. Compare one baseline world with 1–4 candidate configurations on disjoint discovery and holdout seeds. Use only when the project question can be represented by this explicit population/resource model. Results are simulation evidence only: not biological truth, not a general agent society, not game playtest, not ecological stability certification and not an admitted causal lesson.',
    risk: 'read', version: '1.0.0',
    capabilities: [], effects: [],
    inputSchema: {
      type: 'object',
      properties: {
        baseline: { type: 'object' },
        candidates: { type: 'array', minItems: 1, maxItems: 4, items: {
          type: 'object', properties: { id: { type: 'string', pattern: '^[a-z][a-z0-9_-]{1,31}$' }, world: { type: 'object' } },
          required: ['id','world'], additionalProperties: false
        } },
        discoverySeeds: { type: 'array', minItems: 2, maxItems: 6, items: { type: 'integer', minimum: 0, maximum: 4294967295 } },
        holdoutSeeds: { type: 'array', minItems: 2, maxItems: 6, items: { type: 'integer', minimum: 0, maximum: 4294967295 } },
        maxTicks: { type: 'integer', minimum: 1, maximum: 250 },
        pressureSchedule: { type: 'array', maxItems: 250, items: { type: 'object', properties: {
          tick: { type: 'integer', minimum: 1, maximum: 250 }, pressure: { type: 'number', minimum: 0, maximum: 1 }
        }, required: ['tick','pressure'], additionalProperties: false } }
      },
      required: ['baseline','candidates','discoverySeeds','holdoutSeeds'], additionalProperties: false
    },
    execute: async input => {
      const result = runEcosystemExperiment(input);
      if (!verifyEcosystemExperiment(result)) throw new Error('ECOSYSTEM_EXPERIMENT_VERIFICATION_FAILED');
      const receipt = {
        schema: 'nyaninja/game-ecosystem-receipt/v1',
        experimentSha256: result.experimentSha256,
        admission: result.admission, causalLesson: result.causalLesson,
        bounds: result.bounds,
        selection: result.selection,
        discovery: result.discovery.map(row => ({ id: row.id, aggregate: row.aggregate, armSha256: row.armSha256 })),
        holdout: result.holdout.map(row => ({ id: row.id, aggregate: row.aggregate, armSha256: row.armSha256 })),
        caveat: result.caveat
      };
      try { emit({ type: 'gameplay.ecosystem_experiment_observed', status: 'observed',
        experimentSha256: result.experimentSha256, receipt }); } catch {}
      return receipt;
    }
  };
}
 }, world: worldSchema },
          required: ['id','world'], additionalProperties: false
        } },
        discoverySeeds: { type: 'array', minItems: 2, maxItems: 6, items: { type: 'integer', minimum: 0, maximum: 4294967295 } },
        holdoutSeeds: { type: 'array', minItems: 2, maxItems: 6, items: { type: 'integer', minimum: 0, maximum: 4294967295 } },
        maxTicks: { type: 'integer', minimum: 1, maximum: 250 },
        pressureSchedule: { type: 'array', maxItems: 250, items: { type: 'object', properties: {
          tick: { type: 'integer', minimum: 1, maximum: 250 }, pressure: { type: 'number', minimum: 0, maximum: 1 }
        }, required: ['tick','pressure'], additionalProperties: false } }
      },
      required: ['baseline','candidates','discoverySeeds','holdoutSeeds'], additionalProperties: false
    },
    execute: async input => {
      const result = runEcosystemExperiment(input);
      if (!verifyEcosystemExperiment(result)) throw new Error('ECOSYSTEM_EXPERIMENT_VERIFICATION_FAILED');
      const receipt = {
        schema: 'nyaninja/game-ecosystem-receipt/v1',
        experimentSha256: result.experimentSha256,
        admission: result.admission, causalLesson: result.causalLesson,
        bounds: result.bounds,
        selection: result.selection,
        discovery: result.discovery.map(row => ({ id: row.id, aggregate: row.aggregate, armSha256: row.armSha256 })),
        holdout: result.holdout.map(row => ({ id: row.id, aggregate: row.aggregate, armSha256: row.armSha256 })),
        caveat: result.caveat
      };
      try { emit({ type: 'gameplay.ecosystem_experiment_observed', status: 'observed',
        experimentSha256: result.experimentSha256, receipt }); } catch {}
      return receipt;
    }
  };
}
 },
    population: { type: 'number', minimum: 0, maximum: 100000 },
    consumption: { type: 'number', minimum: 0, maximum: 100 },
    reproduction: { type: 'number', minimum: 0, maximum: 0.25 },
    resilience: { type: 'number', minimum: 0, maximum: 1 }
  },
  required: ['id','population','consumption','reproduction','resilience'], additionalProperties: false
};
const worldSchema = {
  type: 'object', properties: {
    resourceCapacity: { type: 'number', minimum: 1, maximum: 1000000 },
    regeneration: { type: 'number', minimum: 0, maximum: 500000 },
    species: { type: 'array', minItems: 1, maxItems: 6, items: speciesSchema }
  }, required: ['resourceCapacity','regeneration','species'], additionalProperties: false
};

export function createEcosystemExperimentTool({ emit } = {}) {
  if (typeof emit !== 'function') throw new Error('ECOSYSTEM_EXPERIMENT_EMITTER_REQUIRED');
  return {
    name: 'game_ecosystem_experiment',
    description: 'Run a bounded deterministic resource-competition ecosystem experiment. Compare one baseline world with 1–4 candidate configurations on disjoint discovery and holdout seeds. Use only when the project question can be represented by this explicit population/resource model. Results are simulation evidence only: not biological truth, not a general agent society, not game playtest, not ecological stability certification and not an admitted causal lesson.',
    risk: 'read', version: '1.0.0',
    capabilities: [], effects: [],
    inputSchema: {
      type: 'object',
      properties: {
        baseline: { type: 'object' },
        candidates: { type: 'array', minItems: 1, maxItems: 4, items: {
          type: 'object', properties: { id: { type: 'string', pattern: '^[a-z][a-z0-9_-]{1,31}$' }, world: { type: 'object' } },
          required: ['id','world'], additionalProperties: false
        } },
        discoverySeeds: { type: 'array', minItems: 2, maxItems: 6, items: { type: 'integer', minimum: 0, maximum: 4294967295 } },
        holdoutSeeds: { type: 'array', minItems: 2, maxItems: 6, items: { type: 'integer', minimum: 0, maximum: 4294967295 } },
        maxTicks: { type: 'integer', minimum: 1, maximum: 250 },
        pressureSchedule: { type: 'array', maxItems: 250, items: { type: 'object', properties: {
          tick: { type: 'integer', minimum: 1, maximum: 250 }, pressure: { type: 'number', minimum: 0, maximum: 1 }
        }, required: ['tick','pressure'], additionalProperties: false } }
      },
      required: ['baseline','candidates','discoverySeeds','holdoutSeeds'], additionalProperties: false
    },
    execute: async input => {
      const result = runEcosystemExperiment(input);
      if (!verifyEcosystemExperiment(result)) throw new Error('ECOSYSTEM_EXPERIMENT_VERIFICATION_FAILED');
      const receipt = {
        schema: 'nyaninja/game-ecosystem-receipt/v1',
        experimentSha256: result.experimentSha256,
        admission: result.admission, causalLesson: result.causalLesson,
        bounds: result.bounds,
        selection: result.selection,
        discovery: result.discovery.map(row => ({ id: row.id, aggregate: row.aggregate, armSha256: row.armSha256 })),
        holdout: result.holdout.map(row => ({ id: row.id, aggregate: row.aggregate, armSha256: row.armSha256 })),
        caveat: result.caveat
      };
      try { emit({ type: 'gameplay.ecosystem_experiment_observed', status: 'observed',
        experimentSha256: result.experimentSha256, receipt }); } catch {}
      return receipt;
    }
  };
}
