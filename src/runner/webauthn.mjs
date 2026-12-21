import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import { Buffer } from 'node:buffer';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function fail(code) { throw new Error(code); }

export function base64url(bytes) {
  return Buffer.from(bytes).toString('base64url');
}

export function fromBase64url(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > 2048) {
    fail('OWNER_ACCOUNT_PASSKEY_INVALID');
  }
  return Buffer.from(value, 'base64url');
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest();
}

function decodeCbor(buffer, offset = 0) {
  if (offset >= buffer.length) fail('OWNER_ACCOUNT_PASSKEY_INVALID');
  const first = buffer[offset];
  const major = first >> 5;
  const additional = first & 31;
  let cursor = offset + 1;
  let length = additional;
  if (additional === 24) {
    if (cursor >= buffer.length) fail('OWNER_ACCOUNT_PASSKEY_INVALID');
    length = buffer[cursor];
    cursor += 1;
  } else if (additional === 25) {
    if (cursor + 1 >= buffer.length) fail('OWNER_ACCOUNT_PASSKEY_INVALID');
    length = buffer.readUInt16BE(cursor);
    cursor += 2;
  } else if (additional === 26) {
    if (cursor + 3 >= buffer.length) fail('OWNER_ACCOUNT_PASSKEY_INVALID');
    length = buffer.readUInt32BE(cursor);
    cursor += 4;
  } else if (additional >= 28) {
    fail('OWNER_ACCOUNT_PASSKEY_INVALID');
  }
  if (major === 0) return { value: length, offset: cursor };
  if (major === 1) return { value: -1 - length, offset: cursor };
  if (major === 2) {
    if (cursor + length > buffer.length) fail('OWNER_ACCOUNT_PASSKEY_INVALID');
    return { value: buffer.subarray(cursor, cursor + length), offset: cursor + length };
  }
  if (major === 3) {
    if (cursor + length > buffer.length) fail('OWNER_ACCOUNT_PASSKEY_INVALID');
    return { value: decoder.decode(buffer.subarray(cursor, cursor + length)), offset: cursor + length };
  }
  if (major === 4) {
    const items = [];
    for (let index = 0; index < length; index += 1) {
      const item = decodeCbor(buffer, cursor);
      items.push(item.value);
      cursor = item.offset;
    }
    return { value: items, offset: cursor };
  }
  if (major === 5) {
    const map = new Map();
    for (let index = 0; index < length; index += 1) {
      const key = decodeCbor(buffer, cursor);
      const value = decodeCbor(buffer, key.offset);
      map.set(key.value, value.value);
      cursor = value.offset;
    }
    return { value: map, offset: cursor };
  }
  if (major === 6) {
    const tagged = decodeCbor(buffer, cursor);
    return tagged;
  }
  if (major === 7) {
    if (additional === 20) return { value: false, offset: cursor };
    if (additional === 21) return { value: true, offset: cursor };
    if (additional === 22) return { value: null, offset: cursor };
  }
  fail('OWNER_ACCOUNT_PASSKEY_INVALID');
}

function coseToJwk(cose) {
  if (!(cose instanceof Map)) fail('OWNER_ACCOUNT_PASSKEY_INVALID');
  const kty = cose.get(1);
  const alg = cose.get(3);
  const crv = cose.get(-1);
  const x = cose.get(-2);
  const y = cose.get(-3);
  if (kty !== 2 || alg !== -7 || crv !== 1 || !Buffer.isBuffer(x) || !Buffer.isBuffer(y) ||
      x.length !== 32 || y.length !== 32) {
    fail('OWNER_ACCOUNT_PASSKEY_UNSUPPORTED');
  }
  return { kty: 'EC', crv: 'P-256', x: base64url(x), y: base64url(y) };
}

function parseAuthData(authData) {
  if (!Buffer.isBuffer(authData) || authData.length < 37) fail('OWNER_ACCOUNT_PASSKEY_INVALID');
  const rpIdHash = authData.subarray(0, 32);
  const flags = authData[32];
  const signCount = authData.readUInt32BE(33);
  const result = {
    rpIdHash,
    userPresent: Boolean(flags & 0x01),
    userVerified: Boolean(flags & 0x04),
    attested: Boolean(flags & 0x40),
    signCount
  };
  if (!result.attested) return result;
  if (authData.length < 55) fail('OWNER_ACCOUNT_PASSKEY_INVALID');
  const credentialIdLength = authData.readUInt16BE(53);
  const credentialStart = 55;
  const credentialEnd = credentialStart + credentialIdLength;
  if (credentialIdLength < 16 || credentialIdLength > 1023 || credentialEnd >= authData.length) {
    fail('OWNER_ACCOUNT_PASSKEY_INVALID');
  }
  const credentialId = authData.subarray(credentialStart, credentialEnd);
  const cose = decodeCbor(authData.subarray(credentialEnd)).value;
  result.credentialId = credentialId;
  result.publicKeyJwk = coseToJwk(cose);
  return result;
}

function parseClientData(clientDataJSON, { type, challenge, origin }) {
  let parsed;
  try { parsed = JSON.parse(decoder.decode(clientDataJSON)); }
  catch { fail('OWNER_ACCOUNT_PASSKEY_INVALID'); }
  if (parsed?.type !== type || parsed?.challenge !== challenge || parsed?.origin !== origin) {
    fail('OWNER_ACCOUNT_PASSKEY_DENIED');
  }
  return parsed;
}

function publicKeyFromJwk(jwk) {
  try {
    return createPublicKey({ key: jwk, format: 'jwk' });
  } catch {
    fail('OWNER_ACCOUNT_PASSKEY_INVALID');
  }
}

export function relyingPartyFromRequest(request) {
  const url = new URL(request.url);
  return { rpId: url.hostname, origin: url.origin };
}

export function verifyRegistration({
  clientDataJSON, attestationObject, challenge, origin, rpId
} = {}) {
  const clientData = fromBase64url(clientDataJSON);
  parseClientData(clientData, { type: 'webauthn.create', challenge, origin });
  const attestation = decodeCbor(fromBase64url(attestationObject)).value;
  if (!(attestation instanceof Map) || !Buffer.isBuffer(attestation.get('authData'))) {
    fail('OWNER_ACCOUNT_PASSKEY_INVALID');
  }
  const authData = parseAuthData(attestation.get('authData'));
  if (!authData.userPresent || !authData.attested || !authData.credentialId || !authData.publicKeyJwk) {
    fail('OWNER_ACCOUNT_PASSKEY_DENIED');
  }
  if (!authData.rpIdHash.equals(sha256(encoder.encode(rpId)))) fail('OWNER_ACCOUNT_PASSKEY_DENIED');
  return {
    credentialId: base64url(authData.credentialId),
    publicKeyJwk: authData.publicKeyJwk,
    signCount: authData.signCount
  };
}

export function verifyAuthentication({
  clientDataJSON, authenticatorData, signature, challenge, origin, rpId, publicKeyJwk, signCount
} = {}) {
  const clientData = fromBase64url(clientDataJSON);
  parseClientData(clientData, { type: 'webauthn.get', challenge, origin });
  const authDataBytes = fromBase64url(authenticatorData);
  const authData = parseAuthData(authDataBytes);
  if (!authData.userPresent) fail('OWNER_ACCOUNT_PASSKEY_DENIED');
  if (!authData.rpIdHash.equals(sha256(encoder.encode(rpId)))) fail('OWNER_ACCOUNT_PASSKEY_DENIED');
  if (Number.isSafeInteger(signCount) && signCount > 0 && authData.signCount > 0 && authData.signCount <= signCount) {
    fail('OWNER_ACCOUNT_PASSKEY_DENIED');
  }
  const signed = Buffer.concat([authDataBytes, sha256(clientData)]);
  const ok = verifySignature('sha256', signed, publicKeyFromJwk(publicKeyJwk), fromBase64url(signature));
  if (!ok) fail('OWNER_ACCOUNT_PASSKEY_DENIED');
  return { signCount: authData.signCount };
}

export function encodeCbor(value) {
  if (typeof value === 'number' && Number.isInteger(value)) {
    if (value >= 0 && value < 24) return Buffer.from([value]);
    if (value >= 0 && value < 256) return Buffer.from([24, value]);
    if (value < 0 && value > -25) return Buffer.from([0x20 + (-1 - value)]);
    if (value < 0 && value >= -256) return Buffer.from([0x38, -1 - value]);
    fail('OWNER_ACCOUNT_PASSKEY_INVALID');
  }
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'utf8');
    if (bytes.length < 24) return Buffer.concat([Buffer.from([0x60 + bytes.length]), bytes]);
    return Buffer.concat([Buffer.from([0x78, bytes.length]), bytes]);
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    const bytes = Buffer.from(value);
    if (bytes.length < 24) return Buffer.concat([Buffer.from([0x40 + bytes.length]), bytes]);
    if (bytes.length < 256) return Buffer.concat([Buffer.from([0x58, bytes.length]), bytes]);
    return Buffer.concat([Buffer.from([0x59, bytes.length >> 8, bytes.length & 255]), bytes]);
  }
  if (Array.isArray(value)) {
    return Buffer.concat([Buffer.from([0x80 + value.length]), ...value.map(encodeCbor)]);
  }
  if (value instanceof Map) {
    const parts = [Buffer.from([0xa0 + value.size])];
    for (const [key, item] of value.entries()) {
      parts.push(encodeCbor(key), encodeCbor(item));
    }
    return Buffer.concat(parts);
  }
  fail('OWNER_ACCOUNT_PASSKEY_INVALID');
}
