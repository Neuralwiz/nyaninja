import { Buffer } from 'node:buffer';

/**
 * Shared defense-in-depth credential redaction for untrusted tool output and diagnostics.
 * Keep this in core so every execution surface uses the same policy.
 */
export function redactSensitiveText(value) {
  return String(value ?? '')
    .replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:xai-|sk-|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{12,}/gi, '[redacted]')
    .replace(/([?&](?:token|key|secret|signature)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/((?:[A-Z0-9_]*(?:API[_-]?KEY|ACCESS[_-]?KEY|SECRET|TOKEN|PASSWORD|PRIVATE[_-]?KEY|AUTHORIZATION|COOKIE|DATABASE[_-]?URL|DSN)[A-Z0-9_]*|api[_-]?key|token|secret|password|authorization|cookie)\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi, '$1[redacted]')
    .replace(/\b(?=[A-Za-z0-9+\/]{64,}={0,2})(?![a-f0-9]{64}(?:\b|$))[A-Za-z0-9+\/]{64,}={0,2}/gi, '[redacted]');
}

/**
 * Build a deduplicated, longest-first list of exact secret needles (raw, URL-encoded,
 * base64, base64url) for deterministic scrubbing of injected secret values.
 */
export function buildSecretScrubList(secrets) {
  const values = [];
  if (!secrets) return values;
  const rawList = Array.isArray(secrets)
    ? secrets
    : typeof secrets === 'object'
      ? Object.values(secrets)
      : [secrets];
  const seen = new Set();
  const add = candidate => {
    if (typeof candidate !== 'string' || candidate.length < 4 || seen.has(candidate)) return;
    seen.add(candidate);
    values.push(candidate);
  };
  for (const item of rawList) {
    if (typeof item !== 'string' || item.length < 4) continue;
    add(item);
    const trimmed = item.trim();
    if (trimmed.length >= 4 && trimmed !== item) add(trimmed);
    try {
      const urlEncoded = encodeURIComponent(item);
      if (urlEncoded.length >= 4 && urlEncoded !== item) add(urlEncoded);
    } catch {}
    if (item.length >= 6) {
      const b64 = Buffer.from(item, 'utf8').toString('base64');
      if (b64.length >= 8) add(b64);
      const b64url = Buffer.from(item, 'utf8').toString('base64url');
      if (b64url.length >= 8) add(b64url);
    }
  }
  values.sort((a, b) => b.length - a.length);
  return values;
}

/**
 * Deterministically replace every injected secret value (and encoded variants) with [REDACTED].
 */
export function scrubSecretValues(value, secrets, replacement = '[REDACTED]') {
  let text = String(value ?? '');
  if (!text) return text;
  const needles = buildSecretScrubList(secrets);
  for (const needle of needles) {
    if (text.includes(needle)) text = text.split(needle).join(replacement);
  }
  return text;
}

/**
 * Combine deterministic exact-secret scrubbing with shared pattern-based redaction.
 */
export function redactWithSecrets(value, secrets) {
  return redactSensitiveText(scrubSecretValues(value, secrets, '[REDACTED]'));
}

/**
 * Recursively scrub secret values from any tool output, error, or SSE event payload
 * before it can leave the execution boundary.
 */
export function scrubSecretPayload(payload, secrets, seen = new WeakSet()) {
  if (payload == null) return payload;
  if (typeof payload === 'string') return scrubSecretValues(payload, secrets, '[REDACTED]');
  if (typeof payload !== 'object') return payload;
  if (seen.has(payload)) return '[circular]';
  seen.add(payload);
  if (Array.isArray(payload)) return payload.map(item => scrubSecretPayload(item, secrets, seen));
  if (payload instanceof Error) {
    return {
      name: payload.name,
      message: scrubSecretValues(payload.message, secrets, '[REDACTED]')
    };
  }
  const out = {};
  for (const [k, v] of Object.entries(payload)) {
    out[k] = scrubSecretPayload(v, secrets, seen);
  }
  return out;
}
