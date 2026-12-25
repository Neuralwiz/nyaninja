/**
 * Provider-neutral hosted neural geometry contract.
 * Adapters implement discovery, estimate, submit, status, cancel, result and
 * receipts. The Operator never hardcodes a commercial vendor.
 */
export const NEURAL_GEOMETRY_PROVIDER_SCHEMA = 'nyaninja/neural-geometry-provider/v1';

const fail = (code, extra = {}) => {
  const error = new Error(code);
  error.code = code;
  Object.assign(error, extra);
  throw error;
};

export function createUnavailableNeuralProvider({ reason = 'NEURAL_PROVIDER_UNAVAILABLE' } = {}) {
  const blocked = async () => fail(reason);
  return Object.freeze({
    schema: NEURAL_GEOMETRY_PROVIDER_SCHEMA,
    id: 'unconfigured',
    modelName: 'unknown',
    modelVersion: 'unknown',
    available: () => false,
    discover: async () => ({ available: false, reason, models: [] }),
    estimateCost: async () => ({ estimatedCostUsd: 'unknown', currency: 'USD' }),
    submit: blocked,
    status: blocked,
    cancel: blocked,
    result: blocked
  });
}

export function assertNeuralProvider(provider) {
  if (!provider || provider.schema !== NEURAL_GEOMETRY_PROVIDER_SCHEMA) fail('NEURAL_PROVIDER_INVALID');
  for (const method of ['discover', 'estimateCost', 'submit', 'status', 'result']) {
    if (typeof provider[method] !== 'function') fail('NEURAL_PROVIDER_INVALID');
  }
  return provider;
}

export function isPublicHttpsUrl(value) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:') return false;
    if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host)) return false;
    return true;
  } catch {
    return false;
  }
}
