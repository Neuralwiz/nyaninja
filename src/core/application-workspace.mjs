/**
 * Application workspace isolation. Blender writes stay under assets/application/.
 * Engine GLB packaging may also persist hash-checked chunks under assets/construction/.
 * Other project files stay outside this path.
 */
import { isUserProjectWorkspacePath } from '../policy/project-workspace-paths.mjs';

export const APPLICATION_WORKSPACE_PREFIX = 'assets/application/';
export const APPLICATION_PACKAGE_PREFIX = 'assets/construction/';

function isolatedRelativePath(value, prefix) {
  if (typeof value !== 'string' || !value.startsWith(prefix)) return false;
  if (value.includes('..') || value.startsWith('/') || value.includes('\\')) return false;
  return isUserProjectWorkspacePath(value);
}

export function isApplicationWorkspacePath(value) {
  return isolatedRelativePath(value, APPLICATION_WORKSPACE_PREFIX);
}

export function isApplicationPersistPath(value) {
  return isApplicationWorkspacePath(value) || isolatedRelativePath(value, APPLICATION_PACKAGE_PREFIX);
}

export function isolateApplicationWorkspaceFiles(files = []) {
  const accepted = [];
  const rejected = [];
  for (const file of Array.isArray(files) ? files : []) {
    if (!file || typeof file.path !== 'string') continue;
    if (isApplicationPersistPath(file.path)) accepted.push(file);
    else rejected.push(file.path);
  }
  return Object.freeze({
    files: Object.freeze(accepted),
    rejected: Object.freeze(rejected.slice(0, 32)),
    isolated: rejected.length === 0
  });
}
