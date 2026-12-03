import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('chat agent is outcome-driven and adapts its plan instead of following a rigid checklist', async () => {
  const source = await readFile(new URL('../src/runner/worker-api.mjs', import.meta.url), 'utf8');
  assert.match(source, /Operate by mission outcomes, not a rigid checklist/);
  assert.match(source, /adapt it whenever tool results, failures or new evidence change the best route/);
  assert.match(source, /Skip irrelevant steps/);
});

test('chat agent has bounded autonomy for ordinary project-local work without approval spam', async () => {
  const source = await readFile(new URL('../src/runner/worker-api.mjs', import.meta.url), 'utf8');
  assert.match(source, /Do not ask for permission for every ordinary step/);
  assert.match(source, /external, irreversible, financial, account-security or production-publication boundary/);
  assert.match(source, /available tool authorization/);
});

test('chat agent observes outcomes, recovers intelligently and grounds every completion claim', async () => {
  const source = await readFile(new URL('../src/runner/worker-api.mjs', import.meta.url), 'utf8');
  assert.match(source, /observe → decide → act → inspect-result → adapt/);
  assert.match(source, /choose a materially different safe approach/);
  assert.match(source, /without the corresponding tool result or authoritative evidence/);
});

test('chat agent uses browser, Linux, web and visual tools when they materially help', async () => {
  const source = await readFile(new URL('../src/runner/worker-api.mjs', import.meta.url), 'utf8');
  for (const phrase of ['use Linux for real file', 'use Browser Run to inspect', 'use web search for current external facts', 'screenshots and visual reasoning']) {
    assert.ok(source.includes(phrase), 'missing operating guidance: ' + phrase);
  }
  assert.match(source, /maxSteps: 60, maxToolCalls: 120/);
});
