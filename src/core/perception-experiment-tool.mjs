import { createHash } from 'node:crypto';
import { runPerceptionExperiment, verifyPerceptionExperiment } from '../research/perception-lab.mjs';

const ID = '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$';
const distribution = {
  type: 'object',
  minProperties: 2,
  maxProperties: 32,
  additionalProperties: { type: 'number', minimum: 0, maximum: 1 }
};
const trial = {
  type: 'object',
  properties: {
    id: { type: 'string', pattern: ID },
    hypotheses: { type: 'array', minItems: 2, maxItems: 32, uniqueItems: true, items: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$' } },
    truth: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$' },
    prior: distribution,
    likelihood: distribution
  },
  required: ['id','hypotheses','truth','prior','likelihood'],
  additionalProperties: false
};

/** Bounded, deterministic, read-only Mission adapter for the Perception Lab. */
export function createPerceptionExperimentTool({ emit } = {}) {
  if (typeof emit !== 'function') throw new Error('PERCEPTION_LAB_EMITTER_REQUIRED');
  return {
    name: 'mission_perception_experiment',
    description: 'Run a bounded deterministic Bayesian observer experiment over explicitly supplied hypotheses, priors and observation likelihoods. Independently recomputes predictions and metrics before emitting a digest-bound Mission journal event. Computational simulation only: not a biological perception model and not evidence about consciousness, qualia or subjective experience. No model, network, filesystem, randomness or paid API calls.',
    risk: 'read',
    version: '1.0.0',
    capabilities: ['mission.research'],
    effects: [],
    inputSchema: {
      type: 'object',
      properties: {
        experimentId: { type: 'string', pattern: ID },
        trials: { type: 'array', minItems: 1, maxItems: 64, items: trial },
        calibrationBins: { type: 'integer', minimum: 2, maximum: 20 }
      },
      required: ['experimentId','trials'],
      additionalProperties: false
    },
    execute: async input => {
      const experiment = runPerceptionExperiment(input);
      const verification = verifyPerceptionExperiment({ experiment, trials: input.trials, calibrationBins: input.calibrationBins ?? 10 });
      if (verification.status !== 'verified') throw new Error('PERCEPTION_LAB_RECEIPT_VERIFICATION_FAILED');
      const body = {
        schema: experiment.schemaVersion,
        experimentId: experiment.experimentId,
        status: experiment.status,
        evidenceScope: experiment.evidenceScope,
        claimBoundary: experiment.claimBoundary,
        predictions: experiment.predictions,
        metrics: verification.metrics
      };
      const experimentDigest = createHash('sha256').update(JSON.stringify(body)).digest('hex');
      const receipt = { ...body, experimentDigest, verification: 'verified' };
      emit({
        type: 'mission.perception_experiment_observed',
        status: 'observed',
        experimentId: experiment.experimentId,
        experimentDigest,
        metrics: verification.metrics,
        evidenceScope: experiment.evidenceScope,
        claimBoundary: experiment.claimBoundary
      });
      return receipt;
    }
  };
}
