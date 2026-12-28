/**
 * Request-scoped registration gate. ToolRegistry remains authoritative for
 * whatever this request actually binds. Bounded scopes skip unused families
 * so a simple turn does not construct the full execution catalog.
 */
import { composeSourceInspectAllowlist } from '../core/source-inspect-allowlist.mjs';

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
  // Unknown or previously narrowed scopes keep the registered catalog.
  // Only none and explicit source_inspect shrink registration.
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
