import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const NAME = /^[a-z][a-z0-9_]{1,63}$/;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };

/**
 * Run only Core-composed, explicitly side-effect-free probes for the providers
 * named by an operator-owned Mission binding. No discovery, imports or writes.
 *
 * The returned registry is a per-dispatch view: health never mutates the shared
 * registry, so concurrent Missions cannot race by changing global availability.
 */
export async function inspectMissionToolHealth({
  registry, bindings, probes, now = () => new Date(), maxConcurrency = 4,
  defaultTimeoutMs = 2500
} = {}) {
  if (typeof registry?.get !== 'function' || typeof registry?.names !== 'function') fail('TOOL_HEALTH_REGISTRY_REQUIRED');
  if (!Array.isArray(bindings) || bindings.length > 64) fail('TOOL_HEALTH_BINDINGS_INVALID');
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 8) fail('TOOL_HEALTH_CONCURRENCY_INVALID');
  if (!Number.isInteger(defaultTimeoutMs) || defaultTimeoutMs < 100 || defaultTimeoutMs > 10000) fail('TOOL_HEALTH_TIMEOUT_INVALID');
  const configured = probes instanceof Map ? probes : new Map(Object.entries(isRecord(probes) ? probes : {}));
  if (configured.size > 256) fail('TOOL_HEALTH_PROBE_CATALOG_TOO_LARGE');

  const expectedVersions = new Map();
  const pin = (name, version) => {
    if (typeof name !== 'string' || !NAME.test(name) || typeof version !== 'string' || !version.trim() || version.length > 64) {
      fail('TOOL_HEALTH_BINDING_INVALID');
    }
    const prior = expectedVersions.get(name);
    if (prior && prior !== version) fail('TOOL_HEALTH_PROVIDER_VERSION_CONFLICT');
    expectedVersions.set(name, version);
  };
  for (const binding of bindings) {
    if (!isRecord(binding)) fail('TOOL_HEALTH_BINDING_INVALID');
    if (binding.fallbacks !== undefined && (!Array.isArray(binding.fallbacks) || binding.fallbacks.length > 8)) {
      fail('TOOL_HEALTH_FALLBACKS_INVALID');
    }
    pin(binding.toolName, binding.toolVersion);
    for (const fallback of binding.fallbacks ?? []) {
      if (!isRecord(fallback)) fail('TOOL_HEALTH_BINDING_INVALID');
      pin(fallback.toolName, fallback.toolVersion);
    }
  }
  if (expectedVersions.size > 256) fail('TOOL_HEALTH_PROVIDER_LIMIT_EXCEEDED');

  const queue = [...expectedVersions.keys()].sort();
  const observations = new Map();
  let cursor = 0;
  const worker = async () => {
    while (cursor < queue.length) {
      const name = queue[cursor++];
      const tool = registry.get(name);
      const spec = configured.get(name);
      let status = 'unknown', reason = 'probe_not_configured', latencyMs = null;
      let probeDigest = null;
      if (!tool) reason = 'tool_not_registered';
      else if (tool.version !== expectedVersions.get(name)) reason = 'binding_version_mismatch';
      else if (!spec || !isRecord(spec) || spec.sideEffectFree !== true ||
          typeof spec.version !== 'string' || spec.version !== tool.version ||
          typeof spec.probe !== 'function') reason = 'trusted_probe_missing_or_mismatched';
      else {
        const timeoutMs = spec.timeoutMs ?? defaultTimeoutMs;
        if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 10000) {
          reason = 'probe_timeout_configuration_invalid';
        } else {
          const started = Date.now();
          const controller = new AbortController();
          let timer;
          try {
            const timeout = new Promise((_, reject) => {
              timer = setTimeout(() => {
                controller.abort('TOOL_HEALTH_PROBE_TIMEOUT');
                reject(new Error('TOOL_HEALTH_PROBE_TIMEOUT'));
              }, timeoutMs);
            });
            const result = await Promise.race([
              Promise.resolve().then(() => spec.probe({ signal: controller.signal, tool: { name, version: tool.version } })),
              timeout
            ]);
            latencyMs = Math.max(0, Date.now() - started);
            if (!isRecord(result) || !['available', 'unavailable'].includes(result.status)) {
              reason = 'probe_result_invalid';
            } else {
              status = result.status;
              reason = status === 'unavailable' ? 'provider_reported_unavailable' : null;
            }
          } catch (error) {
            latencyMs = Math.max(0, Date.now() - started);
            reason = error?.message === 'TOOL_HEALTH_PROBE_TIMEOUT'
              ? 'probe_timeout' : 'probe_failed';
          } finally {
            clearTimeout(timer);
            if (status !== 'available') controller.abort('TOOL_HEALTH_PROBE_FINISHED');
          }
        }
      }
      const observedAt = now().toISOString();
      if (status !== 'unknown') probeDigest = sha256(canonicalJson({
        toolName: name, toolVersion: tool?.version ?? null, status, reason, latencyMs, observedAt
      }));
      observations.set(name, Object.freeze({
        toolName: name, toolVersion: tool?.version ?? null, status, reason,
        latencyMs, probeDigest, observedAt
      }));
    }
  };
  await Promise.all(Array.from({ length: Math.min(maxConcurrency, queue.length) }, worker));

  const health = Object.freeze(Object.fromEntries([...observations].sort(([a], [b]) => a.localeCompare(b))));
  const view = Object.freeze({
    get(name) {
      const tool = registry.get(name);
      if (!tool) return null;
      const observation = observations.get(name);
      return Object.freeze({ ...tool, availability: observation?.status === 'available' });
    },
    names: () => registry.names()
  });
  const summary = Object.freeze({
    schema: 'nyaninja/tool-health-snapshot/v1',
    checkedCount: observations.size,
    availableCount: [...observations.values()].filter(item => item.status === 'available').length,
    unavailableCount: [...observations.values()].filter(item => item.status === 'unavailable').length,
    unknownCount: [...observations.values()].filter(item => item.status === 'unknown').length,
    digest: sha256(canonicalJson(health)),
    observations: health
  });
  return Object.freeze({ registry: view, summary });
}
