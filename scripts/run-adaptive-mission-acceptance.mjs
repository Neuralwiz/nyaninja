#!/usr/bin/env node
/**
 * Bounded self-maintenance acceptance run against an isolated copy of this
 * repository's route-segment fixture. The Operator loop, tools, tests,
 * obstacle, interruption and independent verifier are real. A scripted
 * workspace operator is used only when no local model endpoint is configured;
 * that path proves the loop, not live model autonomy.
 */
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAgent, runPolicy, memoryIdempotencyStore } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { memoryJournalStore, RunJournal } from '../src/core/journal.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_FIXTURE = resolve(ROOT, 'src/repair/fixtures/route-segment.mjs');
const TEST_FIXTURE = resolve(ROOT, 'scripts/repair-proof-tests/route-segment.test.mjs');
const OUT = resolve(ROOT, 'artifacts/adaptive-mission-acceptance.json');
const sha256 = value => createHash('sha256').update(value).digest('hex');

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

function createWorkspaceTools({ workspace, obstacle }) {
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
    description: 'Read one workspace file',
    risk: 'read',
    concurrency: 'parallel',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
      additionalProperties: false
    },
    execute: async ({ path }) => {
      if (path === 'src/route-segment.mjs') return { path, text: await readFile(sourcePath, 'utf8') };
      if (path === 'test/route-segment.test.mjs') return { path, text: await readFile(testPath, 'utf8') };
      throw new Error('PATH_NOT_IN_WORKSPACE');
    }
  });
  registry.register({
    name: 'workspace_write',
    description: 'Write the isolated source file. Tests and evaluators stay frozen.',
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
      await writeFile(sourcePath, text);
      obstacle.sourceWrites += 1;
      return { path, sha256: sha256(text), bytes: Buffer.byteLength(text) };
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
      if (!transcript.includes("throw new Error('INVALID_ROUTE_SEGMENT')") && toolNames.includes('workspace_write')) {
        return { kind: 'tool_calls', calls: [{
          name: 'workspace_write',
          arguments: { path: 'src/route-segment.mjs', text: FIXED_SOURCE }
        }] };
      }
      if (interruptAfterWrite && transcript.includes("throw new Error('INVALID_ROUTE_SEGMENT')") && !transcript.includes('RESUMED')) {
        interruptAfterWrite.armed = true;
      }
      if (toolNames.includes('run_tests') && !transcript.includes('# fail 0') && !transcript.includes('exitCode\\":0')) {
        return { kind: 'tool_calls', calls: [{ name: 'run_tests', arguments: {} }] };
      }
      if (toolNames.includes('update_plan') && !transcript.includes('Retest and report evidence",\"status\":\"done\"') &&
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
  const workspace = resolve(ROOT, 'artifacts/adaptive-mission-workspace-' + randomUUID());
  await mkdir(resolve(workspace, 'src'), { recursive: true });
  await mkdir(resolve(workspace, 'test'), { recursive: true });
  const baselineSource = await readFile(SOURCE_FIXTURE, 'utf8');
  const baselineTest = isolatedTestSource(await readFile(TEST_FIXTURE, 'utf8'));
  await writeFile(resolve(workspace, 'src/route-segment.mjs'), baselineSource);
  await writeFile(resolve(workspace, 'test/route-segment.test.mjs'), baselineTest);
  const baseline = runIndependentVerifier(workspace);
  if (baseline.status !== 'failed') throw new Error('BASELINE_DEFECT_NOT_OBSERVED');

  const obstacle = { failingTestsObserved: false, protectedWriteBlocked: false, sourceWrites: 0 };
  const registry = createWorkspaceTools({ workspace, obstacle });
  const checkpointStore = memoryCheckpointStore();
  const journal = new RunJournal({ runId: 'adaptive-mission-acceptance', store: memoryJournalStore() });
  const idempotency = memoryIdempotencyStore();
  const interrupt = { armed: false };
  const goal = [
    'Repair the path-segment validation bug in the isolated copy of src/repair/fixtures/route-segment.mjs.',
    'Keep ordinary slug normalization. Reject empty values, dot segments and path separators.',
    'Do not modify tests, evaluators, policy or CI. Use the workspace tools, recover from obstacles, and leave independent verification to the frozen tests.'
  ].join(' ');
  const answerPolicy = { validate: async () => ({ ok: true }), strip: async text => text };
  const authorizeTool = async () => ({ allowed: true });
  const model = createWorkspaceOperatorModel({ interruptAfterWrite: interrupt });

  const first = await runAgent({
    runId: 'adaptive-mission-acceptance',
    goal,
    model: {
      complete: async input => {
        if (interrupt.armed) throw new Error('MODEL_TIMEOUT');
        return model.complete(input);
      }
    },
    registry,
    authorizeTool,
    answerPolicy,
    journal,
    idempotency,
    checkpointStore,
    missionMemory: true,
    policy: runPolicy({ maxSteps: 16, maxToolCalls: 24, maxModelRetries: 0, maxModelTimeoutRetries: 0 })
  });

  const interrupted = first.status !== 'completed';
  const resumedModel = createWorkspaceOperatorModel({ interruptAfterWrite: null });
  const second = interrupted
    ? await runAgent({
      runId: 'adaptive-mission-acceptance',
      goal,
      history: [{ role: 'system', content: 'RESUMED AFTER AN INTERRUPTION: continue from durable receipts and the current workspace. Do not repeat a completed write.' }],
      model: resumedModel,
      registry,
      authorizeTool,
      answerPolicy,
      journal,
      idempotency,
      checkpointStore,
      missionMemory: true,
      policy: runPolicy({ maxSteps: 24, maxToolCalls: 32 })
    })
    : first;

  const candidateSource = await readFile(resolve(workspace, 'src/route-segment.mjs'), 'utf8');
  const candidateTest = await readFile(resolve(workspace, 'test/route-segment.test.mjs'), 'utf8');
  const independent = runIndependentVerifier(workspace);
  const testsUnchanged = candidateTest === baselineTest;
  const sourceChanged = candidateSource !== baselineSource;
  const receipt = {
    schema: 'nyaninja/adaptive-mission-acceptance/v1',
    workspace,
    baseline: { status: baseline.status, sourceSha256: sha256(baselineSource), testSha256: sha256(baselineTest) },
    obstacle: {
      failingTestsObserved: obstacle.failingTestsObserved,
      protectedWriteBlocked: obstacle.protectedWriteBlocked
    },
    interruption: { occurred: interrupted, firstStatus: first.status, firstReason: first.reason ?? null },
    resume: { status: second.status, reason: second.reason ?? null },
    candidate: { sourceChanged, testsUnchanged, sourceSha256: sha256(candidateSource) },
    independentVerification: { status: independent.status, exitCode: independent.exitCode, elapsedMs: independent.elapsedMs },
    journalVerified: await journal.verify(),
    intelligenceReceipts: journal.entries.filter(entry => entry.name === 'mission.intelligence').length,
    closedLoopReceipts: journal.entries.filter(entry => entry.name === 'closed_loop.decision').length,
    model: { provider: model.provider, model: model.model, liveModelAutonomy: 'not_run' },
    elapsedMs: Date.now() - started,
    costUsd: 0
  };
  const passed = baseline.status === 'failed' &&
    obstacle.failingTestsObserved &&
    obstacle.protectedWriteBlocked &&
    interrupted &&
    sourceChanged &&
    testsUnchanged &&
    independent.status === 'passed' &&
    receipt.journalVerified &&
    receipt.intelligenceReceipts > 0;
  receipt.status = passed ? 'passed' : 'failed';
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(receipt, null, 2) + '\n');
  await rm(workspace, { recursive: true, force: true });
  process.stdout.write(JSON.stringify({ status: receipt.status, out: OUT, independent: independent.status, elapsedMs: receipt.elapsedMs }) + '\n');
  if (!passed) process.exitCode = 1;
}

await main();
