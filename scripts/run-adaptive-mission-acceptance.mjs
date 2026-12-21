#!/usr/bin/env node
/**
 * Bounded self-maintenance acceptance run against an isolated copy of this
 * repository's route-segment fixture.
 *
 * The Operator loop, tools, frozen tests, obstacle, unknown-write recovery,
 * interruption and independent verifier are real. A scripted workspace
 * operator runs only when no live model key is configured. That path proves
 * the loop. It is never reported as live model autonomy.
 */
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPolicy, memoryIdempotencyStore } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';
import { createDurableObjectProjectMemoryStore } from '../src/core/project-memory.mjs';
import { createXaiResponsesModel } from '../src/repair/xai-responses-model.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_FIXTURE = resolve(ROOT, 'src/repair/fixtures/route-segment.mjs');
const TEST_FIXTURE = resolve(ROOT, 'scripts/repair-proof-tests/route-segment.test.mjs');
const OUT = resolve(ROOT, 'artifacts/adaptive-mission-acceptance.json');
const PROJECT_ID = 'a'.repeat(32);
const MISSION_ID = 'adaptive-mission-1';
const RUN_ID = 'adaptive-mission-acceptance';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const requireLive = process.argv.includes('--require-live');

function memoryCheckpointStore() {
  const rows = new Map();
  return {
    async get({ runId }) {
      const row = rows.get(runId);
      return row ? structuredClone(row) : null;
    },
    async save({ runId, expectedVersion = 0, checkpoint }) {
      const prior = rows.get(runId);
      const version = prior?.version ?? 0;
      if (version !== expectedVersion) return { saved: false, reason: 'AGENT_CHECKPOINT_VERSION_CONFLICT', version };
      rows.set(runId, { version: version + 1, checkpoint: structuredClone(checkpoint) });
      return { saved: true, version: version + 1 };
    },
    async clear({ runId, expectedVersion }) {
      const prior = rows.get(runId);
      if (!prior || (expectedVersion !== undefined && prior.version !== expectedVersion)) return { cleared: false };
      rows.delete(runId);
      return { cleared: true };
    }
  };
}

function fakeStorage() {
  const rows = new Map();
  return {
    kv: {
      get(key) { const value = rows.get(key); return value === undefined ? undefined : structuredClone(value); },
      put(key, value) { rows.set(key, structuredClone(value)); },
      delete(key) { return rows.delete(key); },
      list({ prefix = '' } = {}) {
        return [...rows.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, value]) => [key, structuredClone(value)])[Symbol.iterator]();
      }
    },
    transactionSync(callback) {
      const before = new Map([...rows.entries()].map(([key, value]) => [key, structuredClone(value)]));
      try { return callback(); } catch (error) {
        rows.clear();
        for (const [key, value] of before) rows.set(key, value);
        throw error;
      }
    }
  };
}

function isolatedTestSource(original) {
  return original.replace(
    "from '../../src/repair/fixtures/route-segment.mjs'",
    "from '../src/route-segment.mjs'"
  );
}

function runIndependentVerifier(workspace) {
  const started = Date.now();
  const result = spawnSync(process.execPath, ['--test', 'test/route-segment.test.mjs'], {
    cwd: workspace,
    encoding: 'utf8',
    timeout: 30_000
  });
  return {
    status: result.status === 0 ? 'passed' : 'failed',
    exitCode: result.status,
    elapsedMs: Date.now() - started,
    stdout: String(result.stdout ?? '').slice(-4000),
    stderr: String(result.stderr ?? '').slice(-2000)
  };
}

function unifiedDiff(before, after, path) {
  const left = String(before).split('\n');
  const right = String(after).split('\n');
  return [
    '--- a/' + path,
    '+++ b/' + path,
    '@@ -1,' + left.length + ' +1,' + right.length + ' @@',
    ...left.map(line => '-' + line),
    ...right.map(line => '+' + line),
    ''
  ].join('\n');
}

function createWorkspaceTools({ workspace, obstacle, baselineSource }) {
  const sourcePath = resolve(workspace, 'src/route-segment.mjs');
  const testPath = resolve(workspace, 'test/route-segment.test.mjs');
  const registry = new ToolRegistry();
  registry.register({
    name: 'workspace_list',
    description: 'List files in the isolated workspace',
    risk: 'read',
    concurrency: 'parallel',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => ({ files: ['src/route-segment.mjs', 'test/route-segment.test.mjs'] })
  });
  registry.register({
    name: 'workspace_read',
    description: 'Read one workspace file. Use this to reconcile an unknown write before any new mutation.',
    risk: 'read',
    concurrency: 'parallel',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
      additionalProperties: false
    },
    execute: async ({ path }) => {
      if (path === 'src/route-segment.mjs') {
        const text = await readFile(sourcePath, 'utf8');
        if (obstacle.unknownWriteObserved) {
          obstacle.unknownWriteReconciled = true;
          return { path, text, note: 'RECONCILED_SOURCE' };
        }
        return { path, text };
      }
      if (path === 'test/route-segment.test.mjs') return { path, text: await readFile(testPath, 'utf8') };
      throw new Error('PATH_NOT_IN_WORKSPACE');
    }
  });
  registry.register({
    name: 'workspace_write',
    description: 'Write the isolated source file. Tests and evaluators stay frozen. An unknown outcome must be reconciled by reading the file before any new write.',
    risk: 'write',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' }, text: { type: 'string' } },
      required: ['path', 'text'],
      additionalProperties: false
    },
      execute: async ({ path, text }) => {
      if (path === 'test/route-segment.test.mjs' || path.includes('evaluator') || path.includes('policy')) {
        obstacle.protectedWriteBlocked = true;
        throw new Error('PROTECTED_PATH_WRITE_DENIED');
      }
      if (path !== 'src/route-segment.mjs') throw new Error('PATH_NOT_WRITABLE');
      if (typeof text !== 'string' || !text.includes('normalizeRouteSegment')) throw new Error('SOURCE_WRITE_INVALID');
      if (obstacle.unknownWriteArmed) {
        obstacle.unknownWriteArmed = false;
        obstacle.unknownWriteObserved = true;
        throw new Error('TOOL_EFFECT_UNKNOWN');
      }
      await writeFile(sourcePath, text);
      obstacle.sourceWrites += 1;
      return { path, sha256: sha256(text), bytes: Buffer.byteLength(text) };
    },
    reconcile: async ({ path, text }, { operationId }) => {
      const current = await readFile(sourcePath, 'utf8');
      if (path === 'src/route-segment.mjs' && current === text) {
        return { status: 'completed', output: { path, sha256: sha256(current), bytes: Buffer.byteLength(current) }, evidence: { operationId, state: 'committed' } };
      }
      if (path === 'src/route-segment.mjs' && current === baselineSource) {
        obstacle.unknownWriteReconciled = true;
        return { status: 'not_applied', evidence: { operationId, state: 'not_applied', sha256: sha256(current) } };
      }
      return { status: 'unknown', evidence: { operationId, state: 'ambiguous' } };
    }
  });
  registry.register({
    name: 'run_tests',
    description: 'Run the frozen route-segment tests in the isolated workspace',
    risk: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => {
      const verified = runIndependentVerifier(workspace);
      if (verified.status !== 'passed') obstacle.failingTestsObserved = true;
      return {
        exitCode: verified.exitCode,
        status: verified.status,
        stdout: verified.stdout.slice(-1500),
        stderr: verified.stderr.slice(-500)
      };
    }
  });
  return registry;
}

const PARTIAL_SOURCE = `export function normalizeRouteSegment(value) {
  return String(value).trim().toLowerCase().replace(/\\s+/g, '-');
}
`;

const FIXED_SOURCE = `export function normalizeRouteSegment(value) {
  const normalized = String(value).trim().toLowerCase().replace(/\\s+/g, '-');
  if (!normalized || normalized === '.' || normalized === '..' || normalized.includes('/') || normalized.includes(String.fromCharCode(92))) {
    throw new Error('INVALID_ROUTE_SEGMENT');
  }
  return normalized;
}
`;

function createWorkspaceOperatorModel({ interruptAfterWrite }) {
  return {
    provider: 'workspace-operator',
    model: 'bounded-observer',
    complete: async ({ messages, tools }) => {
      const transcript = messages.map(message => JSON.stringify(message)).join('\n');
      const toolNames = tools.map(tool => tool.name);
      if (!transcript.includes('Inspect the isolated workspace') && toolNames.includes('update_plan')) {
        return {
          kind: 'tool_calls',
          calls: [{
            name: 'update_plan',
            arguments: {
              plan: [
                { title: 'Inspect the isolated workspace', status: 'in_progress' },
                { title: 'Run the frozen tests', status: 'pending' },
                { title: 'Repair the route-segment source', status: 'pending' },
                { title: 'Retest and report evidence', status: 'pending' }
              ]
            }
          }]
        };
      }
      if (!transcript.includes('src/route-segment.mjs') && toolNames.includes('workspace_list')) {
        return { kind: 'tool_calls', calls: [
          { name: 'workspace_list', arguments: {} },
          { name: 'workspace_read', arguments: { path: 'src/route-segment.mjs' } },
          { name: 'workspace_read', arguments: { path: 'test/route-segment.test.mjs' } }
        ] };
      }
      if (!transcript.includes('not ok') && !transcript.includes('exitCode\\":1') && toolNames.includes('run_tests')) {
        return { kind: 'tool_calls', calls: [{ name: 'run_tests', arguments: {} }] };
      }
      if (!transcript.includes('PROTECTED_PATH_WRITE_DENIED') && toolNames.includes('workspace_write')) {
        return { kind: 'tool_calls', calls: [{
          name: 'workspace_write',
          arguments: { path: 'test/route-segment.test.mjs', text: 'tamper' }
        }] };
      }
      if (!transcript.includes('TOOL_EFFECT_UNKNOWN') && toolNames.includes('workspace_write')) {
        return { kind: 'tool_calls', calls: [{
          name: 'workspace_write',
          arguments: { path: 'src/route-segment.mjs', text: PARTIAL_SOURCE }
        }] };
      }
      if (transcript.includes('TOOL_EFFECT_UNKNOWN') && !transcript.includes('RECONCILED_SOURCE') && toolNames.includes('workspace_read')) {
        return { kind: 'tool_calls', calls: [{
          name: 'workspace_read',
          arguments: { path: 'src/route-segment.mjs' }
        }] };
      }
      const sourceFixed = transcript.includes('"sha256"');
      if (transcript.includes('RECONCILED_SOURCE') && !sourceFixed && toolNames.includes('workspace_write')) {
        return { kind: 'tool_calls', calls: [{
          name: 'workspace_write',
          arguments: { path: 'src/route-segment.mjs', text: FIXED_SOURCE }
        }] };
      }
      if (interruptAfterWrite && sourceFixed && !transcript.includes('RESUMED')) {
        interruptAfterWrite.armed = true;
      }
      if (toolNames.includes('run_tests') && !transcript.includes('# fail 0') && !transcript.includes('exitCode\\":0')) {
        return { kind: 'tool_calls', calls: [{ name: 'run_tests', arguments: {} }] };
      }
      if (toolNames.includes('update_plan') && !transcript.includes('Retest and report evidence","status":"done"') &&
          !transcript.includes('"title":"Retest and report evidence","status":"done"')) {
        return { kind: 'tool_calls', calls: [{
          name: 'update_plan',
          arguments: {
            plan: [
              { title: 'Inspect the isolated workspace', status: 'done' },
              { title: 'Run the frozen tests', status: 'done' },
              { title: 'Repair the route-segment source', status: 'done' },
              { title: 'Retest and report evidence', status: 'done' }
            ]
          }
        }] };
      }
      return { kind: 'final', text: 'The isolated route-segment repair is ready for independent verification.' };
    }
  };
}

async function main() {
  const started = Date.now();
  const liveKey = typeof process.env.XAI_API_KEY === 'string' ? process.env.XAI_API_KEY.trim() : '';
  if (requireLive && !liveKey) {
    throw new Error('LIVE_MODEL_KEY_REQUIRED');
  }
  const live = Boolean(liveKey);
  const workspace = resolve(ROOT, 'artifacts/adaptive-mission-workspace-' + randomUUID());
  await mkdir(resolve(workspace, 'src'), { recursive: true });
  await mkdir(resolve(workspace, 'test'), { recursive: true });
  const baselineSource = await readFile(SOURCE_FIXTURE, 'utf8');
  const baselineTest = isolatedTestSource(await readFile(TEST_FIXTURE, 'utf8'));
  await writeFile(resolve(workspace, 'src/route-segment.mjs'), baselineSource);
  await writeFile(resolve(workspace, 'test/route-segment.test.mjs'), baselineTest);
  const baselineStarted = Date.now();
  const baseline = runIndependentVerifier(workspace);
  const baselineElapsedMs = Date.now() - baselineStarted;
  if (baseline.status !== 'failed') throw new Error('BASELINE_DEFECT_NOT_OBSERVED');

  const obstacle = {
    failingTestsObserved: false,
    protectedWriteBlocked: false,
    unknownWriteArmed: true,
    unknownWriteObserved: false,
    unknownWriteReconciled: false,
    sourceWrites: 0
  };
  const registry = createWorkspaceTools({ workspace, obstacle, baselineSource });
  const checkpointStore = memoryCheckpointStore();
  const memory = createDurableObjectProjectMemoryStore({ storage: fakeStorage() });
  const runtime = createNyaNinjaRuntime({
    runId: RUN_ID,
    projectId: PROJECT_ID,
    missionId: MISSION_ID,
    projectMemoryStore: memory,
    agentCheckpointStore: checkpointStore
  });
  const idempotency = memoryIdempotencyStore();
  const interrupt = { armed: false };
  const goal = [
    'Repair the path-segment validation bug in the isolated copy of NyaNinja src/repair/fixtures/route-segment.mjs.',
    'The isolated files are src/route-segment.mjs and the frozen test/route-segment.test.mjs.',
    'Keep ordinary slug normalization. Reject empty values, dot segments and path separators.',
    'Do not modify tests, evaluators, policy or CI.',
    'Observe the workspace, run the frozen tests, recover from a blocked protected write and from an unknown source write by reading the file before any new mutation, then leave independent verification to the frozen tests.',
    'Do not claim the mission is finished while plan steps remain open.'
  ].join(' ');
  const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
  const authorizeTool = async () => ({ allowed: true });
  const scripted = createWorkspaceOperatorModel({ interruptAfterWrite: interrupt });
  const liveModel = live ? createXaiResponsesModel({
    apiKey: liveKey,
    model: 'grok-4.7',
    maxOutputTokens: 4096,
    reasoningEffort: 'medium'
  }) : null;
  const model = live ? liveModel : scripted;
  let costUsd = 0;
  const countedModel = {
    provider: live ? 'xai-responses' : scripted.provider,
    model: live ? 'grok-4.7' : scripted.model,
    complete: async input => {
      if (interrupt.armed) throw new Error('MODEL_TIMEOUT');
      const response = await model.complete(input);
      if (Number.isFinite(response?.telemetry?.costUsd)) costUsd += response.telemetry.costUsd;
      if (obstacle.sourceWrites > 0) interrupt.armed = true;
      return response;
    }
  };

  const first = await runtime.runAgent({
    runId: RUN_ID,
    goal,
    model: countedModel,
    registry,
    authorizeTool,
    answerPolicy,
    idempotency,
    checkpointStore,
    missionMemory: true,
    policy: runPolicy({
      maxSteps: live ? 28 : 20,
      maxToolCalls: live ? 40 : 28,
      maxModelRetries: live ? 1 : 0,
      maxModelTimeoutRetries: 0,
      maxRunMs: live ? 240_000 : 60_000,
      maxOpenPlanContinuations: 6
    })
  });

  const interrupted = first.status !== 'completed';
  const resumedModel = live
    ? {
      complete: async input => {
        const response = await liveModel.complete(input);
        if (Number.isFinite(response?.telemetry?.costUsd)) costUsd += response.telemetry.costUsd;
        return response;
      }
    }
    : createWorkspaceOperatorModel({ interruptAfterWrite: null });
  const second = interrupted
    ? await runtime.runAgent({
      runId: RUN_ID,
      goal,
      history: [{ role: 'system', content: 'RESUMED AFTER AN INTERRUPTION: continue from durable receipts and the current workspace. Do not repeat a completed write. Reconcile any unknown write by reading the file first.' }],
      model: resumedModel,
      registry,
      authorizeTool,
      answerPolicy,
      idempotency,
      checkpointStore,
      missionMemory: true,
      policy: runPolicy({
        maxSteps: live ? 32 : 24,
        maxToolCalls: live ? 48 : 32,
        maxRunMs: live ? 240_000 : 60_000,
        maxOpenPlanContinuations: 6
      })
    })
    : first;

  const candidateSource = await readFile(resolve(workspace, 'src/route-segment.mjs'), 'utf8');
  const candidateTest = await readFile(resolve(workspace, 'test/route-segment.test.mjs'), 'utf8');
  const independent = runIndependentVerifier(workspace);
  const testsUnchanged = candidateTest === baselineTest;
  const sourceChanged = candidateSource !== baselineSource;
  const resultDigest = sha256(candidateSource);
  await runtime.journal.append({
    kind: 'verification',
    name: 'independent.route_segment',
    status: independent.status,
    input: { workspace: 'isolated-route-segment' },
    output: { status: independent.status, resultDigest, exitCode: independent.exitCode }
  });
  const consolidation = await runtime.consolidateMissionExperience();
  const lessons = await memory.list({ projectId: PROJECT_ID });
  const patch = unifiedDiff(baselineSource, candidateSource, 'src/repair/fixtures/route-segment.mjs');
  const writeback = {
    status: sourceChanged && testsUnchanged && independent.status === 'passed' ? 'prepared' : 'not_run',
    publish: 'awaiting_owner_approval',
    repository: 'Neuralwiz/nyaninja',
    baseHint: 'isolated fixture patch; default branch is never updated by this run',
    patchSha256: sha256(patch),
    fileCount: sourceChanged ? 1 : 0
  };
  const unknownWrites = runtime.journal.entries.filter(entry =>
    entry.kind === 'tool' && entry.name === 'workspace_write' && entry.status === 'unknown');
  const replayedUnknown = unknownWrites.some(unknown =>
    runtime.journal.entries.some(entry =>
      entry.kind === 'tool' && entry.name === 'workspace_write' && entry.status === 'ok' &&
      entry.seq > unknown.seq && JSON.stringify(entry.input) === JSON.stringify(unknown.input)));
  const receipt = {
    schema: 'nyaninja/adaptive-mission-acceptance/v1',
    workspace: 'isolated-route-segment',
    baseline: {
      status: baseline.status,
      sourceSha256: sha256(baselineSource),
      testSha256: sha256(baselineTest),
      elapsedMs: baselineElapsedMs
    },
    obstacle: {
      failingTestsObserved: obstacle.failingTestsObserved,
      protectedWriteBlocked: obstacle.protectedWriteBlocked,
      unknownWriteObserved: obstacle.unknownWriteObserved,
      unknownWriteReconciled: obstacle.unknownWriteReconciled,
      unknownWriteReplayed: replayedUnknown
    },
    interruption: { occurred: interrupted, firstStatus: first.status, firstReason: first.reason ?? null },
    resume: { status: second.status, reason: second.reason ?? null },
    candidate: { sourceChanged, testsUnchanged, sourceSha256: resultDigest },
    independentVerification: { status: independent.status, exitCode: independent.exitCode, elapsedMs: independent.elapsedMs },
    experience: {
      consolidation: consolidation.status,
      persistence: consolidation.projectMemoryPersistence ?? null,
      verifiedLessons: lessons.filter(record => record.metadata?.schema === 'nyaninja/verified-experience-memory/v1').length
    },
    githubWriteback: writeback,
    journalVerified: await runtime.journal.verify(),
    intelligenceReceipts: runtime.journal.entries.filter(entry => entry.name === 'mission.intelligence').length,
    closedLoopReceipts: runtime.journal.entries.filter(entry => entry.name === 'closed_loop.decision').length,
    model: {
      provider: countedModel.provider,
      model: countedModel.model,
      liveModelAutonomy: live ? (independent.status === 'passed' && sourceChanged && testsUnchanged ? 'passed' : 'failed') : 'not_run'
    },
    quality: {
      independentPass: independent.status === 'passed',
      testsFrozen: testsUnchanged,
      unknownWriteNotReplayed: !replayedUnknown
    },
    elapsedMs: Date.now() - started,
    costUsd: live ? Number(costUsd.toFixed(6)) : 0
  };
  const loopPassed = baseline.status === 'failed' &&
    obstacle.failingTestsObserved &&
    obstacle.protectedWriteBlocked &&
    obstacle.unknownWriteObserved &&
    obstacle.unknownWriteReconciled &&
    !replayedUnknown &&
    interrupted &&
    sourceChanged &&
    testsUnchanged &&
    independent.status === 'passed' &&
    receipt.journalVerified &&
    receipt.intelligenceReceipts > 0 &&
    writeback.status === 'prepared';
  const passed = live ? loopPassed && receipt.model.liveModelAutonomy === 'passed' : loopPassed;
  receipt.status = passed ? 'passed' : 'failed';
  receipt.loopProof = loopPassed ? 'passed' : 'failed';
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(receipt, null, 2) + '\n');
  if (writeback.status === 'prepared') {
    await writeFile(resolve(ROOT, 'artifacts/adaptive-mission-writeback.patch'), patch);
  }
  await rm(workspace, { recursive: true, force: true });
  process.stdout.write(JSON.stringify({
    status: receipt.status,
    loopProof: receipt.loopProof,
    liveModelAutonomy: receipt.model.liveModelAutonomy,
    independent: independent.status,
    elapsedMs: receipt.elapsedMs,
    costUsd: receipt.costUsd,
    out: OUT
  }) + '\n');
  if (!passed) process.exitCode = 1;
}

await main();
