import { createHash } from 'node:crypto';

const SHA256 = /^[a-f0-9]{64}$/;
const MAX_PNG_BYTES = 180_000;
const MAX_ENCODED_BYTES = 262_144;

function fail(reason) {
  return { status: 'failed', reason };
}

function decodeBase64(value) {
  if (typeof value !== 'string' || !value || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const bytes = Buffer.from(value, 'base64');
  if (!bytes.length || bytes.toString('base64') !== value) return null;
  return bytes;
}

// The preview files are authoritative. Terminal stdout is not, because Blender
// appends a quit trailer and the shared redactor can rewrite long path tokens.
export function acceptGlbPreviewDelivery({ candidateSha256, manifestFile, encodedFile }) {
  if (!SHA256.test(candidateSha256 ?? '')) return fail('GLB_PREVIEW_INPUT_INVALID');
  if (!manifestFile || typeof manifestFile.contentBase64 !== 'string' || !SHA256.test(manifestFile.sha256 ?? '')) {
    return fail('GLB_PREVIEW_MANIFEST_MISSING');
  }
  if (!encodedFile || typeof encodedFile.contentBase64 !== 'string' || !SHA256.test(encodedFile.sha256 ?? '')) {
    return fail('GLB_PREVIEW_FILE_MISSING');
  }
  const manifestBytes = decodeBase64(manifestFile.contentBase64);
  const encodedBytes = decodeBase64(encodedFile.contentBase64);
  if (!manifestBytes || createHash('sha256').update(manifestBytes).digest('hex') !== manifestFile.sha256) {
    return fail('GLB_PREVIEW_MANIFEST_MISSING');
  }
  if (!encodedBytes || encodedBytes.length > MAX_ENCODED_BYTES ||
      createHash('sha256').update(encodedBytes).digest('hex') !== encodedFile.sha256) {
    return fail('GLB_PREVIEW_FILE_MISSING');
  }
  let manifest;
  try { manifest = JSON.parse(manifestBytes.toString('utf8')); }
  catch { return fail('GLB_PREVIEW_OUTPUT_INVALID'); }
  if (!manifest || manifest.schema !== 'nyaninja/glb-preview/v1' || manifest.glbSha256 !== candidateSha256 ||
      typeof manifest.imageSha256 !== 'string' || !SHA256.test(manifest.imageSha256) ||
      manifest.sourceSha256 !== encodedFile.sha256) {
    return fail('GLB_PREVIEW_OUTPUT_INVALID');
  }
  const encodedText = encodedBytes.toString('utf8').trim();
  const imageBytes = decodeBase64(encodedText);
  if (!imageBytes || imageBytes.length < 32 || imageBytes.length > MAX_PNG_BYTES ||
      createHash('sha256').update(imageBytes).digest('hex') !== manifest.imageSha256 ||
      !imageBytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return fail('GLB_PREVIEW_OUTPUT_INVALID');
  }
  return {
    status: 'rendered',
    imageBase64: encodedText,
    imageSha256: manifest.imageSha256,
    frame: manifest.frame,
    camera: manifest.camera,
    renderEngine: manifest.renderEngine,
    blenderVersion: manifest.blenderVersion,
    width: manifest.width,
    height: manifest.height
  };
}
