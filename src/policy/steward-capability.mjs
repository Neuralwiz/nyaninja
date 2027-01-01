/**
 * Steward execution is a permission-layer capability, not a prompt.
 * It may observe and run already-authorized Mission work. It cannot change
 * autonomy policy, verification rules, credentials, or grant itself authority.
 */

const FORBIDDEN_ACTIONS = Object.freeze([
  'autonomy.policy.write',
  'verification.rules.write',
  'credentials.read',
  'credentials.write',
  'secrets.read',
  'secrets.write',
  'github.webhook.secret',
  'owner.permit.approve'
]);

const FORBIDDEN_TOOL_NAMES = Object.freeze([
  'project_secret_put',
  'project_secret_get',
  'github_writeback_publish',
  'cloudflare_ops',
  'verification_rules_write',
  'mission_verification_rules_write'
]);

const STEWARD_READ_CAPABILITIES = Object.freeze([
  'workspace.read',
  'mission.workspace.list',
  'mission.repository.observe',
  'github.repositories.read',
  'mission.verify'
]);

export const STEWARD_CAPABILITY_SCHEMA = 'nyaninja/steward-capability/v1';

export function stewardForbiddenActions() {
  return FORBIDDEN_ACTIONS;
}

export function assertStewardAction(action) {
  if (typeof action !== 'string' || !action.trim()) {
    throw new Error('STEWARD_ACTION_INVALID');
  }
  if (FORBIDDEN_ACTIONS.includes(action) || action.startsWith('credentials.') ||
      action.startsWith('secrets.') || action.startsWith('autonomy.policy.') ||
      action === 'verification.rules' || action.startsWith('verification.rules.')) {
    throw new Error('STEWARD_ACTION_FORBIDDEN');
  }
  return { allowed: true, schema: STEWARD_CAPABILITY_SCHEMA, action };
}

export function authorizeStewardTool({ tool, autonomyLevel = 0 } = {}) {
  if (!tool || typeof tool.name !== 'string') {
    return { allowed: false, approved: false, reason: 'STEWARD_TOOL_INVALID' };
  }
  if (FORBIDDEN_TOOL_NAMES.includes(tool.name)) {
    return { allowed: false, approved: false, reason: 'STEWARD_TOOL_FORBIDDEN' };
  }
  const capabilities = Array.isArray(tool.capabilities) ? tool.capabilities : [];
  if (capabilities.some(capability =>
    typeof capability === 'string' && (
      capability.startsWith('credentials.') || capability.startsWith('secrets.') ||
      capability.startsWith('autonomy.') ||
      capability === 'verification.rules' || capability.startsWith('verification.rules.') ||
      capability.startsWith('budget.') || capability.startsWith('deployment.') ||
      capability.includes('writeback.publish')
    ))) {
    return { allowed: false, approved: false, reason: 'STEWARD_CAPABILITY_FORBIDDEN' };
  }
  // Permit the registered, bounded Laboratory inspection,
  // not arbitrary process execution.
  if (tool.name === 'mission_laboratory_inspect' &&
      tool.version === '1.0.0' &&
      tool.risk === 'read' &&
      capabilities.length === 2 &&
      capabilities.includes('process.execute') &&
      capabilities.includes('workspace.read') &&
      tool.approvalPolicy !== 'always') {
    return { allowed: true, approved: true };
  }

  if (tool.risk === 'read' && capabilities.every(capability => STEWARD_READ_CAPABILITIES.includes(capability))) {
    return { allowed: true, approved: true };
  }
  if (tool.risk === 'write' && Number.isSafeInteger(autonomyLevel) && autonomyLevel >= 2) {
    if (tool.approvalPolicy === 'always' || tool.effects?.includes('network.write')) {
      return { allowed: false, approved: false, reason: 'OWNER_APPROVAL_REQUIRED' };
    }
    return { allowed: true, approved: true };
  }
  return { allowed: false, approved: false, reason: 'STEWARD_AUTONOMY_LEVEL_DENIED' };
}

export function assertOwnerAutonomyMutation({ actor } = {}) {
  if (actor !== 'owner') throw new Error('AUTONOMY_POLICY_OWNER_REQUIRED');
  return { allowed: true };
}
