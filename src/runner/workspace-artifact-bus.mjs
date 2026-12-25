/**
 * Shared binary-safe artifact bus between Browser Run and the Linux computer.
 * Files live under /workspace/.artifacts so terminal tools can read them without
 * entering the UTF-8 project workspace export.
 */

export const ARTIFACT_DIR = '/workspace/.artifacts';
export const ARTIFACT_RELATIVE_DIR = '.artifacts';
export const LEGACY_DOWNLOAD_DIR = '/root/downloads';
export const BROWSER_DIAGNOSTICS_FILE = 'browser-diagnostics.json';
export const BROWSER_DIAGNOSTICS_PATH = ARTIFACT_DIR + '/' + BROWSER_DIAGNOSTICS_FILE;
export const MAX_TRACKED_ARTIFACTS = 40;

const WRITE_PATH = /^\/(?:workspace\/\.artifacts|root\/downloads|tmp)\/[^\0]{1,300}$/;
const READ_PATH = /^\/(?:workspace|root\/downloads|tmp)\/[^\0]{1,300}$/;

export function isContainerWritePath(value) {
  return typeof value === 'string' && WRITE_PATH.test(value) && !value.split('/').includes('..');
}

export function isContainerReadPath(value) {
  return typeof value === 'string' && READ_PATH.test(value) && !value.split('/').includes('..');
}

export function isArtifactContainerPath(value) {
  return typeof value === 'string' && (value === ARTIFACT_DIR || value.startsWith(ARTIFACT_DIR + '/')) &&
    !value.split('/').includes('..');
}

export function isArtifactWorkspaceRelativePath(value) {
  return typeof value === 'string' && (value === ARTIFACT_RELATIVE_DIR || value.startsWith(ARTIFACT_RELATIVE_DIR + '/'));
}

/** Plain file name for the artifact bus: no directories, no hidden names, bounded. */
export function artifactFileName(value) {
  const name = String(value ?? '').split(/[\\/]/).pop().replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(0, 100);
  return name || 'artifact';
}

export function artifactFilePath(name) {
  return ARTIFACT_DIR + '/' + artifactFileName(name);
}

export function summarizeSavedArtifact(saved, extra = {}) {
  if (!saved || typeof saved !== 'object') return null;
  return {
    path: typeof saved.path === 'string' ? saved.path : null,
    size: Number.isSafeInteger(saved.size) ? saved.size : null,
    sha256: typeof saved.sha256 === 'string' ? saved.sha256 : null,
    ...extra
  };
}
