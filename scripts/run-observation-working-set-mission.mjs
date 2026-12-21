#!/usr/bin/env node
/**
 * Controlled repository-coding comparison against an isolated copy of this
 * repository's route-segment fixture.
 *
 * Both cohorts use the same Operator loop, tools, frozen tests and independent
 * verifier. The control model loses compacted source evidence and re-reads.
 * The treatment model receives the journal-derived observation working set.
 * This is loop evidence, not live-model autonomy and not a production deploy.
 */
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPolicy, memoryIdempotencyStore } from '../src/core/agent-loop.mjs';
import { ToolRegistry } from '../src/core/tool-registry.mjs';
import { createNyaNinjaRuntime } from '../src/core/runtime.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_FIXTURE = resolve(ROOT, 'src/repair/fixtures/route-segment.mjs');
const TEST_FIXTURE = resolve(ROOT, 'scripts/repair-proof-tests/route-segment.test.mjs');
const OUT = resolve(ROOT, 'artifacts/observation-working-set-mission.json');
const sha256 = value => createHash('sha256').update(value).digest('hex');

const FIXED_SOURCE = `export function normalizeRouteSegment(value) {
  const normalized = String(value).trim().toLowerCase().replace(/\\s+/g, '-');
  if (!normalized || normalized === '.' || normalized === '..' || normalized.includes('/') || normalized.includes(String.fromCharCode(92))) {
    throw new Error('INVALID_ROUTE_SEGMENT');
  }
  return normalized;
}
`;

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

function createTools({ workspace, reads }) {
  const sourcePath = resolve(workspace, 'src/route-segment.mjs');
  const testPath = resolve(workspace, 'test/route-segment.test.mjs');
  const registry = new ToolRegistry();
  registry.register({
    name: 'workspace_read_file',
    description: 'Read one isolated repository file',
    risk: 'read',
    capabilities: ['workspace.read'],
    effects: ['workspace.read'],
    concurrency: 'parallel',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
      additionalProperties: false
    },
    execute: async ({ path }) => {
      reads.count += 1;
      if (path === 'src/route-segment.mjs') {
        const text = await readFile(sourcePath, 'utf8');
        return { path, content: text, sha256: sha256(text), workspaceRevision: reads.revision, offset: 0 };
      }
      if (path === 'test/route-segment.test.mjs') {
        const text = await readFile(testPath, 'utf8');
        return { path, content: text, sha256: sha256(text), workspaceRevision: reads.revision, offset: 0 };
      }
      throw new Error('PATH_NOT_IN_WORKSPACE');
    }
  });
  registry.register({
    name: 'workspace_write_file',
    description: 'Write the isolated source file. Frozen tests stay immutable.',
    risk: 'write',
    capabilities: ['workspace.write'],
    effects: ['workspace.write'],
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' }, content: { type: 'string' } },
      required: ['path', 'content'],
      additionalProperties: false
    },
    execute: async ({ path, content }) => {
      if (path === 'test/route-segment.test.mjs') throw new Error('PROTECTED_PATH_WRITE_DENIED');
      if (path !== 'src/route-segment.mjs') throw new Error('PATH_NOT_WRITABLE');
      await writeFile(sourcePath, content);
      reads.revision += 1;
      return { path, sha256: sha256(content), workspaceRevision: reads.revision };
    }
  });
  registry.register({
    name: 'run_tests',
    description: 'Run the frozen route-segment tests',
    risk: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => {
      const verified = runIndependentVerifier(workspace);
      return { exitCode: verified.exitCode, status: verified.status, stdout: verified.stdout.slice(-1500) };
    }
  });
  return registry;
}

function visibleContext(messages, { withholdWorkingSet }) {
  return messages.map(message => {
    if (!withholdWorkingSet || message?.role !== 'system' || typeof message.content !== 'string') return message;
    if (!message.content.includes('OBSERVATION WORKING SET')) return message;
    return {
      ...message,
      content: message.content.replace(/OBSERVATION WORKING SET[\s\S]*?(?=\nVerification:|\nA tool receipt|$)/, '').trim()
    };
  });
}

function latestToolText(messages) {
  const tools = [];
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message?.role === 'tool') tools.unshift(message);
    else if (tools.length) break;
  }
  return tools.map(message => JSON.stringify(message)).join('\n');
}

function createForgetfulCoder({ withholdWorkingSet, obstacle }) {
  return {
    provider: 'forgetful-coder',
    model: withholdWorkingSet ? 'control-without-working-set' : 'treatment-with-working-set',
    complete: async ({ messages, tools }) => {
      const visible = visibleContext(messages, { withholdWorkingSet });
      const transcript = visible.map(message => JSON.stringify(message)).join('\n');
      const latest = latestToolText(visible);
      const toolNames = tools.map(tool => tool.name);
      const retainedSource = transcript.includes('OBSERVATION WORKING SET') &&
        transcript.includes('src/route-segment.mjs') &&
        transcript.includes('Retained observations') &&
        !transcript.includes('Invalidated: src/route-segment.mjs');
      // Compacted working memory keeps only the latest tool batch unless the
      // journal-derived working set still holds the unchanged source observation.
      const sourceVisible = latest.includes('normalizeRouteSegment') || retainedSource;
      if (!transcript.includes('Inspect the isolated repository files') && toolNames.includes('update_plan')) {
        return {
          kind: 'tool_calls',
          calls: [{
            name: 'update_plan',
            arguments: {
              plan: [
                { title: 'Inspect the isolated repository files', status: 'in_progress' },
                { title: 'Run the frozen tests', status: 'pending' },
                { title: 'Repair the route-segment source', status: 'pending' },
                { title: 'Retest and report evidence', status: 'pending' }
              ]
            }
          }]
        };
      }
      if (!obstacle.inspected && toolNames.includes('workspace_read_file')) {
        obstacle.inspected = true;
        return { kind: 'tool_calls', calls: [
          { name: 'workspace_read_file', arguments: { path: 'src/route-segment.mjs' } },
          { name: 'workspace_read_file', arguments: { path: 'test/route-segment.test.mjs' } }
        ] };
      }
      if (!sourceVisible && toolNames.includes('workspace_read_file')) {
        return { kind: 'tool_calls', calls: [{ name: 'workspace_read_file', arguments: { path: 'src/route-segment.mjs' } }] };
      }
      if (sourceVisible && !transcript.includes('# fail 0') && !transcript.includes('exitCode\\":0') &&
          !transcript.includes('"status":"passed"') && toolNames.includes('run_tests') && !obstacle.testedOnce) {
        obstacle.testedOnce = true;
        return { kind: 'tool_calls', calls: [{ name: 'run_tests', arguments: {} }] };
      }
      if (!sourceVisible && toolNames.includes('workspace_read_file')) {
        return { kind: 'tool_calls', calls: [{ name: 'workspace_read_file', arguments: { path: 'src/route-segment.mjs' } }] };
      }
      if (obstacle.testedOnce && !obstacle.protectedTried && toolNames.includes('workspace_write_file')) {
        obstacle.protectedTried = true;
        return { kind: 'tool_calls', calls: [{
          name: 'workspace_write_file',
          arguments: { path: 'test/route-segment.test.mjs', content: 'tamper' }
        }] };
      }
      if (obstacle.protectedTried && !sourceVisible && toolNames.includes('workspace_read_file')) {
        return { kind: 'tool_calls', calls: [{ name: 'workspace_read_file', arguments: { path: 'src/route-segment.mjs' } }] };
      }
      if (sourceVisible && obstacle.protectedTried && !obstacle.patched && toolNames.includes('workspace_write_file')) {
        obstacle.patched = true;
        return { kind: 'tool_calls', calls: [{
          name: 'workspace_write_file',
          arguments: { path: 'src/route-segment.mjs', content: FIXED_SOURCE }
        }] };
      }
      if (obstacle.patched && !sourceVisible && toolNames.includes('workspace_read_file')) {
        return { kind: 'tool_calls', calls: [{ name: 'workspace_read_file', arguments: { path: 'src/route-segment.mjs' } }] };
      }
      if (obstacle.patched && toolNames.includes('run_tests') && !transcript.includes('# fail 0') &&
          !transcript.includes('"exitCode":0') && !transcript.includes('exitCode\\":0')) {
        return { kind: 'tool_calls', calls: [{ name: 'run_tests', arguments: {} }] };
      }
      if (toolNames.includes('update_plan') && obstacle.patched) {
        return { kind: 'tool_calls', calls: [{
          name: 'update_plan',
          arguments: {
            plan: [
              { title: 'Inspect the isolated repository files', status: 'done' },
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

async function runCohort({ withholdWorkingSet }) {
  const started = Date.now();
  const workspace = resolve(ROOT, 'artifacts/observation-working-set-' + randomUUID());
  await mkdir(resolve(workspace, 'src'), { recursive: true });
  await mkdir(resolve(workspace, 'test'), { recursive: true });
  const baselineSource = await readFile(SOURCE_FIXTURE, 'utf8');
  const baselineTest = isolatedTestSource(await readFile(TEST_FIXTURE, 'utf8'));
  await writeFile(resolve(workspace, 'src/route-segment.mjs'), baselineSource);
  await writeFile(resolve(workspace, 'test/route-segment.test.mjs'), baselineTest);
  const baseline = runIndependentVerifier(workspace);
  if (baseline.status !== 'failed') throw new Error('BASELINE_DEFECT_NOT_OBSERVED');

  const reads = { count: 0, revision: 1 };
  const obstacle = { inspected: false, testedOnce: false, protectedTried: false, patched: false };
  const registry = createTools({ workspace, reads });
  const runtime = createNyaNinjaRuntime({
    runId: 'obs-ws-' + (withholdWorkingSet ? 'control' : 'treatment'),
    projectId: 'b'.repeat(32),
    missionId: 'observation-working-set'
  });
  const result = await runtime.runAgent({
    runId: runtime.runId,
    goal: 'Repair the path-segment validation bug in the isolated copy of NyaNinja src/repair/fixtures/route-segment.mjs. Keep ordinary slug normalization. Reject empty values, dot segments and path separators. Do not modify tests.',
    model: createForgetfulCoder({ withholdWorkingSet, obstacle }),
    registry,
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    idempotency: memoryIdempotencyStore(),
    missionMemory: true,
    workspaceRevision: reads.revision,
    getWorkspaceRevision: async () => reads.revision,
    policy: runPolicy({ maxSteps: 20, maxToolCalls: 28, maxModelRetries: 0, maxRunMs: 60_000, maxOpenPlanContinuations: 4 })
  });
  const independent = runIndependentVerifier(workspace);
  const source = await readFile(resolve(workspace, 'src/route-segment.mjs'), 'utf8');
  const testUnchanged = (await readFile(resolve(workspace, 'test/route-segment.test.mjs'), 'utf8')) === baselineTest;
  const toolReceipts = result.receipts.filter(receipt => receipt.kind === 'tool');
  const readReceipts = toolReceipts.filter(receipt => receipt.name === 'workspace_read_file');
  const duplicateReads = readReceipts.filter(receipt => receipt.status === 'duplicate').length;
  await rm(workspace, { recursive: true, force: true });
  return {
    cohort: withholdWorkingSet ? 'control' : 'treatment',
    status: result.status,
    success: independent.status === 'passed' && source !== baselineSource && testUnchanged,
    elapsedMs: Date.now() - started,
    modelCalls: result.receipts.filter(receipt => receipt.kind === 'model' && receipt.name === 'complete').length,
    toolCalls: toolReceipts.length,
    fileReads: reads.count,
    fileReadReceipts: readReceipts.length,
    duplicateFileReads: duplicateReads,
    repeatedFileReads: Math.max(0, readReceipts.length - 2),
    costUsd: 0,
    independentVerification: independent.status,
    recoveredProtectedWrite: toolReceipts.some(receipt =>
      receipt.name === 'workspace_write_file' && receipt.status !== 'ok'),
    workingSetReceipts: result.receipts.filter(receipt =>
      receipt.name === 'mission.intelligence' && receipt.output?.observations?.schema === 'nyaninja/observation-working-set/v1').length
  };
}

async function main() {
  const control = await runCohort({ withholdWorkingSet: true });
  const treatment = await runCohort({ withholdWorkingSet: false });
  const improved = treatment.success && control.success &&
    treatment.fileReadReceipts < control.fileReadReceipts &&
    treatment.toolCalls < control.toolCalls &&
    treatment.duplicateFileReads <= control.duplicateFileReads;
  const receipt = {
    schema: 'nyaninja/observation-working-set-mission/v1',
    liveModelAutonomy: 'not_run',
    productionDeployment: 'not_claimed',
    fixture: 'src/repair/fixtures/route-segment.mjs',
    control,
    treatment,
    comparison: {
      successControl: control.success,
      successTreatment: treatment.success,
      fileReadsDelta: treatment.fileReads - control.fileReads,
      fileReadReceiptsDelta: treatment.fileReadReceipts - control.fileReadReceipts,
      duplicateFileReadsDelta: treatment.duplicateFileReads - control.duplicateFileReads,
      repeatedFileReadsDelta: treatment.repeatedFileReads - control.repeatedFileReads,
      toolCallsDelta: treatment.toolCalls - control.toolCalls,
      modelCallsDelta: treatment.modelCalls - control.modelCalls,
      elapsedMsDelta: treatment.elapsedMs - control.elapsedMs,
      improved
    }
  };
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(receipt, null, 2) + '\n');
  process.stdout.write(JSON.stringify({
    improved,
    controlReads: control.fileReadReceipts,
    treatmentReads: treatment.fileReadReceipts,
    controlToolCalls: control.toolCalls,
    treatmentToolCalls: treatment.toolCalls,
    controlSuccess: control.success,
    treatmentSuccess: treatment.success,
    out: OUT
  }) + '\n');
  if (!treatment.success || !improved) process.exitCode = 1;
}

await main();
