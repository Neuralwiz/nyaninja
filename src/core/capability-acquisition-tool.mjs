import { acquireMissionCapability, identifyMissingCapability, revokeMissionCapability } from './capability-acquisition.mjs';

export function createCapabilityAcquisitionTool({
  registry, getJournal, getSkills = async () => [], authorize = async () => ({ allowed: false, reason: 'AUTHORIZATION_REQUIRED' }),
  evaluateCandidate = null, readSourceFile = null
} = {}) {
  if (!registry || typeof registry.get !== 'function') throw new Error('CAPABILITY_ACQUISITION_REGISTRY_REQUIRED');
  if (typeof getJournal !== 'function') throw new Error('CAPABILITY_ACQUISITION_JOURNAL_REQUIRED');
  return {
    name: 'capability_acquire',
    description: 'Acquire or reuse one bounded Mission capability. Search registered tools and skills first. Construct a laboratory candidate only when reuse is unavailable. Independent verification is required before ToolRegistry registration. Does not expand permissions, read secrets, change security policy or promote production.',
    risk: 'read',
    version: '1.0.0',
    capabilities: ['workspace.read'],
    effects: ['workspace.read'],
    inputSchema: {
      type: 'object',
      properties: {
        requiredName: { type: 'string', minLength: 2, maxLength: 64 },
        sourceRevision: { type: 'string', minLength: 1, maxLength: 128 },
        expectedRevision: { type: 'string', minLength: 1, maxLength: 128 },
        remainingCostUnits: { type: 'integer', minimum: 0, maximum: 1000 }
      },
      required: ['requiredName', 'sourceRevision'],
      additionalProperties: false
    },
    execute: async input => acquireMissionCapability({
      requiredName: input.requiredName,
      registry,
      journal: getJournal(),
      skills: await getSkills(),
      sourceRevision: input.sourceRevision,
      expectedRevision: input.expectedRevision ?? input.sourceRevision,
      budget: { maxCostUnits: 8, remainingCostUnits: input.remainingCostUnits ?? 8 },
      authorize,
      ...(evaluateCandidate ? { evaluateCandidate } : {}),
      ...(readSourceFile ? { readSourceFile } : {})
    })
  };
}

export function createCapabilityRevocationTool({ registry } = {}) {
  if (!registry) throw new Error('CAPABILITY_ACQUISITION_REGISTRY_REQUIRED');
  return {
    name: 'capability_revoke',
    description: 'Revoke a previously acquired capability on the existing ToolRegistry. Later calls fail closed.',
    risk: 'write',
    version: '1.0.0',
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
      return revokeMissionCapability({ registry, acquired, reason });
    }
  };
}

export { identifyMissingCapability };
