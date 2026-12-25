/**
 * Request-scoped registration gate. ToolRegistry remains authoritative for
 * whatever this request actually binds. Bounded scopes skip unused families
 * so a simple turn does not construct the full execution catalog.
 */
import { composeSourceInspectAllowlist } from '../core/source-inspect-allowlist.mjs';

const RESEARCH_CAPABILITIES = new Set(['web.search', 'web.read']);
const COMPACT_CAPABILITIES = new Set([
  'web.read',
  'workspace.read',
  'workspace.history.read',
  'github.repositories.read',
  'mission.plan.commit'
]);

export function chatCapabilityAllowedForScope(tool, toolScope, {
  repositoryKnown = false,
  connectionValidationRequired = true,
  planPersistence = true,
  workspaceRead = false
} = {}) {
  if (!tool || typeof tool.name !== 'string') return false;
  if (toolScope === 'full' || toolScope == null) return true;
  if (toolScope === 'none') return false;
  if (tool.name === 'update_plan') return toolScope !== 'none';
  if (toolScope === 'source_inspect') {
    return composeSourceInspectAllowlist({
      repositoryKnown,
      connectionValidationRequired,
      planPersistence,
      workspaceRead
    }).includes(tool.name);
  }
  const capabilities = Array.isArray(tool.capabilities) ? tool.capabilities : [];
  if (!capabilities.length) return false;
  if (toolScope === 'research') return capabilities.every(capability => RESEARCH_CAPABILITIES.has(capability));
  if (toolScope === 'compact') return capabilities.every(capability => COMPACT_CAPABILITIES.has(capability));
  return true;
}

export function bindScopedToolRegistry(registry, toolScope, options = {}) {
  if (!registry || typeof registry.register !== 'function') throw new Error('TOOL_REGISTRY_REQUIRED');
  const register = registry.register.bind(registry);
  registry.register = tool => {
    if (!chatCapabilityAllowedForScope(tool, toolScope, options)) return registry;
    return register(tool);
  };
  return registry;
}
