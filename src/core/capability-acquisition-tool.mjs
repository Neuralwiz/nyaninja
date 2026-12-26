import {
  acquireMissionCapability, identifyMissingCapability, remainingCapabilityCostUnits, revokeAdmittedCapability
} from './capability-acquisition.mjs';
import { createCapabilityRequirement } from './capability-requirement.mjs';

export function createCapabilityAcquisitionTool({
  registry, getJournal, getSkills = async () => [], authorize = async () => ({ allowed: false, reason: 'AUTHORIZATION_REQUIRED' }),
  evaluateCandidate = null, readSourceFile = null, packageStore = null, getProjectId = () => null,
  getMissionId = () => null, getAuthoritativeRevision = async () => null, getEnvironmentDigest = async () => null,
  persistExperience = null, reserveBudget = null, settleBudget = null, getPriorReceipts = () => [],
  requireCompleteAccounting = false
} = {}) {
  if (!registry || typeof registry.get !== 'function') throw new Error('CAPABILITY_ACQUISITION_REGISTRY_REQUIRED');
  if (typeof getJournal !== 'function') throw new Error('CAPABILITY_ACQUISITION_JOURNAL_REQUIRED');
  return {
    name: 'capability_acquire',
    description: 'Acquire or reuse one bounded Mission capability. Search registered tools, verified executable packages and reference skills first. Represent the need as required functionality when a tool name is unknown. Construct a laboratory candidate only when reuse is unavailable. Independent verification is required before ToolRegistry registration. Does not expand permissions, read secrets, change security policy or promote production.',
    risk: 'read',
    version: '1.1.0',
    capabilities: ['workspace.read'],
    effects: ['workspace.read'],
    inputSchema: {
      type: 'object',
      properties: {
        requiredName: { type: 'string', minLength: 2, maxLength: 64 },
        sourceRevision: { type: 'string', minLength: 1, maxLength: 128 },
        expectedRevision: { type: 'string', minLength: 1, maxLength: 128 },
        requirementId: { type: 'string', minLength: 2, maxLength: 80 },
        desiredEffects: { type: 'array', items: { type: 'string' }, maxItems: 12 },
        domain: { type: 'string', maxLength: 80 },
        observations: { type: 'array', maxItems: 8 },
        holdouts: { type: 'array', maxItems: 8 }
      },
      required: ['sourceRevision'],
      additionalProperties: false
    },
    execute: async input => {
      if (!input.requiredName && !input.requirementId && !(Array.isArray(input.desiredEffects) && input.desiredEffects.length)) {
        return { status: 'failed', reason: 'CAPABILITY_REQUIREMENT_INVALID', grantsPermission: false };
      }
      const journal = getJournal();
      const missionId = getMissionId() ?? journal?.missionId ?? null;
      const priorReceipts = typeof getPriorReceipts === 'function' ? await getPriorReceipts() : [];
      const accountingUnavailable = requireCompleteAccounting === true && !Array.isArray(priorReceipts);
      const authoritativeRevision = await getAuthoritativeRevision();
      const requirement = (input.requirementId || input.desiredEffects)
        ? createCapabilityRequirement({
          requirementId: input.requirementId,
          requiredName: input.requiredName,
          desiredEffects: input.desiredEffects,
          domain: input.domain
        })
        : null;
      return acquireMissionCapability({
        requiredName: input.requiredName ?? null,
        requirement,
        registry,
        journal,
        skills: await getSkills(),
        sourceRevision: input.sourceRevision,
        expectedRevision: input.expectedRevision ?? authoritativeRevision ?? input.sourceRevision,
        authoritativeRevision,
        budget: {
          maxCostUnits: 8,
          remainingCostUnits: accountingUnavailable ? 0 : remainingCapabilityCostUnits({
            journal,
            priorReceipts: Array.isArray(priorReceipts) ? priorReceipts : [],
            missionId
          })
        },
        authorize,
        projectId: getProjectId() ?? journal?.projectId ?? null,
        missionId,
        packageStore,
        observations: input.observations ?? [],
        holdouts: input.holdouts ?? [],
        persistExperience,
        priorReceipts: Array.isArray(priorReceipts) ? priorReceipts : [],
        reserveBudget,
        settleBudget,
        environmentGenomeDigest: await getEnvironmentDigest(),
        ...(evaluateCandidate ? { evaluateCandidate } : {}),
        ...(readSourceFile ? { readSourceFile } : {})
      });
    }
  };
}

export function createCapabilityRevocationTool({ registry, packageStore = null, getProjectId = () => null } = {}) {
  if (!registry) throw new Error('CAPABILITY_ACQUISITION_REGISTRY_REQUIRED');
  return {
    name: 'capability_revoke',
    description: 'Revoke a previously acquired capability on the existing ToolRegistry. Later calls fail closed.',
    risk: 'write',
    version: '1.1.0',
    capabilities: ['workspace.read'],
    effects: [],
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 2, maxLength: 64 },
        acquired: { type: 'object' },
        reason: { type: 'string', maxLength: 120 }
      },
      required: ['name', 'acquired'],
      additionalProperties: false
    },
    execute: async ({ name, acquired, reason = 'revoked' }) => {
      if (acquired?.name !== name) return { status: 'failed', reason: 'ACQUIRED_CAPABILITY_NAME_MISMATCH' };
      return revokeAdmittedCapability({
        registry, name, acquired, reason, packageStore, projectId: getProjectId()
      });
    }
  };
}

export { identifyMissingCapability };
