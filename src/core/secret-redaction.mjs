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
