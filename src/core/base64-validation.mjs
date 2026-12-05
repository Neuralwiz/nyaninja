import { Buffer } from 'node:buffer';

export function decodeCanonicalBase64(value, maxBytes) {
  if (typeof value !== 'string' || !Number.isSafeInteger(maxBytes) || maxBytes < 1 ||
      value.length === 0 || value.length % 4 !== 0) {
    return { ok: false, reason: 'invalid' };
  }
  const maxEncodedLength = Math.ceil(maxBytes / 3) * 4;
  if (value.length > maxEncodedLength) return { ok: false, reason: 'too_large' };

  const bytes = Buffer.from(value, 'base64');
  if (bytes.byteLength > maxBytes) return { ok: false, reason: 'too_large' };
  if (!bytes.byteLength || bytes.toString('base64') !== value) {
    return { ok: false, reason: 'invalid' };
  }
  return { ok: true, bytes: new Uint8Array(bytes) };
}
