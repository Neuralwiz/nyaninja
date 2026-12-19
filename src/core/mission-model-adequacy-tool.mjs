import { reviewModelAdequacy, verifyModelAdequacyReview } from '../reality/model-adequacy-review.mjs';

const id = { type: 'string', pattern: '^[a-z][A-Za-z0-9._-]{1,63}$' };
const modelSchema = {
  type: 'object',
  properties: {
    id, version: { type: 'string', minLength: 1, maxLength: 64 },
    domain: { type: 'string', minLength: 1, maxLength: 160 },
    operatingEnvelope: { type: 'object', additionalProperties: { type: 'object',
      properties: { min: { type: 'number' }, max: { type: 'number' }, unit: { type: 'string', maxLength: 32 } },
      required: ['min','max','unit'], additionalProperties: false } },
    supportedOutputs: { type: 'array', minItems: 1, maxItems: 32, items: id },
    requiredInputs: { type: 'array', maxItems: 64, items: { type: 'object',
      properties: { id, unit: { type: 'string', maxLength: 32 },
        provenance: { type: 'string', enum: ['measured','published_estimate','assumption','generated_hypothesis','missing'] },
        sourceRef: { type: 'string', maxLength: 512 } },
      required: ['id','unit','provenance'], additionalProperties: false } },
    knownLimitations: { type: 'array', maxItems: 64, items: { type: 'string', minLength: 1, maxLength: 500 } },
    validation: { type: 'object',
      properties: { level: { type: 'string', enum: ['L0','L1','L2','L3','L4','L5'] },
        benchmarkCount: { type: 'integer', minimum: 0, maximum: 10000 },
        independentVerification: { type: 'boolean' }, sensitivityCharacterized: { type: 'boolean' } },
      required: ['level','benchmarkCount','independentVerification','sensitivityCharacterized'], additionalProperties: false }
  },
  required: ['id','version','domain','operatingEnvelope','supportedOutputs','requiredInputs','knownLimitations','validation'],
  additionalProperties: false
};
const questionSchema = { type: 'object',
  properties: { operatingPoint: { type: 'object', additionalProperties: { type: 'number' } },
    requestedOutputs: { type: 'array', minItems: 1, maxItems: 32, items: id },
    decisionImpact: { type: 'string', enum: ['exploratory','engineering','safety_critical'] } },
  required: ['operatingPoint','requestedOutputs','decisionImpact'], additionalProperties: false };

export function createModelAdequacyReviewTool({ emit } = {}) {
  if (typeof emit !== 'function') throw new Error('MODEL_ADEQUACY_EMITTER_REQUIRED');
  return {
    name: 'mission_model_adequacy_review',
    description: 'Review a declared model contract against a research question. Detect operating-envelope violations, unsupported outputs, missing inputs, weak parameter provenance and evidence gaps. Propose explicit follow-up experiments but do not execute them. Metadata review only; not scientific validation, engineering approval or safety assessment.',
    risk: 'read', version: '1.0.0', capabilities: ['mission.research'], effects: [],
    inputSchema: { type: 'object', properties: { model: modelSchema, question: questionSchema },
      required: ['model','question'], additionalProperties: false },
    execute: async input => {
      const result = reviewModelAdequacy(input);
      if (!verifyModelAdequacyReview(result)) throw new Error('MODEL_ADEQUACY_VERIFICATION_FAILED');
      const receipt = { schema: result.schema, modelId: result.model.id, modelVersion: result.model.version,
        disposition: result.disposition, blockingReasons: result.blockingReasons,
        findings: result.findings, proposedNextExperiments: result.proposedNextExperiments,
        reviewSha256: result.reviewSha256, caveat: result.caveat };
      emit({ type: 'mission.model_adequacy_reviewed', status: 'observed',
        modelId: result.model.id, reviewSha256: result.reviewSha256, receipt });
      return receipt;
    }
  };
}
