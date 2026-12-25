/**
 * Declared output capture bound to one terminal execution. Collection happens
 * before workspace export or snapshot. Terminal stdout is not an artifact
 * transport. This is not a second artifact store.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

export const DECLARED_OUTPUT_CAPTURE_SCHEMA = 'nyaninja/declared-output-capture/v1';
const SHA256 = /^[a-f0-9]{64}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function contentTypeFor(path) {
  if (typeof path !== 'string') return 'application/octet-stream';
  if (path.endsWith('.png')) return 'image/png';
  if (path.endsWith('.json')) return 'application/json';
  if (path.endsWith('.b64')) return 'text/plain';
  if (path.endsWith('.glb')) return 'model/gltf-binary';
  if (path.endsWith('.patch') || path.endsWith('.diff') || path.endsWith('.txt') || path.endsWith('.mjs') || path.endsWith('.md')) {
    return 'text/plain';
  }
  return 'application/octet-stream';
}

function decodeBase64(value) {
  if (typeof value !== 'string' || !value) return null;
  const bytes = Buffer.from(value, 'base64');
  if (!bytes.length || bytes.toString('base64') !== value) return null;
  return bytes;
}

export function composeDeclaredOutputCapture({
  paths = [],
  files = [],
  captureError = null,
  executionIdentity = null
} = {}) {
  const declared = Array.isArray(paths) ? paths.filter(path => typeof path === 'string') : [];
  const captured = [];
  for (const file of Array.isArray(files) ? files : []) {
    if (!isRecord(file) || typeof file.path !== 'string' || !SHA256.test(file.sha256 ?? '')) continue;
    const bytes = decodeBase64(file.contentBase64);
    const size = Number.isSafeInteger(file.size) ? file.size : bytes?.length ?? null;
    const complete = Boolean(bytes && size === bytes.length &&
      createHash('sha256').update(bytes).digest('hex') === file.sha256);
    captured.push(Object.freeze({
      path: file.path,
      size,
      sha256: file.sha256,
      contentType: contentTypeFor(file.path),
      complete
    }));
  }
  const missing = declared.filter(path => !captured.some(file => file.path === path && file.complete === true));
  const body = {
    schema: DECLARED_OUTPUT_CAPTURE_SCHEMA,
    declaredPaths: declared,
    files: captured,
    complete: captureError == null && missing.length === 0 && declared.length > 0 && captured.length === declared.length,
    captureError: typeof captureError === 'string' ? captureError.slice(0, 80) : null,
    missingPaths: missing,
    executionDigest: SHA256.test(executionIdentity?.digest ?? '') ? executionIdentity.digest : null
  };
  return Object.freeze({
    ...body,
    digest: createHash('sha256').update(canonicalJson(body)).digest('hex')
  });
}

export function verifyDeclaredOutputCapture(manifest, { requiredPaths = [] } = {}) {
  if (!isRecord(manifest) || manifest.schema !== DECLARED_OUTPUT_CAPTURE_SCHEMA) {
    return Object.freeze({ ok: false, reason: 'DECLARED_OUTPUT_MANIFEST_INVALID' });
  }
  if (manifest.complete !== true) {
    return Object.freeze({
      ok: false,
      reason: manifest.captureError === 'CONTAINER_FILE_NOT_FOUND' ? 'DECLARED_OUTPUT_MISSING' : 'DECLARED_OUTPUT_INCOMPLETE'
    });
  }
  for (const path of requiredPaths) {
    const file = (manifest.files ?? []).find(item => item.path === path);
    if (!file || file.complete !== true || !SHA256.test(file.sha256 ?? '') || !Number.isSafeInteger(file.size) || file.size < 1) {
      return Object.freeze({ ok: false, reason: 'DECLARED_OUTPUT_FILE_INVALID' });
    }
  }
  return Object.freeze({ ok: true, reason: null, digest: manifest.digest });
}
