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

  const names = new Set();
  for (const binding of bindings) {
    if (!isRecord(binding) || typeof binding.toolName !== 'string') fail('TOOL_HEALTH_BINDING_INVALID');
    names.add(binding.toolName);
    for (const fallback of binding.fallbacks ?? []) {
      if (!isRecord(fallback) || typeof fallback.toolName !== 'string') fail('TOOL_HEALTH_BINDING_INVALID');
      names.add(fallback.toolName);
    }
  }
  if (names.size > 256) fail('TOOL_HEALTH_PROVIDER_LIMIT_EXCEEDED');

  const queue = [...names].sort();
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
              reason = typeof result.reason === 'string' ? result.reason.slice(0, 120) : null;
              probeDigest = sha256(canonicalJson({
                toolName: name, toolVersion: tool.version, status,
                reason, observedAt: now().toISOString()
              }));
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
      observations.set(name, Object.freeze({
        toolName: name, toolVersion: tool?.version ?? null, status, reason,
        latencyMs, probeDigest, observedAt: now().toISOString()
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
