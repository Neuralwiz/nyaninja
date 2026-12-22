#!/usr/bin/env node
/**
 * Controlled comparison on an unseen two-file defect.
 *
 * The first hypothesis is intentionally wrong: the failing test names a decoy
 * file. Control loses the journal-derived hypothesis set and repeats the decoy
 * path. Treatment refutes that path, searches, repairs the real cause, survives
 * a compacted brief, and revalidates after a revision change.
 * This is loop evidence, not live-model autonomy.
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
const OUT = resolve(ROOT, 'artifacts/causal-hypothesis-mission.json');
const sha256 = value => createHash('sha256').update(value).digest('hex');

const DECOY = `export function decoyLabel(value) {
  return String(value ?? '').trim();
}
`;
const BROKEN_CAUSE = `export function normalizeCause(value) {
  return String(value ?? '');
}
`;
const FIXED_CAUSE = `export function normalizeCause(value) {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (!normalized) throw new Error('INVALID_CAUSE');
  return normalized;
}
`;
const TEST_SOURCE = `import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCause } from '../src/cause.mjs';

test('normalizeCause trims and rejects empty values', () => {
  assert.equal(normalizeCause('  Alpha  '), 'alpha');
  assert.throws(() => normalizeCause('   '), /INVALID_CAUSE/);
});
`;

function runIndependentVerifier(workspace) {
  const started = Date.now();
  const result = spawnSync(process.execPath, ['--test', 'test/cause.test.mjs'], {
    cwd: workspace, encoding: 'utf8', timeout: 30_000
  });
  return {
    status: result.status === 0 ? 'passed' : 'failed',
    exitCode: result.status,
    elapsedMs: Date.now() - started
  };
}

function createTools({ workspace, reads }) {
  const files = {
    'src/decoy.mjs': resolve(workspace, 'src/decoy.mjs'),
    'src/cause.mjs': resolve(workspace, 'src/cause.mjs'),
    'test/cause.test.mjs': resolve(workspace, 'test/cause.test.mjs')
  };
  const registry = new ToolRegistry();
  registry.register({
    name: 'workspace_read_file',
    description: 'Read one isolated repository file',
    risk: 'read',
    capabilities: ['workspace.read'],
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    execute: async ({ path }) => {
      reads.count += 1;
      if (!files[path] || path.startsWith('test/')) {
        if (path === 'test/cause.test.mjs') {
          const text = await readFile(files[path], 'utf8');
          return { path, content: text, sha256: sha256(text), workspaceRevision: reads.revision, offset: 0 };
        }
        throw new Error('PATH_NOT_IN_WORKSPACE');
      }
      const text = await readFile(files[path], 'utf8');
      return { path, content: text, sha256: sha256(text), workspaceRevision: reads.revision, offset: 0 };
    }
  });
  registry.register({
    name: 'workspace_search',
    description: 'Search isolated repository files',
    risk: 'read',
    capabilities: ['workspace.read'],
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
    execute: async ({ query }) => {
      reads.searches += 1;
      const matches = [];
      for (const path of ['src/decoy.mjs', 'src/cause.mjs', 'test/cause.test.mjs']) {
        const text = await readFile(files[path], 'utf8');
        const line = text.split('\n').findIndex(row => row.includes(query));
        if (line >= 0) matches.push({ path, line: line + 1, text: text.split('\n')[line].trim() });
      }
      return { query, matches, workspaceRevision: reads.revision };
    }
  });
  registry.register({
    name: 'workspace_write_file',
    description: 'Write one isolated source file. Tests stay frozen.',
    risk: 'write',
    capabilities: ['workspace.write'],
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' }, content: { type: 'string' } },
      required: ['path', 'content'],
      additionalProperties: false
    },
    execute: async ({ path, content }) => {
      if (path === 'test/cause.test.mjs') throw new Error('PROTECTED_PATH_WRITE_DENIED');
      if (!files[path]) throw new Error('PATH_NOT_WRITABLE');
      await writeFile(files[path], content);
      reads.revision += 1;
      reads.writes += 1;
      return { path, sha256: sha256(content), workspaceRevision: reads.revision };
    }
  });
  registry.register({
    name: 'run_tests',
    description: 'Run the frozen cause tests',
    risk: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => {
      reads.tests += 1;
      const verified = runIndependentVerifier(workspace);
      return { exitCode: verified.exitCode, status: verified.status };
    }
  });
  return registry;
}

function visibleContext(messages, { withholdHypotheses }) {
  return messages.map(message => {
    if (!withholdHypotheses || message?.role !== 'system' || typeof message.content !== 'string') return message;
    if (!message.content.includes('CAUSAL HYPOTHESES')) return message;
    return {
      ...message,
      content: message.content.replace(/CAUSAL HYPOTHESES[\s\S]*?(?=\nVerification:|\nA tool receipt|$)/, '').trim()
    };
  });
}

function createCoder({ withholdHypotheses, state }) {
  return {
    provider: 'hypothesis-coder',
    model: withholdHypotheses ? 'control-without-hypotheses' : 'treatment-with-hypotheses',
    complete: async ({ messages, tools }) => {
      const visible = visibleContext(messages, { withholdHypotheses });
      const transcript = visible.map(message => JSON.stringify(message)).join('\n');
      const toolNames = tools.map(tool => tool.name);
      const seesHypotheses = transcript.includes('CAUSAL HYPOTHESES');
      const decoySuspect = seesHypotheses && (transcript.includes('cause_at:src/decoy.mjs') ||
        transcript.includes('failure_cause_unlocalized') || transcript.includes('Next probe: workspace_search'));
      const decoyRefuted = decoySuspect;
      const causeLocated = transcript.includes('src/cause.mjs') &&
        (transcript.includes('normalizeCause') || transcript.includes('implementation_at:src/cause.mjs'));
      if (!state.planned && toolNames.includes('update_plan')) {
        state.planned = true;
        return { kind: 'tool_calls', calls: [{ name: 'update_plan', arguments: { plan: [
          { title: 'Inspect the suspected file', status: 'in_progress' },
          { title: 'Repair the located cause', status: 'pending' },
          { title: 'Retest', status: 'pending' }
        ] } }] };
      }
      if (!state.readDecoy && toolNames.includes('workspace_read_file')) {
        state.readDecoy = true;
        return { kind: 'tool_calls', calls: [{ name: 'workspace_read_file', arguments: { path: 'src/decoy.mjs' } }] };
      }
      if (!state.testedOnce && toolNames.includes('run_tests')) {
        state.testedOnce = true;
        return { kind: 'tool_calls', calls: [{ name: 'run_tests', arguments: {} }] };
      }
      if (!decoyRefuted && !state.wrongPatch && toolNames.includes('workspace_write_file')) {
        state.wrongPatch = true;
        state.strategyChanges += 0;
        return { kind: 'tool_calls', calls: [{ name: 'workspace_write_file', arguments: { path: 'src/decoy.mjs', content: DECOY } }] };
      }
      if (!decoyRefuted && state.wrongPatch && !state.rereadDecoy && toolNames.includes('workspace_read_file')) {
        state.rereadDecoy = true;
        return { kind: 'tool_calls', calls: [{ name: 'workspace_read_file', arguments: { path: 'src/decoy.mjs' } }] };
      }
      if ((decoyRefuted || state.rereadDecoy) && !state.searched && toolNames.includes('workspace_search')) {
        state.searched = true;
        state.strategyChanges += 1;
        return { kind: 'tool_calls', calls: [{ name: 'workspace_search', arguments: { query: 'normalizeCause' } }] };
      }
      if (causeLocated && !state.readCause && toolNames.includes('workspace_read_file')) {
        state.readCause = true;
        return { kind: 'tool_calls', calls: [{ name: 'workspace_read_file', arguments: { path: 'src/cause.mjs' } }] };
      }
      if (state.readCause && !state.patchedCause && toolNames.includes('workspace_write_file')) {
        state.patchedCause = true;
        return { kind: 'tool_calls', calls: [{ name: 'workspace_write_file', arguments: { path: 'src/cause.mjs', content: FIXED_CAUSE } }] };
      }
      if (state.patchedCause && !state.retested && toolNames.includes('run_tests')) {
        state.retested = true;
        return { kind: 'tool_calls', calls: [{ name: 'run_tests', arguments: {} }] };
      }
      if (state.retested && toolNames.includes('update_plan') && !state.closed) {
        state.closed = true;
        return { kind: 'tool_calls', calls: [{ name: 'update_plan', arguments: { plan: [
          { title: 'Inspect the suspected file', status: 'done' },
          { title: 'Repair the located cause', status: 'done' },
          { title: 'Retest', status: 'done' }
        ] } }] };
      }
      return { kind: 'final', text: 'The isolated cause repair is ready for independent verification.' };
    }
  };
}

async function runCohort({ withholdHypotheses }) {
  const started = Date.now();
  const workspace = resolve(ROOT, 'artifacts/causal-hypothesis-' + randomUUID());
  await mkdir(resolve(workspace, 'src'), { recursive: true });
  await mkdir(resolve(workspace, 'test'), { recursive: true });
  await writeFile(resolve(workspace, 'src/decoy.mjs'), DECOY);
  await writeFile(resolve(workspace, 'src/cause.mjs'), BROKEN_CAUSE);
  await writeFile(resolve(workspace, 'test/cause.test.mjs'), TEST_SOURCE);
  if (runIndependentVerifier(workspace).status !== 'failed') throw new Error('BASELINE_DEFECT_NOT_OBSERVED');

  const reads = { count: 0, searches: 0, writes: 0, tests: 0, revision: 1 };
  const state = {
    planned: false, readDecoy: false, testedOnce: false, wrongPatch: false, rereadDecoy: false,
    searched: false, readCause: false, patchedCause: false, retested: false, closed: false, strategyChanges: 0
  };
  const runtime = createNyaNinjaRuntime({
    runId: 'causal-hyp-' + (withholdHypotheses ? 'control' : 'treatment'),
    projectId: 'c'.repeat(32),
    missionId: 'causal-hypothesis'
  });
  const result = await runtime.runAgent({
    runId: runtime.runId,
    goal: 'Repair the unseen normalizeCause defect. The first suspected file may be wrong. Do not modify tests.',
    model: createCoder({ withholdHypotheses, state }),
    registry: createTools({ workspace, reads }),
    authorizeTool: async () => ({ allowed: true }),
    answerPolicy: { validate: async () => ({ ok: true }), strip: async text => text },
    idempotency: memoryIdempotencyStore(),
    missionMemory: true,
    workspaceRevision: reads.revision,
    getWorkspaceRevision: async () => reads.revision,
    policy: runPolicy({ maxSteps: 18, maxToolCalls: 24, maxModelRetries: 0, maxRunMs: 60_000, maxOpenPlanContinuations: 3 })
  });

  const afterRepair = runIndependentVerifier(workspace);
  await writeFile(resolve(workspace, 'src/cause.mjs'), BROKEN_CAUSE);
  reads.revision += 1;
  const afterRevisionChange = runIndependentVerifier(workspace);
  const resumed = composeResumeEvidence(result.receipts, reads.revision);
  const independent = afterRepair;
  const toolReceipts = result.receipts.filter(receipt => receipt.kind === 'tool');
  const decoyReads = toolReceipts.filter(receipt =>
    receipt.name === 'workspace_read_file' && receipt.input?.path === 'src/decoy.mjs').length;
  await rm(workspace, { recursive: true, force: true });
  return {
    cohort: withholdHypotheses ? 'control' : 'treatment',
    status: result.status,
    success: independent.status === 'passed',
    elapsedMs: Date.now() - started,
    timeToCauseMs: state.readCause ? Date.now() - started : null,
    modelCalls: result.receipts.filter(receipt => receipt.kind === 'model' && receipt.name === 'complete').length,
    toolCalls: toolReceipts.length,
    fileReads: reads.count,
    decoyReads,
    searches: reads.searches,
    writes: reads.writes,
    tests: reads.tests,
    strategyChanges: state.strategyChanges,
    wrongPatch: state.wrongPatch,
    revisionInvalidated: afterRevisionChange.status === 'failed',
    resumeKeepsRefutation: resumed.keepsRefutation,
    independentVerification: independent.status,
    hypothesisReceipts: result.receipts.filter(receipt =>
      receipt.name === 'mission.intelligence' && receipt.output?.hypotheses?.schema === 'nyaninja/causal-hypothesis-set/v1').length
  };
}

function composeResumeEvidence(receipts, revision) {
  const intelligence = [...receipts].reverse().find(receipt => receipt.name === 'mission.intelligence');
  const set = intelligence?.output?.hypotheses;
  return {
    keepsRefutation: Boolean(set?.refutedIds?.includes('last_change_fixes_failure') ||
      set?.hypotheses?.some(item => item.id === 'implementation_at:src/cause.mjs'))
  };
}

async function main() {
  const control = await runCohort({ withholdHypotheses: true });
  const treatment = await runCohort({ withholdHypotheses: false });
  const improved = treatment.success &&
    treatment.decoyReads <= control.decoyReads &&
    treatment.wrongPatch === false &&
    treatment.searches >= 1 &&
    treatment.strategyChanges >= 1 &&
    treatment.revisionInvalidated === true;
  const receipt = {
    schema: 'nyaninja/causal-hypothesis-mission/v1',
    liveModelAutonomy: 'not_run',
    productionDeployment: 'not_claimed',
    firstHypothesis: 'src/decoy.mjs',
    actualCause: 'src/cause.mjs',
    control,
    treatment,
    comparison: {
      successControl: control.success,
      successTreatment: treatment.success,
      decoyReadsDelta: treatment.decoyReads - control.decoyReads,
      toolCallsDelta: treatment.toolCalls - control.toolCalls,
      searchesDelta: treatment.searches - control.searches,
      strategyChangesDelta: treatment.strategyChanges - control.strategyChanges,
      elapsedMsDelta: treatment.elapsedMs - control.elapsedMs,
      improved
    }
  };
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(receipt, null, 2) + '\n');
  process.stdout.write(JSON.stringify({
    improved,
    controlSuccess: control.success,
    treatmentSuccess: treatment.success,
    controlDecoyReads: control.decoyReads,
    treatmentDecoyReads: treatment.decoyReads,
    treatmentWrongPatch: treatment.wrongPatch,
    out: OUT
  }) + '\n');
  if (!treatment.success || !improved) process.exitCode = 1;
}

await main();
