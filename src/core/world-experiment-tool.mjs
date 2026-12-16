import { runWorldExperiment, verifyWorldExperiment } from '../reality/world-experiment-protocol.mjs';

const ID = '^[a-z][a-z0-9._-]{1,63}$';
const action = {
  type: 'object',
  properties: { type: { type: 'string', enum: ['wait','ignite','strike'] } },
  required: ['type'],
  additionalProperties: false
};
const config = {
  type: 'object',
  properties: {
    strategy: { type: 'string', enum: ['rush','sidestep','guard'] },
    ignitionRule: { type: 'string', enum: ['legacy','edge-triggered','single-use'] }
  },
  required: ['strategy','ignitionRule'],
  additionalProperties: false
};

/** Mission tool adapter: bounded pure simulation with a compact journal receipt. */
export function createWorldExperimentTool({ emit } = {}) {
  if (typeof emit !== 'function') throw new Error('WORLD_EXPERIMENT_EMITTER_REQUIRED');
  return {
    name: 'game_world_experiment',
    description: 'Run a bounded matched baseline/candidate experiment against the deterministic Reality arena fixture. Use only when the owner’s game question can be represented by this fixture’s wait/ignite/strike actions and rush/sidestep/guard strategies. Uses identical scenarios for baseline and candidate, disjoint discovery/holdout seeds and replayed snapshots. Returns SHA-256-bound simulation observations and journals the experiment digest. This is NOT a general game engine, ecosystem simulator, browser playtest, balance certification or causal lesson; never use its results as proof of visual quality or real-player fun.',
    risk: 'read',
    version: '1.0.0',
    researchAdapter: {
      id: 'world.deterministic_arena', version: '1.0.0', executionClass: 'offline',
      verifierId: 'world.experiment.receipt.v1', maxCostUnits: 100000,
      estimateCost: input => (input.candidates.length + 1) * input.scenarios.length * (input.discoverySeeds.length + input.holdoutSeeds.length) * input.maxTicks
    },
    capabilities: [],
    effects: [],
    inputSchema: {
      type: 'object',
      properties: {
        experimentId: { type: 'string', pattern: ID },
        metric: { type: 'string', enum: ['boss_health_remaining','player_health_remaining','ticks_survived'] },
        maxTicks: { type: 'integer', minimum: 1, maximum: 1000 },
        baseline: config,
        candidates: {
          type: 'array', minItems: 1, maxItems: 3,
          items: {
            type: 'object',
            properties: { id: { type: 'string', pattern: ID }, config },
            required: ['id','config'], additionalProperties: false
          }
        },
        scenarios: {
          type: 'array', minItems: 1, maxItems: 4,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', pattern: ID },
              actions: { type: 'array', minItems: 1, maxItems: 100, items: action }
            },
            required: ['id','actions'], additionalProperties: false
          }
        },
        discoverySeeds: { type: 'array', minItems: 3, maxItems: 3, uniqueItems: true, items: { type: 'integer', minimum: 0 } },
        holdoutSeeds: { type: 'array', minItems: 2, maxItems: 2, uniqueItems: true, items: { type: 'integer', minimum: 0 } }
      },
      required: ['experimentId','metric','maxTicks','baseline','candidates','scenarios','discoverySeeds','holdoutSeeds'],
      additionalProperties: false
    },
    execute: async input => {
      const result = runWorldExperiment(input);
      if (!verifyWorldExperiment(result)) throw new Error('WORLD_EXPERIMENT_RECEIPT_VERIFICATION_FAILED');
      const receipt = {
        schema: result.schema,
        experimentId: result.experimentId,
        experimentDigest: result.experimentDigest,
        metric: result.metric,
        status: result.status,
        admission: result.admission,
        causalLesson: result.causalLesson,
        candidateSummaries: result.candidatesSummary,
        armCount: result.arms.length,
        arms: result.arms.map(row => ({
          split: row.split, caseId: row.caseId, candidateId: row.candidateId,
          seed: row.seed, scenarioId: row.scenarioId, inputDigest: row.inputDigest,
          baselineEvidenceDigest: row.baseline.evidenceDigest,
          treatmentEvidenceDigest: row.treatment.evidenceDigest,
          baselineMetric: row.baseline.metric, treatmentMetric: row.treatment.metric,
          delta: row.delta, reproducible: row.reproducible
        })),
        caveat: result.caveat
      };
      emit({
        type: 'gameplay.world_experiment_observed',
        experimentId: result.experimentId,
        experimentDigest: result.experimentDigest,
        status: result.status,
        metric: result.metric,
        armCount: result.arms.length,
        candidateSummaries: result.candidatesSummary,
        admission: 'simulation_evidence_only'
      });
      return receipt;
    }
  };
}
