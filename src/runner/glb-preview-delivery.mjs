import { createHash } from 'node:crypto';

const SHA256 = /^[a-f0-9]{64}$/;
const MAX_PNG_BYTES = 180_000;
const MAX_ENCODED_BYTES = 262_144;
const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function fail(reason) {
  return { status: 'failed', reason };
}

function decodeBase64(value) {
  if (typeof value !== 'string' || !value || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const bytes = Buffer.from(value, 'base64');
  if (!bytes.length || bytes.toString('base64') !== value) return null;
  return bytes;
}

function verifiedFile(file, maxBytes) {
  if (!file || typeof file.contentBase64 !== 'string' || !SHA256.test(file.sha256 ?? '')) return null;
  const bytes = decodeBase64(file.contentBase64);
  if (!bytes || bytes.length > maxBytes) return null;
  if (Number.isSafeInteger(file.size) && file.size !== bytes.length) return null;
  if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) return null;
  return bytes;
}

function pngResult(manifest, imageBytes) {
  if (!imageBytes || imageBytes.length < 32 || imageBytes.length > MAX_PNG_BYTES ||
      createHash('sha256').update(imageBytes).digest('hex') !== manifest.imageSha256 ||
      !imageBytes.subarray(0, 8).equals(PNG_MAGIC)) {
    return fail('GLB_PREVIEW_OUTPUT_INVALID');
  }
  return {
    status: 'rendered',
    imageBase64: imageBytes.toString('base64'),
    imageSha256: manifest.imageSha256,
    imageBytes: imageBytes.length,
    contentType: 'image/png',
    frame: manifest.frame,
    camera: manifest.camera,
    renderEngine: manifest.renderEngine,
    blenderVersion: manifest.blenderVersion,
    width: manifest.width,
    height: manifest.height
  };
}

// The preview files are authoritative. Terminal stdout is not, because Blender
// appends a quit trailer and the shared redactor can rewrite long path tokens.
// PNG bytes captured from the same execution are preferred. The legacy .b64
// file remains readable so an older container can still deliver.
export function acceptGlbPreviewDelivery({ candidateSha256, manifestFile, imageFile = null, encodedFile = null }) {
  if (!SHA256.test(candidateSha256 ?? '')) return fail('GLB_PREVIEW_INPUT_INVALID');
  const manifestBytes = verifiedFile(manifestFile, MAX_ENCODED_BYTES);
  if (!manifestBytes) return fail(manifestFile ? 'GLB_PREVIEW_MANIFEST_MISSING' : 'GLB_PREVIEW_MANIFEST_MISSING');
  let manifest;
  try { manifest = JSON.parse(manifestBytes.toString('utf8')); }
  catch { return fail('GLB_PREVIEW_OUTPUT_INVALID'); }
  if (!manifest || manifest.schema !== 'nyaninja/glb-preview/v1' || manifest.glbSha256 !== candidateSha256 ||
      typeof manifest.imageSha256 !== 'string' || !SHA256.test(manifest.imageSha256)) {
    return fail('GLB_PREVIEW_OUTPUT_INVALID');
  }
  if (imageFile) {
    const imageBytes = verifiedFile(imageFile, MAX_PNG_BYTES);
    if (!imageBytes) return fail(imageFile ? 'GLB_PREVIEW_FILE_MISSING' : 'GLB_PREVIEW_FILE_MISSING');
    if (manifest.sourceSha256 !== imageFile.sha256 && manifest.imageSha256 !== imageFile.sha256) {
      return fail('GLB_PREVIEW_OUTPUT_INVALID');
    }
    if (Number.isSafeInteger(manifest.imageBytes) && manifest.imageBytes !== imageBytes.length) {
      return fail('GLB_PREVIEW_TRANSFER_INCOMPLETE');
    }
    return pngResult(manifest, imageBytes);
  }
  const encodedBytes = verifiedFile(encodedFile, MAX_ENCODED_BYTES);
  if (!encodedBytes) return fail('GLB_PREVIEW_FILE_MISSING');
  if (manifest.sourceSha256 !== encodedFile.sha256) return fail('GLB_PREVIEW_OUTPUT_INVALID');
  const imageBytes = decodeBase64(encodedBytes.toString('utf8').trim());
  return pngResult(manifest, imageBytes);
}
