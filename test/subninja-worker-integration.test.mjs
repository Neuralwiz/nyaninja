import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../src/runner/worker-api.mjs', import.meta.url), 'utf8');
const preflight = await readFile(new URL('../src/runner/chat-route-and-preflight.mjs', import.meta.url), 'utf8');

test('chat runtime wires SubNinja model specialists into the shared Pattern Engine and agent tool registry', () => {
  assert.match(source, /createSubNinjaSpecialists, runSubNinjaReview/);
  assert.match(source, /specialists: subNinjaSpecialists/);
  assert.match(source, /name: 'subninja_review'/);
  assert.match(source, /patternEngine: runtime\.patternEngine, subNinja: runtime\.subNinja/);
  assert.match(source, /tool\.name === 'subninja_review'/);
  assert.ok(source.indexOf("if (missionLeaseLost) return { allowed: false, reason: 'MISSION_RUN_LEASE_LOST' }") <
    source.indexOf("if (tool.name === 'subninja_review') return subNinjaEnabled"));
  assert.match(source, /subNinjaEnabled,/);
  assert.match(preflight, /\.\.\.\(subNinjaEnabled \? \['agent\.review'\] : \[\]\)/);
  assert.match(source, /MAX_SUBNINJA_REVIEW_CALLS_PER_RUN = 2/);
  assert.match(source, /mission\.subninja_review_completed/);
});

test('committed multi-task Missions receive a parallel specialist preflight before dispatch', () => {
  const review = source.indexOf('Independently challenge the committed mission plan before execution');
  const dispatch = source.indexOf("commanderBridge.executeCommitted({", review);
  assert.ok(review > 0);
  assert.ok(dispatch > review);
  assert.match(source.slice(review, dispatch), /specialistIds: \['skeptic', 'architect', 'failure-hunter'\]/);
  assert.match(source.slice(review, dispatch), /maxParallelism: committedPlan\.maxParallelism/);
});

test('terminal batch is exposed to chat as a parallel diagnostic tool with no source-write capability', () => {
  const start = source.indexOf("name: 'terminal_batch'");
  const end = source.indexOf("const playtestFrameContent", start);
  assert.ok(start > 0 && end > start);
  const tool = source.slice(start, end);
  assert.match(tool, /risk: 'read'/);
  assert.match(tool, /process\.execute/);
  assert.match(tool, /workspace\.read/);
  assert.match(tool, /executeTerminalBatch/);
  assert.match(tool, /read-only/);
});
