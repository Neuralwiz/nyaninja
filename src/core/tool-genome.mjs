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
    outputSchemaDigest: tool.outputSchema ? sha(tool.outputSchema) : null,
    approvalPolicy: tool.approvalPolicy ?? (tool.risk === 'external' ? 'always' : 'policy'),
    idempotency: tool.idempotency ?? 'required',
    timeoutMs: Number.isInteger(tool.timeoutMs) ? tool.timeoutMs : null,
    pauseRunBudget: tool.pauseRunBudget === true,
    reconciliationAvailable: typeof tool.reconcile === 'function',
    concurrency: tool.concurrency ?? 'serial'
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
  if (byName.has(proposedName)) throw new Error('TOOL_COMPOSITION_NAME_COLLISION');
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
      outputSchemaDigest: tool.outputSchemaDigest,
      approvalPolicy: tool.approvalPolicy, idempotency: tool.idempotency,
      timeoutMs: tool.timeoutMs, pauseRunBudget: tool.pauseRunBudget,
      reconciliationAvailable: tool.reconciliationAvailable, concurrency: tool.concurrency
    })),
    minimumInheritedRisk: maximumRisk === 2 ? 'external' : maximumRisk === 1 ? 'write' : 'read',
    proposedRiskClassification: 'pending_independent_effect_analysis',
    preflight: {
      warnings: uniqueSorted([
        ...(selected.some(tool => tool.risk === 'external') ? ['external_source_requires_explicit_owner_approval'] : []),
        ...(selected.some(tool => tool.effects.some(effect => ['network.write', 'workspace.delete', 'project.asset.delete'].includes(effect))) ? ['high_impact_effect_requires_adversarial_review'] : []),
        ...(selected.some(tool => !tool.outputSchemaDigest) ? ['source_output_contract_missing'] : []),
        ...(selected.some(tool => tool.timeoutMs === null) ? ['source_timeout_unbounded_or_unspecified'] : []),
        ...(selected.some(tool => tool.idempotency === 'per_call' && !tool.reconciliationAvailable) ? ['per_call_side_effect_without_reconciliation'] : []),
        ...(expectedCapabilities.some(capability => !selected.some(tool => tool.capabilities.includes(capability))) ? ['new_capability_requires_new_implementation'] : []),
        ...(expectedEffects.some(effect => !selected.some(tool => tool.effects.includes(effect))) ? ['new_effect_requires_new_implementation_and_policy_review'] : []),
        ...(selected.length > 4 ? ['composition_complexity_review_required'] : [])
      ]),
      sourceTimeoutBudgetMs: selected.every(tool => Number.isInteger(tool.timeoutMs))
        ? selected.reduce((sum, tool) => sum + tool.timeoutMs, 0) : null,
      defaultExecutionMode: 'serial_until_independently_proven_safe',
      approvalRequired: selected.some(tool => tool.risk === 'external' || tool.approvalPolicy === 'always' ||
        tool.effects.some(effect => ['network.write', 'workspace.delete', 'project.asset.delete'].includes(effect)))
    },
    rationale: rationale.trim(),
    counterHypothesis: counterHypothesis.trim() || null,
    requiredChecks: [
      'candidate_implementation_isolated_from_production',
      'input_and_output_contracts_are_explicit',
      'composition_graph_is_acyclic_and_depth_bounded',
      'timeout_budget_cancellation_and_unknown_outcomes_are_reconciled',
      'per_call_side_effects_have_reconciliation_or_explicit_owner_handling',
      'side_effects_are_isolated_and_independently_classified',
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
    ['failed', 'blocked', 'unknown', 'not_run', 'in_progress'].includes(item.status));
  const uniqueEvidence = [...new Map(accepted.map(item => [item.receiptHash, {
    receiptHash: item.receiptHash, kind: item.kind, status: item.status
  }])).values()];
  const securityIndicators = uniqueEvidence.filter(item => item.kind === 'security' &&
    ['failed', 'blocked'].includes(item.status)).length;
  const operationalFailures = uniqueEvidence.filter(item => item.kind === 'tool' && item.status === 'failed').length;
  const policyBlocks = uniqueEvidence.filter(item => item.kind === 'tool' && item.status === 'blocked').length;
  const recommendation = securityIndicators > 0 ? 'quarantine_recommended_pending_trusted_policy_action'
    : operationalFailures >= 3 ? 'restrict_and_review_recommended'
    : uniqueEvidence.some(item => ['unknown', 'not_run', 'in_progress'].includes(item.status)) ? 'investigate_unknown_outcomes'
    : policyBlocks > 0 ? 'investigate_policy_blocks'
    : 'insufficient_evidence';
  const payload = {
    schema: RETIREMENT_SCHEMA,
    toolName,
    recommendation,
    evidence: uniqueEvidence,
    observed: { securityIndicators, operationalFailures, policyBlocks, unknownOutcomes:
      uniqueEvidence.filter(item => ['unknown', 'not_run', 'in_progress'].includes(item.status)).length },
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

const SNAPSHOT_SCHEMA = 'nyaninja/tool-genome-snapshot/v1';
const REGISTRY_PROPOSAL_SCHEMA = 'nyaninja/tool-composition-from-registry/v1';

/** Read-only snapshot of the real trusted registry; executable functions never leave it. */
export function buildToolGenomeSnapshot({ registry } = {}) {
  if (typeof registry?.names !== 'function' || typeof registry?.get !== 'function') {
    throw new Error('TOOL_GENOME_REGISTRY_UNAVAILABLE');
  }
  const names = registry.names().slice().sort();
  if (names.length > 64) throw new Error('TOOL_GENOME_REGISTRY_TOO_LARGE');
  const activeTools = [];
  const inactiveTools = [];
  for (const name of names) {
    const tool = registry.get(name);
    if (!tool || tool.name !== name || typeof tool.availability !== 'boolean') {
      throw new Error('TOOL_GENOME_REGISTRY_INCONSISTENT');
    }
    if (tool.availability) activeTools.push(normalizeTool(tool));
    else inactiveTools.push({ name, version: String(tool.version ?? 'unknown'), availability: false });
  }
  const payload = {
    schema: SNAPSHOT_SCHEMA,
    activeTools,
    inactiveTools,
    coverage: { registered: names.length, active: activeTools.length, inactive: inactiveTools.length, truncated: false },
    boundary: { readOnlySnapshot: true, executableFunctionsIncluded: false,
      registryChanged: false, executionAuthority: 'none' }
  };
  return deepFreeze({ ...payload, digest: sha(payload) });
}

export function verifyToolGenomeSnapshot(snapshot) {
  if (!snapshot || snapshot.schema !== SNAPSHOT_SCHEMA ||
      !Array.isArray(snapshot.activeTools) || snapshot.activeTools.length > 64 ||
      !Array.isArray(snapshot.inactiveTools) || snapshot.inactiveTools.length > 64 ||
      snapshot.coverage?.truncated !== false ||
      snapshot.boundary?.readOnlySnapshot !== true ||
      snapshot.boundary?.executableFunctionsIncluded !== false ||
      snapshot.boundary?.registryChanged !== false ||
      snapshot.boundary?.executionAuthority !== 'none' ||
      !HASH.test(snapshot.digest ?? '')) return false;
  const { digest, ...payload } = snapshot;
  return sha(payload) === digest;
}

/** Compose a proposal from the actual active registry, without copying executable code. */
export function proposeToolCompositionFromRegistry({ registry, ...proposalInput } = {}) {
  if (typeof registry?.get !== 'function') throw new Error('TOOL_GENOME_REGISTRY_UNAVAILABLE');
  if (registry.get(proposalInput.proposedName)) throw new Error('TOOL_COMPOSITION_NAME_COLLISION');
  const snapshot = buildToolGenomeSnapshot({ registry });
  const proposal = createToolCompositionProposal({ tools: snapshot.activeTools, ...proposalInput });
  const payload = {
    schema: REGISTRY_PROPOSAL_SCHEMA,
    genomeDigest: snapshot.digest,
    proposal,
    authority: { executable: false, registered: false, executionAuthority: 'none' }
  };
  return deepFreeze({ ...payload, digest: sha(payload) });
}

export function verifyRegistryCompositionProposal(result) {
  if (!result || result.schema !== REGISTRY_PROPOSAL_SCHEMA ||
      !verifyToolCompositionProposal(result.proposal) ||
      !HASH.test(result.genomeDigest ?? '') ||
      result.authority?.executable !== false ||
      result.authority?.registered !== false ||
      result.authority?.executionAuthority !== 'none' ||
      !HASH.test(result.digest ?? '')) return false;
  const { digest, ...payload } = result;
  return sha(payload) === digest;
}

const SECURITY_TOOL_EVENTS = new Set([
  'tool.security_violation',
  'tool.integrity_violation',
  'tool.unauthorized_effect',
  'tool.capability_escalation',
  'tool.policy_bypass_detected'
]);

/** Derive a retirement assessment only from the existing trusted append-only journal. */
export function assessToolRetirementFromJournal({ journal, toolName } = {}) {
  if (!NAME.test(toolName ?? '') || !Array.isArray(journal?.entries)) {
    throw new Error('TOOL_RETIREMENT_JOURNAL_INPUT_INVALID');
  }
  const evidence = journal.entries.filter(entry => {
    if (!HASH.test(entry?.hash ?? '')) return false;
    if (entry.kind === 'tool') return entry.name === toolName &&
      ['failed', 'blocked', 'unknown', 'not_run', 'in_progress'].includes(entry.status);
    return entry.kind === 'security' && SECURITY_TOOL_EVENTS.has(entry.name) &&
      entry.input?.toolName === toolName && ['failed', 'blocked', 'unknown'].includes(entry.status);
  }).slice(-MAX_EVIDENCE).map(entry => ({
    toolName, kind: entry.kind, status: entry.status, receiptHash: entry.hash
  }));
  return assessToolRetirement({ toolName, evidence });
}
