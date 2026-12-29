import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  validateBlenderOperations,
  blenderInvokeRecovery,
  blenderOperationCatalog,
  BLENDER_BRIDGE_OPS
} from '../src/core/blender-operations.mjs';
import { classifyExecutionBlocker } from '../src/core/execution-recovery.mjs';
import { classifyToolOutcome } from '../src/core/tool-outcome-classification.mjs';
import { rankAdaptiveStrategies, observeAdaptiveEnvironment } from '../src/core/adaptive-strategy.mjs';
import {
  constructionFinishGuard,
  sanitizeOwnerFacingAnswer,
  userFacingConstructionBlocker
} from '../src/core/construction-finish-guard.mjs';
import { composeChatDeliveryAnswer } from '../src/runner/chat-http-handler.mjs';
import { composeMissionOutcomeVerification } from '../src/core/mission-outcome-verification.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { handleRepairControlRequest } from '../src/runner/worker-api.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blenderAvailable = await createLocalBlenderRunner({
  workspace: '/tmp',
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
}).observe().then(observation => observation.blenderAvailable === true).catch(() => false);

const GOTHIC = 'Bygg en 3D-modell av ett gotiskt fyrbent stensvalv med två hängande rökelsekar i tunna smideskedjor under valvet och ett glödande runaltare centrerat i mitten på marken. Alla fyra stenspelare ska stå stadigt på marken och smälta ihop i ett sammanhängande gotiskt valv. Rökelsekaren och kedjorna ska hänga fritt utan att skära in i stensvalvet eller altaret, och runaltaret ska stå tydligt centrerat under valvet. Skapa modellen, rendera tydliga bilder av resultatet och verifiera att alla geometriska krav uppfylls.';
const STEERING = 'The owner requested an actual stored model, animation or asset, not a plan. No verified stored candidate exists in this run. Use an authorized construction tool now, correcting any returned diagnostic or changing method. If budget or capability prevents delivery, explicitly report the blocker and incomplete result. Never claim a deliverable exists without a receipt.';

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

test('unknown Blender operations return valid names, required fields and a compact example', () => {
  assert.throws(() => validateBlenderOperations([{ op: 'build_gothic_arch', args: {} }]), /BLENDER_OPERATION_UNKNOWN/);
  try {
    validateBlenderOperations([{ operation: 'bpy.ops.mesh.primitive_cube_add', args: {} }]);
    assert.fail('expected unknown operation');
  } catch (error) {
    assert.equal(error.message, 'BLENDER_OPERATION_UNKNOWN');
    assert.equal(error.recovery.schema, 'nyaninja/blender-invoke-recovery/v1');
    assert.deepEqual(error.recovery.validOperations, [...BLENDER_BRIDGE_OPS]);
    assert.equal(error.recovery.example.applicationId, 'blender');
    assert.equal(error.recovery.example.operations[0].op, 'add_primitive');
    assert.match(error.recovery.next, /Retry application_invoke/);
  }
  const aliased = validateBlenderOperations([{ operation: 'add_primitive', parameters: { kind: 'cube', name: 'Body' } }]);
  assert.equal(aliased[0].op, 'add_primitive');
  const catalog = blenderOperationCatalog();
  assert.equal(catalog.operationNames.includes('add_loft'), true);
  assert.equal(catalog.geomLib.primitives.some(item => item.name === 'build_loft_object'), true);
  assert.equal(blenderInvokeRecovery({ code: 'BLENDER_OPERATION_UNKNOWN' }).validOperations.includes('run_isolated_script'), true);
});

test('Blender validation errors are recoverable argument failures, not a blocked strategy change', () => {
  const diagnosis = classifyExecutionBlocker({
    code: 'BLENDER_OPERATION_UNKNOWN',
    toolName: 'application_invoke',
    outcomeStatus: 'blocked',
    toolRisk: 'write',
    sideEffect: 'none'
  });
  assert.equal(diagnosis.category, 'invalid_arguments');
  assert.equal(diagnosis.action, 'correct_arguments');
  assert.equal(diagnosis.safeToRetry, true);
  const registry = new ToolRegistry();
  for (const tool of createApplicationBridgeTools({
    localBlender: { observe: async () => ({ toolchain: [{ name: 'blender', available: true }] }), run: async () => ({ status: 'failed' }) }
  })) registry.register(tool);
  const environment = observeAdaptiveEnvironment({ registry });
  const ranked = rankAdaptiveStrategies({
    environment,
    registry,
    failedToolName: 'application_invoke',
    diagnosis,
    failedStatus: 'blocked',
    failureSignature: 'BLENDER_OPERATION_UNKNOWN'
  });
  assert.equal(ranked.reason, 'correct_arguments_before_changing_strategy');
  assert.equal(ranked.selected, null);
});

test('Studio construction receipts classify observed, produced and stored candidates as success', () => {
  assert.equal(classifyToolOutcome({ kind: 'tool', name: 'application_discover', status: 'ok', output: { status: 'observed' } }), 'success');
  assert.equal(classifyToolOutcome({ kind: 'tool', name: 'creative_compute_produce', status: 'ok', output: { status: 'produced' } }), 'success');
  assert.equal(classifyToolOutcome({ kind: 'tool', name: 'chat_asset_compile_graph', status: 'ok', output: { status: 'candidate_stored' } }), 'success');
  assert.equal(classifyToolOutcome({ kind: 'tool', name: 'chat_asset_compile_graph', status: 'ok', output: { status: 'not_run' } }), 'unknown');
  const outcome = composeMissionOutcomeVerification({
    receipts: [
      { kind: 'tool', name: 'application_discover', status: 'ok', output: { status: 'observed' } },
      { kind: 'tool', name: 'creative_compute_produce', status: 'ok', output: { status: 'produced' } },
      { kind: 'tool', name: 'application_invoke', status: 'blocked', output: { failureCode: 'BLENDER_OPERATION_UNKNOWN' } },
      { kind: 'tool', name: 'chat_asset_compile_graph', status: 'ok', output: { status: 'not_run' } }
    ]
  });
  assert.equal(outcome.observedReality.successfulTools, 2);
  assert.equal(outcome.observedReality.failedTools + outcome.observedReality.blockedTools >= 1, true);
});

test('internal finish_guard steering never becomes the owner-facing Studio answer', () => {
  const guard = constructionFinishGuard([], { goal: GOTHIC, available: true });
  assert.equal(guard.reason, 'MODEL_DELIVERY_INCOMPLETE');
  assert.match(guard.message, /authorized construction tool/);
  const visible = sanitizeOwnerFacingAnswer(STEERING, { status: 'blocked', reason: 'MODEL_DELIVERY_INCOMPLETE', goal: GOTHIC });
  assert.doesNotMatch(visible, /authorized construction tool/);
  assert.doesNotMatch(visible, /The owner requested an actual stored model/);
  assert.match(visible, /verifierad 3D-modell|verified 3D model/);
  const delivered = composeChatDeliveryAnswer({
    status: 'blocked',
    reason: 'MODEL_DELIVERY_INCOMPLETE',
    answer: STEERING,
    goal: GOTHIC
  });
  assert.doesNotMatch(delivered, /authorized construction tool/);
  assert.doesNotMatch(delivered, /changing method/);
  assert.equal(userFacingConstructionBlocker({ reason: 'MODEL_DELIVERY_INCOMPLETE', goal: GOTHIC }).includes('NOT FINISHED'), false);
});

function chatStub(workspace) {
  const journalRows = new Map();
  const files = new Map();
  let revision = 1;
  const list = () => [...files.values()].map(file => ({ path: file.path, sha256: file.sha256, size: file.content.length }));
  return {
    files,
    journalRows,
    async authorizeProjectAccess({ projectKey }) { return { authorized: projectKey === 'b'.repeat(64) }; },
    async appendJournalEntry({ key, value }) { journalRows.set(key, structuredClone(value)); },
    async listJournalEntries({ prefix }) { return [...journalRows.entries()].filter(([key]) => key.startsWith(prefix)).map(([, value]) => structuredClone(value)); },
    async getAgentIdempotency() { return null; },
    async createAgentIdempotency() {},
    async updateAgentIdempotency() {},
    async getAgentCheckpoint() { return null; },
    async saveAgentCheckpoint() { return { saved: true, version: 1 }; },
    async clearAgentCheckpoint() { return { cleared: true }; },
    async appendMissionEvent(command) { return { created: true, event: { seq: 1 }, mission: { missionId: command.missionId, state: 'accepted' } }; },
    async getMission(query) { return { missionId: query.missionId, state: 'accepted' }; },
    async listMissionEvents() { return []; },
    async claimMissionRun() { return { claimed: true, generation: 1, leaseExpiresAt: new Date(Date.now() + 300_000).toISOString() }; },
    async heartbeatMissionRun() { return { renewed: true }; },
    async assertMissionRunFence() { return { valid: true, generation: 1 }; },
    async settleMissionRun() { return { settled: true }; },
    async reserveMissionModelCost(input) { return { reserved: true, duplicate: false, budget: { budgetMicroUsd: 1_000_000, spentMicroUsd: 0, reservedMicroUsd: input.amountMicroUsd, remainingMicroUsd: 1_000_000 } }; },
    async settleMissionModelCost() { return { settled: true, duplicate: false }; },
    async getMissionRunLease() { return null; },
    async listWorkspaceFiles() { return list(); },
    async getWorkspaceSnapshot() { return { revision, fileCount: files.size, files: list() }; },
    async getWorkspaceExecutionSnapshot() { return { revision, fileCount: files.size, files: [...files.values()] }; },
    async getWorkspaceRevision() { return revision; },
    async writeWorkspaceFile({ path: filePath, content, mode, expectedSha256 }) {
      const existing = files.get(filePath);
      if (mode === 'create' && existing) throw new Error('PROJECT_WORKSPACE_FILE_ALREADY_EXISTS');
      if (mode === 'replace' && (!existing || existing.sha256 !== expectedSha256)) throw new Error('PROJECT_WORKSPACE_CONCURRENT_MODIFICATION');
      const sha = sha256(content);
      files.set(filePath, { path: filePath, content, sha256: sha });
      revision += 1;
      if (workspace) {
        const absolute = path.join(workspace, filePath);
        await mkdir(path.dirname(absolute), { recursive: true });
        await writeFile(absolute, content);
      }
      return { path: filePath, sha256: sha, revision };
    },
    async readWorkspaceFile({ path: filePath, offset = 0, maxChars = 24000 }) {
      const file = files.get(filePath);
      if (!file) return null;
      const content = file.content.slice(offset, offset + maxChars);
      return { path: filePath, content, sha256: file.sha256, nextOffset: offset + content.length < file.content.length ? offset + content.length : null };
    },
    async listProjectAssets() { return []; },
    async getGameAssetBudget() { return { budgetUsd: 2, spentUsd: 0, reservedUsd: 0, remainingUsd: 2 }; }
  };
}

async function localExecution(workspace) {
  return {
    async observeComputer() {
      return {
        blenderAvailable,
        compatibility: { compatible: blenderAvailable, reason: blenderAvailable ? null : 'EXECUTION_CAPABILITY_MISSING' },
        executionIdentity: { schema: 'nyaninja/execution-identity/v1', blenderAvailable }
      };
    },
    async executeTerminal({ command }, snapshot) {
      for (const file of snapshot?.files ?? []) {
        const absolute = path.join(workspace, file.path);
        await mkdir(path.dirname(absolute), { recursive: true });
        await writeFile(absolute, file.content);
      }
      const localCommand = String(command).replaceAll('/workspace', workspace);
      const ran = await new Promise((resolve, reject) => {
        const child = spawn('bash', ['-lc', localCommand], { cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk; });
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.on('error', reject);
        child.on('close', exitCode => resolve({ exitCode, stdout, stderr }));
      });
      const workspaceFiles = [];
      async function walk(dir, prefix = '') {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const relative = prefix ? prefix + '/' + entry.name : entry.name;
          const absolute = path.join(dir, entry.name);
          if (entry.isDirectory()) await walk(absolute, relative);
          else {
            const content = await readFile(absolute);
            workspaceFiles.push({ path: relative, content: content.toString('utf8'), sha256: sha256(content) });
          }
        }
      }
      await walk(workspace);
      let capturedFiles = [];
      try {
        const resultBytes = await readFile(path.join(workspace, 'assets/application/result.json'));
        capturedFiles = [{ path: '/workspace/assets/application/result.json', content: resultBytes.toString('utf8') }];
      } catch {}
      return { ...ran, workspaceFiles, capturedFiles };
    }
  };
}

test('Operator recovers from BLENDER_OPERATION_UNKNOWN onto the real Blender construction path', { skip: !blenderAvailable }, async () => {
  const workspace = path.join(repoRoot, 'artifacts/studio-blender-recovery');
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true });
  const stub = chatStub(workspace);
  const execution = await localExecution(workspace);
  const originalFetch = globalThis.fetch;
  const called = [];
  let step = 0;
  let sawRecovery = false;
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('api.x.ai')) return originalFetch(url, init);
    const body = JSON.parse(init.body);
    const serialized = JSON.stringify(body);
    if (/BLENDER_OPERATION_UNKNOWN/.test(serialized) && /validOperations|EXECUTION RECOVERY ENVELOPE|build_skeleton/.test(serialized)) sawRecovery = true;
    step += 1;
    const call = (name, args) => new Response('data: ' + JSON.stringify({
      type: 'response.completed',
      response: {
        model: 'fixture',
        output: [{ type: 'function_call', name, arguments: JSON.stringify(args), call_id: 'recover-' + step }]
      }
    }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
    if (step === 1) {
      called.push('application_discover');
      return call('application_discover', {});
    }
    if (step === 2) {
      called.push('application_invoke_unknown');
      return call('application_invoke', {
        applicationId: 'blender',
        operations: [{ op: 'build_gothic_arch', args: { name: 'Vault' } }]
      });
    }
    if (step === 3) {
      called.push('application_invoke');
      return call('application_invoke', {
        applicationId: 'blender',
        resetScene: true,
        operations: [
          { op: 'reset_scene', args: {} },
          { op: 'add_primitive', args: { kind: 'cube', name: 'Plinth', location: [0, 0, 0.1], scale: [0.8, 0.8, 0.1] } },
          { op: 'add_loft', args: { name: 'Vault', profiles: [
            [[-0.5, -0.2, 0.2], [0.5, -0.2, 0.2], [0.5, 0.2, 0.2], [-0.5, 0.2, 0.2]],
            [[-0.32, -0.14, 1.1], [0.32, -0.14, 1.1], [0.32, 0.14, 1.1], [-0.32, 0.14, 1.1]]
          ] } },
          { op: 'add_material', args: { name: 'Stone', object: 'Vault', color: [0.58, 0.56, 0.52], roughness: 0.7 } },
          { op: 'add_camera', args: { name: 'Camera', location: [3.4, -3.4, 1.8], lookAt: [0, 0, 0.6] } },
          { op: 'add_light', args: { name: 'Key', kind: 'AREA', location: [2.8, -2.2, 3.1], energy: 1100 } },
          { op: 'export_glb', args: { path: 'assets/application/export.glb' } }
        ]
      });
    }
    if (step === 4) {
      called.push('application_observe');
      return call('application_observe', {});
    }
    return new Response('data: ' + JSON.stringify({
      type: 'response.completed',
      response: {
        model: 'fixture',
        output: [{ type: 'message', content: [{ type: 'output_text', text: STEERING }] }]
      }
    }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  try {
    const response = await handleRepairControlRequest(new Request('https://repair.example/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.47', 'x-nyaninja-project-key': 'b'.repeat(64) },
      body: JSON.stringify({
        clientMessageId: 'studio-blender-recovery',
        missionId: 'studio-blender-recovery-mission',
        projectId: 'e'.repeat(32),
        message: GOTHIC,
        history: [],
        webSearch: false,
        stream: true
      })
    }), {
      XAI_API_KEY: 'xai-test-secret',
      RECEIPT_SIGNING_KEY_CONFIGURED: true,
      REPAIR_COORDINATOR: { getByName() { return stub; } },
      NYANINJA_EXECUTION: { getByName() { return execution; } }
    });
    const stream = await response.text();
    const journal = [...stub.journalRows.values()];
    const invokeReceipts = journal.filter(row => row?.kind === 'tool' && row.name === 'application_invoke');
    assert.equal(response.status, 200, stream.slice(0, 400));
    assert.deepEqual(called, ['application_discover', 'application_invoke_unknown', 'application_invoke', 'application_observe'], stream.slice(-1500));
    assert.equal(invokeReceipts.some(row => row.output?.failureCode === 'BLENDER_OPERATION_UNKNOWN' || row.output?.error === 'BLENDER_OPERATION_UNKNOWN'), true, JSON.stringify(invokeReceipts).slice(0, 800));
    assert.equal(invokeReceipts.some(row => row.status === 'ok' && row.output?.status === 'ok'), true, JSON.stringify(invokeReceipts.map(row => ({ status: row.status, out: row.output?.status, reason: row.output?.reason ?? row.output?.failureCode }))));
    assert.equal(sawRecovery, true, 'recovery diagnostics were not returned to the Operator; files=' + [...stub.files.keys()].join(',') + ' stream=' + stream.slice(-800));
    assert.equal(stub.files.has('assets/application/scene.blend') || stub.files.has('assets/application/result.json'), true);
    assert.doesNotMatch(stream, /The owner requested an actual stored model/);
    assert.doesNotMatch(stream, /Use an authorized construction tool now/);
    assert.match(stream, /verifierad 3D-modell|Konstruktionen är ofullständig|status":"blocked"/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
