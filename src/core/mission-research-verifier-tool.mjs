import { independentlyVerifyResearchResult, verifyResearchVerificationReceipt } from '../reality/research-result-verifier.mjs';
import { compactResearchVerificationReceipt } from '../reality/research-journal-capsule.mjs';

const object = { type: 'object', additionalProperties: true };
export function createResearchResultVerifierTool({ emit } = {}) {
  if (typeof emit !== 'function') throw new Error('RESEARCH_VERIFIER_EMITTER_REQUIRED');
  return {
    name: 'mission_research_independent_verify',
    description: 'Independently recompute predeclared numeric experiment acceptance criteria against source-linked measured or published observations. Returns criteria_satisfied, falsified or inconclusive. Does not authenticate source files, calibrate instruments or establish scientific truth.',
    risk: 'read', version: '1.0.0', capabilities: ['mission.research'], effects: [],
    inputSchema: { type: 'object', properties: { plan: object, experimentId: { type: 'string' },
      observations: { type: 'array', minItems: 1, maxItems: 32, items: object }, evaluatorId: { type: 'string', minLength: 1, maxLength: 120 } },
      required: ['plan','experimentId','observations','evaluatorId'], additionalProperties: false },
    toReceiptOutput: ({ output }) => compactResearchVerificationReceipt(output),
    toModelOutput: ({ output, receipt }) => JSON.stringify({ output, receipt: receipt.id }),
    execute: async input => {
      const result = independentlyVerifyResearchResult(input);
      if (!verifyResearchVerificationReceipt(result)) throw new Error('RESEARCH_VERIFICATION_RECEIPT_INVALID');
      const receipt = { ...result };
      emit({ type: 'mission.research_independently_verified', status: 'observed',
        planSha256: result.planSha256, experimentId: result.experimentId, verdict: result.verdict,
        verificationSha256: result.verificationSha256, receipt });
      return receipt;
    }
  };
}