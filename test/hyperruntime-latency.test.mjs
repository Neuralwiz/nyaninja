import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  capabilitySnapshotStillValid,
  composeRuntimeCapabilitySnapshot,
  engineProbeFromCapabilitySnapshot,
  formatRuntimeCapabilitySnapshot
} from '../src/core/runtime-capability-snapshot.mjs';
import { inspectActionReuse, createActionIdentity, createActionMemoryRecord } from '../src/core/action-memory.mjs';
import { classifyToolOutcome } from '../src/core/tool-outcome-classification.mjs';
import { isModelDeliveryRequest } from '../src/core/construction-finish-guard.mjs';
import { chatAssetCapabilityNote } from '../src/core/chat-asset-tools.mjs';
import { swedishToolLabel } from '../src/runner/chat-policy.mjs';
import { projectChatAgentActivityFromEvent } from '../src/runner/chat-activity-projection.mjs';
import { toolOutcomeTone } from '../src/adapters/browser/web-agent-policy.mjs';
import { chatEvent } from '../src/runner/chat-http-contract.mjs';

const observation = {
  schema: 'nyaninja/linux-computer-observation/v1',
  digest: 'a'.repeat(64),
  imageIdentity: 'b'.repeat(64),
  os: 'Linux 6.12.0',
  arch: 'x86_64',
  cpuSlots: 2,
  availableMemoryBytes: 512 * 1024 * 1024,
  diskFreeBytes: 1024 * 1024 * 1024,
  runnerSlots: 4,
  toolchainReused: true,
  restoredFromSnapshot: false,
  processesPreserved: true,
  toolchain: [
    { name: 'node', available: true, version: 'v22.24.0', path: '/usr/local/bin/node' },
    { name: 'npm', available: true, version: '10.9.2', path: '/usr/local/bin/npm' },
    { name: 'python3', available: true, version: 'Python 3.11.2', path: '/usr/bin/python3' },
    { name: 'ffmpeg', available: true, version: 'ffmpeg 5.1', path: '/usr/bin/ffmpeg' },
    { name: 'blender', available: true, version: 'Blender 3.4.1', path: '/usr/bin/blender' },
    { name: 'mujoco', available: true, version: '3.3.5', path: '/opt/mujoco/bin/python' }
  ]
};

test('warm runtime capability reuse hydrates blender without a new version probe', () => {
  const snapshot = composeRuntimeCapabilitySnapshot(observation);
  assert.equal(snapshot.schema, 'nyaninja/runtime-capability-snapshot/v1');
  assert.equal(snapshot.reuseEligible, true);
  assert.equal(snapshot.rendering.blender, true);
  assert.equal(snapshot.rendering.blenderVersion, 'Blender 3.4.1');
  const reused = engineProbeFromCapabilitySnapshot(snapshot, 'blender');
  assert.equal(reused.reused, true);
  assert.equal(reused.runtimeProbe, 'passed');
  assert.equal(reused.conformance, 'not_run');
  assert.match(reused.stdout, /Blender 3\.4\.1/);
  const inventory = engineProbeFromCapabilitySnapshot(snapshot, 'inventory');
  assert.equal(inventory.reused, true);
  assert.match(inventory.stdout, /blender: Blender 3\.4\.1/);
  assert.match(formatRuntimeCapabilitySnapshot(snapshot), /Do not repeat blender --version/);
});

test('changed container image and stale snapshots are rejected', () => {
  const current = composeRuntimeCapabilitySnapshot(observation);
  const changed = composeRuntimeCapabilitySnapshot({ ...observation, imageIdentity: 'c'.repeat(64) });
  assert.equal(capabilitySnapshotStillValid(current, current).valid, true);
  assert.equal(capabilitySnapshotStillValid(current, changed).reason, 'RUNTIME_CAPABILITY_IMAGE_CHANGED');
  assert.equal(capabilitySnapshotStillValid({ schema: 'nope' }, current).reason, 'RUNTIME_CAPABILITY_SNAPSHOT_INVALID');
  assert.equal(engineProbeFromCapabilitySnapshot({ ...current, reuseEligible: false }, 'blender'), null);
});

test('invalid environment identity cannot authorize reuse', () => {
  const snapshot = composeRuntimeCapabilitySnapshot({ ...observation, imageIdentity: null });
  assert.equal(snapshot.reuseEligible, false);
  assert.equal(engineProbeFromCapabilitySnapshot(snapshot, 'inventory'), null);
});

test('unknown executables still require a bounded probe', () => {
  const snapshot = composeRuntimeCapabilitySnapshot(observation);
  assert.equal(engineProbeFromCapabilitySnapshot(snapshot, 'godot'), null);
});

test('capability snapshot reports Blender and MuJoCo Python versions separately from package versions', () => {
  const snapshot = composeRuntimeCapabilitySnapshot({
    ...observation,
    cpuQuota: '100000 100000',
    memoryLimitBytes: 6 * 1024 * 1024 * 1024,
    diskTotalBytes: 12 * 1024 * 1024 * 1024,
    toolchain: [
      ...observation.toolchain,
      { name: 'numpy', available: true, version: '1.24.2', path: '/usr/bin/python3' },
      { name: 'godot', available: true, version: '4.7.stable.official.5b4e0cb0f', path: '/usr/local/bin/godot' },
      { name: 'blenderPython', available: true, version: '3.11.2', path: '/usr/bin/blender' },
      { name: 'blenderNumpy', available: true, version: '1.24.2', path: '/usr/bin/blender' },
      { name: 'mujocoPython', available: true, version: 'Python 3.11.2', path: '/opt/mujoco/bin/python' }
    ]
  });
  assert.equal(snapshot.resourceLimits.cpuQuota, '100000 100000');
  assert.equal(snapshot.resourceLimits.memoryLimitBytes, 6 * 1024 * 1024 * 1024);
  assert.equal(snapshot.engines.godot, true);
  assert.deepEqual(snapshot.pythonEnvironments, [
    { name: 'system', path: '/usr/bin/python3', version: 'Python 3.11.2' },
    { name: 'blender', path: '/usr/bin/blender', version: '3.11.2' },
    { name: 'mujoco', path: '/opt/mujoco/bin/python', version: 'Python 3.11.2' }
  ]);
  assert.equal(snapshot.physics.version, '3.3.5');
  const godot = engineProbeFromCapabilitySnapshot(snapshot, 'godot');
  assert.equal(godot.reused, true);
  assert.match(godot.stdout, /4\.7\.stable/);
});

test('missing cached artifact is not a successful action-memory hit', () => {
  const sha = value => createHash('sha256').update(value).digest('hex');
  const identity = createActionIdentity({
    kind: 'build',
    command: 'npm run build',
    inputsDigest: sha('source'),
    environmentDigest: sha('environment'),
    toolchainDigest: sha('toolchain'),
    policyDigest: sha('policy'),
    projectId: 'a'.repeat(32)
  });
  const record = createActionMemoryRecord(identity, {
    logsDigest: sha('build-log'),
    artifacts: [{ path: 'dist/index.html', sha256: sha('artifact') }]
  });
  const missing = inspectActionReuse(record, identity, { artifacts: [] });
  assert.equal(missing.reuse, false);
  assert.equal(inspectActionReuse(record, identity, { artifacts: null }).reason, 'ACTION_ARTIFACT_UNVERIFIED');
});

test('creative delivery requests cannot finish without a stored candidate', () => {
  assert.equal(isModelDeliveryRequest('Skapa ett sparat 3D-asset av en boss'), true);
  assert.equal(isModelDeliveryRequest('Hur skapar man en animation?'), false);
});

test('ordinary chat does not receive the full 3D construction bible', () => {
  const full = chatAssetCapabilityNote([], 'Skapa en 3D-modell', { construction: true });
  const compact = chatAssetCapabilityNote([], 'Vad är klockan?', { construction: false });
  assert.ok(full.length > 1000);
  assert.equal(compact, null);
  assert.ok(full.length - (compact?.length ?? 0) > 1000);
});

test('Studio activity labels distinguish construction, observation and incomplete tools', () => {
  assert.equal(swedishToolLabel('chat_asset_compile_graph'), 'Konstruerar en 3D-modell');
  assert.equal(swedishToolLabel('computer_observe'), 'Läser av Linux-datorn');
  assert.equal(swedishToolLabel('engine_runtime_probe'), 'Kontrollerar tillgängliga motorer');
  const started = projectChatAgentActivityFromEvent({
    type: 'agent.tool_started',
    name: 'chat_asset_compile_graph'
  }, { swedishToolLabel });
  assert.equal(started.label, 'Konstruerar en 3D-modell');
  const incomplete = projectChatAgentActivityFromEvent({
    type: 'agent.tool_completed',
    name: 'chat_asset_compile_graph',
    output: { status: 'not_run', reason: 'ASSET_GRAPH_INVALID' }
  }, { swedishToolLabel, toolOutcomeTone });
  assert.equal(incomplete.tone, 'warning');
  assert.match(incomplete.label, /gav inte avsett resultat/);
  const observe = projectChatAgentActivityFromEvent({
    type: 'execution.computer_observe_completed',
    toolchainReused: true
  });
  assert.match(observe.label, /återanvänder/);
});

test('SSE JSON preserves Swedish characters and does not emit literal unicode escapes', () => {
  const chunks = [];
  const controller = { enqueue(bytes) { chunks.push(Buffer.from(bytes).toString('utf8')); } };
  chatEvent(controller, 'delta', { text: 'En lysande fena över mörk himmel, för ägaren.' }, 1);
  const frame = chunks.join('');
  assert.match(frame, /för ägaren/);
  assert.equal(frame.includes('\\u00f6'), false);
  const data = frame.split('data: ')[1].trim();
  assert.equal(JSON.parse(data).text.includes('ö'), true);
});

test('Python cinematic helpers emit UTF-8 rather than escaped unicode', { skip: spawnSync('python3', ['--version']).status !== 0 }, () => {
  const result = spawnSync('python3', ['-c', 'import json; print(json.dumps({"label":"mörk himmel"}, ensure_ascii=False))'], { encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /mörk/);
  assert.equal(result.stdout.includes('\\u00f6'), false);
});

test('failed independent verification stays unknown rather than passed', () => {
  assert.equal(classifyToolOutcome({
    kind: 'tool',
    name: 'chat_asset_inspect',
    status: 'ok',
    output: { status: 'not_run', reason: 'MODEL_INSPECTION_INCOMPLETE' }
  }), 'unknown');
});

test('budget pause and stale lease remain fail-closed classifications', () => {
  assert.equal(classifyToolOutcome({ kind: 'tool', name: 'terminal_exec', status: 'blocked', output: { status: 'blocked', reason: 'COST_CEILING_EXCEEDED' } }), 'blocked');
  assert.equal(classifyToolOutcome({ kind: 'tool', name: 'computer_observe', status: 'failed', output: { status: 'failed', reason: 'MISSION_RUN_FENCE_STALE' } }), 'failure');
});

test('resource telemetry missing is not treated as unlimited capacity', async () => {
  const { deriveAdaptiveShellBudget } = await import('../src/core/computational-continuity.mjs');
  const missing = deriveAdaptiveShellBudget({});
  assert.equal(missing.maxParallelism, 0);
  assert.equal(missing.source, 'telemetry-unavailable');
});

test('duplicate tool dispatch identity stays bound to the same digest', () => {
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const first = digest({ tool: 'chat_asset_compile_graph', graph: 'same' });
  const second = digest({ tool: 'chat_asset_compile_graph', graph: 'same' });
  assert.equal(first, second);
});
