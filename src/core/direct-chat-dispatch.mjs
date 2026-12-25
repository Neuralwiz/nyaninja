/**
 * Unambiguous authorized reads that the existing Operator can execute without
 * a separate model tool-selection call. Uncertainty returns null so runAgent
 * keeps ownership. This is not a second agent engine.
 */
import { isEngineeringRepairRequest, isWorkspaceMissionWorkRequest } from './source-inspection-intent.mjs';

const MUTATION = /\b(?:fix|repair|implement|build|debug|patch|deploy|write|edit|delete|ändra|skriv|bygg|reparera)\b/i;
const REQUIREMENT_STATUS = /\b(?:mission[_\s-]?requirement[_\s-]?status|requirements?\s+(?:status|proof|overview)|krav(?:status|översikt)|bevisläge|proof state)\b/i;
const WORKSPACE_READ = /\b(?:läs|read|visa|show|open|öppna)\b/i;
const WORKSPACE_PATH = /(?:^|[\s`"'(])((?:src|test|docs|studio|scripts)\/[A-Za-z0-9._/-]+\.[A-Za-z0-9]+|[A-Za-z0-9._-]+\.(?:mjs|js|json|md|html|css|txt))(?:$|[\s`"')])/i;

function available(registry, name) {
  return registry?.get?.(name)?.availability === true;
}

export function resolveNamedWorkspaceRead(message, workspaceFiles = []) {
  const text = String(message ?? '').trim();
  if (!text || text.length > 400 || !WORKSPACE_READ.test(text) || MUTATION.test(text)) return null;
  const match = text.match(WORKSPACE_PATH);
  const path = match?.[1] ?? null;
  if (!path) return null;
  const files = (Array.isArray(workspaceFiles) ? workspaceFiles : [])
    .map(file => typeof file === 'string' ? file : file?.path)
    .filter(value => typeof value === 'string');
  if (!files.includes(path)) return null;
  const mentioned = files.filter(file => text.includes(file));
  if (mentioned.length !== 1 || mentioned[0] !== path) return null;
  return path;
}

export function resolveDirectChatDispatch({
  message = '',
  registry = null,
  workspaceFiles = [],
  continuation = false
} = {}) {
  if (continuation === true) return null;
  const text = String(message ?? '').trim();
  if (!text || text.length > 500 || MUTATION.test(text)) return null;
  if (isEngineeringRepairRequest(text) || isWorkspaceMissionWorkRequest(text)) return null;
  if (REQUIREMENT_STATUS.test(text) && available(registry, 'mission_requirement_status')) {
    return Object.freeze({
      name: 'mission_requirement_status',
      arguments: Object.freeze({}),
      reason: 'UNAMBIGUOUS_REQUIREMENT_STATUS'
    });
  }
  const path = resolveNamedWorkspaceRead(text, workspaceFiles);
  if (path && available(registry, 'workspace_read_file')) {
    return Object.freeze({
      name: 'workspace_read_file',
      arguments: Object.freeze({ path }),
      reason: 'UNAMBIGUOUS_WORKSPACE_FILE'
    });
  }
  return null;
}
