import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/core/journal.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { inspectMissionToolHealth } from '../src/core/tool-health-intelligence.mjs';

function registry() {
  return new ToolRegistry()
    .register({ name: 'primary_tool', version: '1.0.0', description: 'Primary', risk: 'read', execute: async () => ({}) })
    .register({ name: 'backup_tool', version: '2.0.0', description: 'Backup', risk: 'read', execute: async () => ({}) })
    .register({ name: 'unknown_tool', version: '1.0.0', description: 'Unknown', risk: 'read', execute: async () => ({}) });
}
const bindings = [{
  toolName: 'primary_tool', toolVersion: '1.0.0',
  fallbacks: [{ toolName: 'backup_tool', toolVersion: '2.0.0' }, { toolName: 'unknown_tool', toolVersion: '1.0.0' }]
}];
const fixedNow = () => new Date('2026-12-15T12:00:00.000Z');

test('Mission health uses only exact-version trusted side-effect-free probes and returns an isolated registry view', async () => {
  const base = registry();
  const result = await inspectMissionToolHealth({
    registry: base, bindings, now: fixedNow,
    probes: {
      primary_tool: { version: '1.0.0', sideEffectFree: true, probe: async () => ({ status: 'unavailable', reason: 'provider_down' }) },
      backup_tool: { version: '2.0.0', sideEffectFree: true, probe: async () => ({ status: 'available' }) },
      unknown_tool: { version: '1.0.0', sideEffectFree: true, probe: async () => ({ status: 'maybe' }) }
    }
  });
  assert.equal(result.summary.availableCount, 1);
  assert.equal(result.summary.unavailableCount, 1);
  assert.equal(result.summary.unknownCount, 1);
  assert.equal(result.registry.get('primary_tool').availability, false);
  assert.equal(result.registry.get('backup_tool').availability, true);
  assert.equal(result.registry.get('unknown_tool').availability, false);
  assert.equal(base.get('primary_tool').availability, true, 'health must not mutate shared registry state');
  assert.match(result.summary.digest, /^[a-f0-9]{64}$/);
});

test('missing, mismatched and unsafe probes remain unknown and cannot mark a tool available', async () => {
  const result = await inspectMissionToolHealth({
    registry: registry(), bindings, now: fixedNow,
    probes: {
      primary_tool: { version: '9.9.9', sideEffectFree: true, probe: async () => ({ status: 'available' }) },
      backup_tool: { version: '2.0.0', sideEffectFree: false, probe: async () => ({ status: 'available' }) }
    }
  });
  assert.equal(result.registry.get('primary_tool').availability, false);
  assert.equal(result.registry.get('backup_tool').availability, false);
  assert.equal(result.registry.get('unknown_tool').availability, false);
  assert.equal(result.summary.unknownCount, 3);
});

test('probe timeout aborts the probe and fails closed', async () => {
  let signal;
  const result = await inspectMissionToolHealth({
    registry: registry(), bindings: [{ toolName: 'primary_tool', toolVersion: '1.0.0' }],
    now: fixedNow, defaultTimeoutMs: 100,
    probes: {
      primary_tool: {
        version: '1.0.0', sideEffectFree: true, timeoutMs: 100,
        probe: ({ signal: supplied }) => {
          signal = supplied;
          return new Promise(() => {});
        }
      }
    }
  });
  assert.equal(result.registry.get('primary_tool').availability, false);
  assert.equal(result.summary.observations.primary_tool.reason, 'probe_timeout');
  assert.equal(signal.aborted, true);
});

test('health probes are bounded and deduplicated across shared Mission bindings', async () => {
  const base = registry();
  let active = 0, peak = 0, calls = 0;
  const probe = async () => {
    calls++; active++; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 10));
    active--;
    return { status: 'available' };
  };
  const result = await inspectMissionToolHealth({
    registry: base, bindings: [...bindings, ...bindings], maxConcurrency: 2, now: fixedNow,
    probes: Object.fromEntries(['primary_tool', 'backup_tool', 'unknown_tool'].map(name => [
      name, { version: base.get(name).version, sideEffectFree: true, probe }
    ]))
  });
  assert.equal(calls, 3, 'each unique provider is probed once per snapshot');
  assert.ok(peak <= 2);
  assert.equal(result.summary.checkedCount, 3);
});

test('rejects invalid limits before invoking probes', async () => {
  await assert.rejects(() => inspectMissionToolHealth({
    registry: registry(), bindings, maxConcurrency: 99, probes: {}
  }), /TOOL_HEALTH_CONCURRENCY_INVALID/);
});


test('health probes never run for stale Mission pins or conflicting provider versions', async () => {
  const base = registry();
  let calls = 0;
  const stale = await inspectMissionToolHealth({
    registry: base,
    bindings: [{ toolName: 'primary_tool', toolVersion: '0.9.0' }],
    now: fixedNow,
    probes: {
      primary_tool: { version: '1.0.0', sideEffectFree: true, probe: async () => { calls++; return { status: 'available' }; } }
    }
  });
  assert.equal(stale.summary.unknownCount, 1);
  assert.equal(stale.summary.observations.primary_tool.reason, 'binding_version_mismatch');
  assert.equal(calls, 0);
  await assert.rejects(() => inspectMissionToolHealth({
    registry: base,
    bindings: [
      { toolName: 'primary_tool', toolVersion: '1.0.0' },
      { toolName: 'primary_tool', toolVersion: '2.0.0' }
    ],
    probes: {}
  }), /TOOL_HEALTH_PROVIDER_VERSION_CONFLICT/);
});

test('rejects malformed or oversized fallback declarations before probing', async () => {
  const base = registry();
  await assert.rejects(() => inspectMissionToolHealth({
    registry: base, bindings: [{ toolName: 'primary_tool', toolVersion: '1.0.0', fallbacks: {} }], probes: {}
  }), /TOOL_HEALTH_FALLBACKS_INVALID/);
  await assert.rejects(() => inspectMissionToolHealth({
    registry: base, bindings: [{
      toolName: 'primary_tool', toolVersion: '1.0.0',
      fallbacks: Array.from({ length: 9 }, (_, i) => ({ toolName: 'backup_tool', toolVersion: String(i) }))
    }], probes: {}
  }), /TOOL_HEALTH_FALLBACKS_INVALID/);
});


test('per-provider evidence digest is reproducible from the exact observation fields', async () => {
  const result = await inspectMissionToolHealth({
    registry: registry(),
    bindings: [{ toolName: 'primary_tool', toolVersion: '1.0.0' }],
    now: fixedNow,
    probes: {
      primary_tool: { version: '1.0.0', sideEffectFree: true, probe: async () => ({ status: 'available' }) }
    }
  });
  const observation = result.summary.observations.primary_tool;
  const expected = createHash('sha256').update(canonicalJson({
    toolName: observation.toolName,
    toolVersion: observation.toolVersion,
    status: observation.status,
    reason: observation.reason,
    latencyMs: observation.latencyMs,
    observedAt: observation.observedAt
  })).digest('hex');
  assert.equal(observation.probeDigest, expected);
});
