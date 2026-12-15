import { createHash } from 'node:crypto';

const SCHEMA = 'nyaninja/tool-genome/v1';
const PROPOSAL_SCHEMA = 'nyaninja/tool-composition-proposal/v1';
const RETIREMENT_SCHEMA = 'nyaninja/tool-retirement-assessment/v1';
const NAME = /^[a-z][a-z0-9_]{1,63}$/;
const TOKEN = /^[a-z][a-z0-9._:-]{1,95}$/;
const HASH = /^[a-f0-9]{64}$/;
const MAX_TOOLS = 16;
const MAX_EVIDENCE = 40;
const RISK = Object.freeze({ read: 0, write: 1, external: 2 });
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const deepFreeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
};
const uniqueSorted = values => [...new Set(values)].sort();

function normalizeTool(tool) {
  if (!tool || !NAME.test(tool.name ?? '') || typeof tool.version !== 'string' ||
      !Object.hasOwn(RISK, tool.risk) || tool.availability !== true ||
      !Array.isArray(tool.capabilities) || !Array.isArray(tool.effects) ||
      tool.capabilities.length > 24 || tool.effects.length > 24 ||
      !tool.capabilities.every(value => typeof value === 'string' && TOKEN.test(value)) ||
      !tool.effects.every(value => typeof value === 'string' && TOKEN.test(value))) {
    throw new Error('TOOL_GENOME_DESCRIPTOR_INVALID');
  }
  return {
    name: tool.name, version: tool.version, risk: tool.risk,
    capabilities: uniqueSorted(tool.capabilities),
    effects: uniqueSorted(tool.effects),
    inputSchemaDigest: tool.inputSchema ? sha(tool.inputSchema) : null,
    outputSchemaDigest: tool.outputSchema ? sha(tool.outputSchema) : null
  };
}

/**
 * Builds a non-executable proposal from existing registered tools.
 * Tool capabilities and authority are never implicitly inherited.
 */
export function createToolCompositionProposal({
  tools = [], selectedToolNames = [], proposedName, description, rationale,
  expectedCapabilities = [], expectedEffects = [], counterHypothesis = ''
} = {}) {
  if (!Array.isArray(tools) || tools.length > MAX_TOOLS ||
      !Array.isArray(selectedToolNames) || selectedToolNames.length < 2 ||
      selectedToolNames.length > MAX_TOOLS || new Set(selectedToolNames).size !== selectedToolNames.length ||
      !NAME.test(proposedName ?? '') || typeof description !== 'string' || !description.trim() || description.length > 1200 ||
      typeof rationale !== 'string' || !rationale.trim() || rationale.length > 1200 ||
      typeof counterHypothesis !== 'string' || counterHypothesis.length > 1200 ||
      !Array.isArray(expectedCapabilities) || expectedCapabilities.length > 24 ||
      !expectedCapabilities.every(value => typeof value === 'string' && TOKEN.test(value)) ||
      !Array.isArray(expectedEffects) || expectedEffects.length > 24 ||
      !expectedEffects.every(value => typeof value === 'string' && TOKEN.test(value))) {
    throw new Error('TOOL_COMPOSITION_INPUT_INVALID');
  }
  const normalized = tools.map(normalizeTool);
  const byName = new Map(normalized.map(tool => [tool.name, tool]));
  if (byName.size !== normalized.length || selectedToolNames.some(name => !byName.has(name))) {
    throw new Error('TOOL_COMPOSITION_SOURCE_MISSING_OR_DUPLICATE');
  }
  const selected = selectedToolNames.map(name => byName.get(name));
  const maximumRisk = selected.reduce((risk, tool) => Math.max(risk, RISK[tool.risk]), 0);
  const payload = {
    schema: PROPOSAL_SCHEMA,
    genomeSchema: SCHEMA,
    proposedTool: {
      name: proposedName, version: '0.1.0-candidate',
      description: description.trim(),
      expectedCapabilities: uniqueSorted(expectedCapabilities),
      expectedEffects: uniqueSorted(expectedEffects)
    },
    composition: selected.map(tool => ({
      name: tool.name, version: tool.version,
      capabilities: tool.capabilities, effects: tool.effects,
      inputSchemaDigest: tool.inputSchemaDigest,
      outputSchemaDigest: tool.outputSchemaDigest
    })),
    minimumInheritedRisk: maximumRisk === 2 ? 'external' : maximumRisk === 1 ? 'write' : 'read',
    proposedRiskClassification: 'pending_independent_effect_analysis',
    rationale: rationale.trim(),
    counterHypothesis: counterHypothesis.trim() || null,
    requiredChecks: [
      'candidate_implementation_isolated_from_production',
      'input_and_output_contracts_are_explicit',
      'least_privilege_authority_is_assigned_independently',
      'adversarial_and_regression_tests_pass',
      'independent_verification_attests_exact_candidate_digest',
      'owner_or_policy_approval_before_registration'
    ],
    authority: {
      executable: false,
      registered: false,
      inheritedPermissions: false,
      policyApprovalRequired: true,
      ownerReviewRequired: true,
      executionAuthority: 'none'
    }
  };
  return deepFreeze({ ...payload, digest: sha(payload) });
}

export function verifyToolCompositionProposal(proposal) {
  if (!proposal || proposal.schema !== PROPOSAL_SCHEMA || proposal.genomeSchema !== SCHEMA ||
      !Array.isArray(proposal.composition) || proposal.composition.length < 2 ||
      proposal.composition.length > MAX_TOOLS ||
      proposal.authority?.executable !== false || proposal.authority?.registered !== false ||
      proposal.authority?.inheritedPermissions !== false ||
      proposal.authority?.policyApprovalRequired !== true ||
      proposal.authority?.ownerReviewRequired !== true ||
      proposal.authority?.executionAuthority !== 'none' ||
      !Array.isArray(proposal.requiredChecks) ||
      !/^[a-f0-9]{64}$/.test(proposal.digest ?? '')) return false;
  const { digest, ...payload } = proposal;
  return sha(payload) === digest && proposal.composition.every(tool =>
    NAME.test(tool.name ?? '') && typeof tool.version === 'string' &&
    Array.isArray(tool.capabilities) && Array.isArray(tool.effects));
}

/**
 * Assesses retirement/quarantine evidence without changing registry state.
 * Receipt hashes provide integrity references only, not proof of authenticity.
 */
export function assessToolRetirement({ toolName, evidence = [] } = {}) {
  if (!NAME.test(toolName ?? '') || !Array.isArray(evidence) || evidence.length > MAX_EVIDENCE) {
    throw new Error('TOOL_RETIREMENT_INPUT_INVALID');
  }
  const accepted = evidence.filter(item => item && item.toolName === toolName &&
    HASH.test(item.receiptHash ?? '') &&
    (item.kind === 'tool' || item.kind === 'security') &&
    (item.status === 'failed' || item.status === 'blocked' || item.status === 'unknown'));
  const uniqueEvidence = [...new Map(accepted.map(item => [item.receiptHash, {
    receiptHash: item.receiptHash, kind: item.kind, status: item.status
  }])).values()];
  const securityIndicators = uniqueEvidence.filter(item => item.kind === 'security' &&
    ['failed', 'blocked'].includes(item.status)).length;
  const operationalFailures = uniqueEvidence.filter(item => item.kind === 'tool' &&
    ['failed', 'blocked'].includes(item.status)).length;
  const recommendation = securityIndicators > 0 ? 'quarantine_recommended_pending_trusted_policy_action'
    : operationalFailures >= 3 ? 'restrict_and_review_recommended'
    : uniqueEvidence.some(item => item.status === 'unknown') ? 'investigate_unknown_outcomes'
    : 'insufficient_evidence';
  const payload = {
    schema: RETIREMENT_SCHEMA,
    toolName,
    recommendation,
    evidence: uniqueEvidence,
    observed: { securityIndicators, operationalFailures, unknownOutcomes:
      uniqueEvidence.filter(item => item.status === 'unknown').length },
    interpretation: {
      receiptHashesAreIntegrityReferencesNotAuthenticityProof: true,
      oneSecurityIndicatorIsNotAnAutomaticRegistryMutation: true,
      missingEvidenceDoesNotMeanSafe: true
    },
    action: {
      registryChanged: false,
      executionBlocked: false,
      policyReviewRequired: recommendation !== 'insufficient_evidence',
      executionAuthority: 'none'
    }
  };
  return deepFreeze({ ...payload, digest: sha(payload) });
}

export function verifyToolRetirementAssessment(assessment) {
  if (!assessment || assessment.schema !== RETIREMENT_SCHEMA ||
      !Array.isArray(assessment.evidence) || assessment.evidence.length > MAX_EVIDENCE ||
      assessment.action?.registryChanged !== false ||
      assessment.action?.executionBlocked !== false ||
      assessment.action?.executionAuthority !== 'none' ||
      assessment.interpretation?.receiptHashesAreIntegrityReferencesNotAuthenticityProof !== true ||
      !/^[a-f0-9]{64}$/.test(assessment.digest ?? '')) return false;
  const { digest, ...payload } = assessment;
  return sha(payload) === digest;
}
