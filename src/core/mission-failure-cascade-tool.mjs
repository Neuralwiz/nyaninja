import { runFailureCascadeExperiment, verifyFailureCascadeExperiment } from '../reality/failure-cascade-lab.mjs';

const id = { type: 'string', pattern: '^[a-z][a-z0-9_-]{1,31}$' };
const configSchema = {
  type: 'object',
  properties: {
    components: { type: 'array', minItems: 1, maxItems: 24, items: { type: 'object',
      properties: { id, criticality: { type: 'integer', minimum: 1, maximum: 5 },
        repairHours: { type: 'number', minimum: 0.1, maximum: 1000 },
        diagnosisDays: { type: 'integer', minimum: 0, maximum: 30 }, sparePartId: { anyOf: [id, { type: 'null' }] } },
      required: ['id','criticality','repairHours','diagnosisDays'], additionalProperties: false } },
    dependencies: { type: 'array', maxItems: 64, items: { type: 'object',
      properties: { from: id, to: id }, required: ['from','to'], additionalProperties: false } },
    crewHoursPerDay: { type: 'number', minimum: 0, maximum: 1000 },
    spares: { type: 'object', additionalProperties: { type: 'integer', minimum: 0, maximum: 10000 } }
  },
  required: ['components','dependencies','crewHoursPerDay','spares'], additionalProperties: false
};
const scenarioSchema = { type: 'object', properties: { id, faults: { type: 'array', maxItems: 32,
  items: { type: 'object', properties: { componentId: id, day: { type: 'integer', minimum: 1, maximum: 365 } },
    required: ['componentId','day'], additionalProperties: false } } },
  required: ['id','faults'], additionalProperties: false };

export function createFailureCascadeTool({ emit } = {}) {
  if (typeof emit !== 'function') throw new Error('CASCADE_EXPERIMENT_EMITTER_REQUIRED');
  return {
    name: 'mission_failure_cascade_experiment',
    description: 'Run a bounded deterministic failure-cascade experiment over an explicit component dependency DAG. Inject declared faults, propagate dependent outages, apply diagnosis delays, allocate limited crew-hours by criticality, consume declared spare inventory and report unresolved faults. Read-only and scenario-based; dependencies and rates are user-supplied abstractions, not empirical reliability or physical-causality claims. Not a digital twin, safety case, life-support design or flight operations tool.',
    risk: 'read', version: '1.0.0', capabilities: ['mission.research'], effects: [],
    inputSchema: { type: 'object', properties: { config: configSchema,
      scenarios: { type: 'array', minItems: 1, maxItems: 32, items: scenarioSchema },
      days: { type: 'integer', minimum: 1, maximum: 365 } },
      required: ['config','scenarios'], additionalProperties: false },
    execute: async input => {
      const result = runFailureCascadeExperiment(input);
      if (!verifyFailureCascadeExperiment(result)) throw new Error('CASCADE_EXPERIMENT_VERIFICATION_FAILED');
      const receipt = { schema: result.schema, model: result.model, admission: result.admission,
        experimentSha256: result.experimentSha256, days: result.days, metrics: result.metrics,
        runs: result.runs.map(run => ({ scenarioId: run.summary.scenarioId, scenarioDigest: run.scenarioDigest, summary: run.summary,
          evidenceSha256: run.evidenceSha256 })), caveat: result.caveat };
      emit({ type: 'mission.failure_cascade_experiment_observed', status: 'observed',
        experimentSha256: result.experimentSha256, model: result.model, receipt });
      return receipt;
    }
  };
}
