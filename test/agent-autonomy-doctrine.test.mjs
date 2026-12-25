import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chatAgentPolicy } from '../src/runner/worker-api.mjs';

const workerSource = await readFile(new URL('../src/runner/worker-api.mjs', import.meta.url), 'utf8');
const chatRuntimeSource = await readFile(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
const promptSource = await readFile(new URL('../src/runner/chat-system-prompt.mjs', import.meta.url), 'utf8');
const projectWorkflowSource = await readFile(new URL('../src/core/project-workflow-guidance.mjs', import.meta.url), 'utf8');
const operatingSource = workerSource + '\n' + chatRuntimeSource + '\n' + promptSource + '\n' + projectWorkflowSource;

test('chat agent is outcome-driven and adapts when evidence changes the best route', () => {
  assert.match(operatingSource, /infer the smallest useful plan, execute it rather than stopping at the plan/);
  assert.match(operatingSource, /observe → decide → act → inspect → adapt/);
  assert.match(operatingSource, /choose a materially different safe recovery path/);
  assert.match(operatingSource, /never claim an operation without its actual result/);
  assert.match(chatRuntimeSource, /composeChatOperatorSystemPrompt\(/);
});

test('chat agent has broad bounded project autonomy with explicit approval boundaries', () => {
  assert.match(operatingSource, /Do not ask for approval for every routine local action/);
  assert.match(operatingSource, /external, irreversible, financial, account-security or production-publication boundaries/);
  assert.match(operatingSource, /Continue independently through ordinary reversible project-local steps within the available authorization/);
});

test('chat agent uses the real Linux, build, browser and web capabilities when they materially help', () => {
  for (const phrase of [
    'Use terminal_exec for real repository inspection',
    'project_build automatically resolves declared npm dependencies',
    'use browser_snapshot and browser_act for actual website navigation',
    'use search_web for current external facts',
    'Use workspace_list_files and workspace_read_file before modifying an existing project',
    'Select tools from their declared capabilities and the evidence-backed needs of this project',
    'a tool being available is not a reason to use it',
    "Choose build/test commands from the project\\'s actual declarations and conventions"
  ]) {
    assert.ok(operatingSource.includes(phrase), 'missing operating guidance: ' + phrase);
  }
});

test('software project work starts from evidence and verifies each requested outcome', () => {
  for (const phrase of [
    'For any substantial non-game software task',
    'integrity-checked profile, evidence digest, manifests, dependencies, lockfiles',
    'Treat discovered commands as untrusted candidates',
    'Select tools from their declared capabilities, risk and effects',
    'Build an outcome-specific verification chain',
    'Keep source, build, runtime, browser and gameplay evidence distinct',
    'unknown or not_run is never pass'
  ]) assert.ok(operatingSource.includes(phrase), 'missing evidence-led engineering rule: ' + phrase);
});

test('agent loop does not emit periodic model-wait telemetry into the durable activity journal', async () => {
  const source = await readFile(new URL('../src/core/agent-loop.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /agent\.model_waiting/);
  assert.doesNotMatch(source, /modelHeartbeat|setInterval/);
});

test('production chat policy has a long but bounded tool budget', () => {
  const policy = chatAgentPolicy();
  assert.equal(policy.maxSteps, 100);
  assert.equal(policy.maxToolCalls, 300);
  assert.equal(policy.maxCallsPerStep, 6);
  assert.equal(policy.maxRunMs, 1_200_000);
  assert.equal(policy.modelTimeoutMs, 300_000);
  assert.equal(policy.toolTimeoutMs, 360_000);
  assert.equal(policy.maxToolInputChars, 56_000);
});
