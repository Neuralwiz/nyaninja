/**
 * Explicit read-only allowlist for source inspection.
 * Enforcement belongs at tool dispatch, not in prompt text.
 */

export const SOURCE_INSPECT_CORE_TOOLS = Object.freeze([
  'github_diagnose_source',
  'github_inspect_public_source',
  'github_inspect_source',
  'github_connection_check'
]);

export const SOURCE_INSPECT_IDENTITY_TOOLS = Object.freeze([
  'github_list_repositories'
]);

export const SOURCE_INSPECT_PLAN_TOOLS = Object.freeze([
  'update_plan'
]);

export const SOURCE_INSPECT_DENIED_TOOLS = Object.freeze([
  'github_writeback_prepare',
  'github_writeback_publish',
  'github_writeback_verify',
  'github_snapshot_repository',
  'github_materialize_workspace',
  'github_list_snapshots',
  'product_source_checkout',
  'product_source_save_patch',
  'mission_commit_plan',
  'workspace_write_file',
  'workspace_apply_edits',
  'workspace_delete_file',
  'workspace_append_file',
  'workspace_restore_file',
  'terminal_exec',
  'application_discover',
  'application_observe',
  'application_invoke',
  'application_visual_observe',
  'application_mcp_inspect',
  'project_build',
  'laboratory_world',
  'laboratory_wake',
  'laboratory_verify',
  'laboratory_repository',
  'laboratory_tree_inspect',
  'capability_acquire',
  'capability_revoke'
]);

export const SOURCE_INSPECT_WORKSPACE_READ_TOOLS = Object.freeze([
  'workspace_read_file',
  'workspace_search',
  'workspace_list_files',
  'mission_read_diagnostics'
]);

export function composeSourceInspectAllowlist({
  repositoryKnown = false,
  connectionValidationRequired = true,
  planPersistence = true,
  workspaceRead = false
} = {}) {
  const names = [...SOURCE_INSPECT_CORE_TOOLS];
  if (connectionValidationRequired !== true) {
    const index = names.indexOf('github_connection_check');
    if (index >= 0) names.splice(index, 1);
  }
  if (repositoryKnown !== true) names.push(...SOURCE_INSPECT_IDENTITY_TOOLS);
  if (workspaceRead === true) names.push(...SOURCE_INSPECT_WORKSPACE_READ_TOOLS);
  if (planPersistence === true) names.push(...SOURCE_INSPECT_PLAN_TOOLS);
  return Object.freeze([...new Set(names)]);
}

export function isSourceInspectToolAllowed(toolName, allowlist) {
  const name = String(toolName ?? '');
  if (!name) return false;
  if (SOURCE_INSPECT_DENIED_TOOLS.includes(name)) return false;
  return Array.isArray(allowlist) && allowlist.includes(name);
}

export function sourceInspectCapabilities({ connectionValidationRequired = true } = {}) {
  return Object.freeze([
    'github.repositories.read',
    ...(connectionValidationRequired === true ? ['github.connection.read'] : [])
  ]);
}
