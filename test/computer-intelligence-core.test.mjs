import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { composeObservationWorkingSet, formatObservationWorkingSet } from '../src/core/investigation-target.mjs';
import { composeComputerKnowledge } from '../src/core/computer-working-set.mjs';
import { composeMissionIntelligence } from '../src/core/closed-loop-decision.mjs';
import { shouldAttachScreenshot } from '../src/adapters/browser/browser-tools.mjs';
import { resolveBrowserHandoffId } from '../src/runner/browser-handoff-target.mjs';

const digest = 'a'.repeat(64);

test('computer observations change the next Mission action and appear in the working set', () => {
  const snapshot = {
    id: 'b1', kind: 'tool', name: 'browser_snapshot', status: 'ok',
    output: {
      url: 'https://example.com/login',
      authState: { state: 'needs_sign_in', domain: 'example.com', requiresTakeover: true },
      observation: { digest, screenshotDigest: 'b'.repeat(64), modalities: { screenshot: 'observed', dom_accessibility: 'observed' } }
    }
  };
  const working = composeObservationWorkingSet({ receipts: [snapshot] });
  assert.ok(working.knowledgeGaps.includes('browser_auth_blocked'));
  assert.equal(working.computer.latestBrowser.authState, 'needs_sign_in');
  const formatted = formatObservationWorkingSet(working);
  assert.match(formatted, /Computer:/);
  assert.match(formatted, /needs_sign_in/);
  assert.equal(composeMissionIntelligence({ receipts: [snapshot] }).execute.nextAction, 'diagnose');
});

test('a later snapshot after a click is required before the page is treated as observed', () => {
  const click = {
    id: 'a1', kind: 'tool', name: 'browser_act', status: 'ok',
    output: { status: 'ok', url: 'https://example.com/app', changes: { url: true }, observation: { digest } }
  };
  const stale = composeObservationWorkingSet({ receipts: [click] });
  assert.ok(stale.knowledgeGaps.includes('browser_observation_stale_after_act'));
  assert.equal(composeMissionIntelligence({ receipts: [click] }).execute.nextAction, 'observe');
});

test('unchanged successful snapshots reuse the cached frame instead of attaching another screenshot', () => {
  const screenshot = { mediaType: 'image/png', data: 'aaa' };
  assert.equal(shouldAttachScreenshot({
    status: 'ok', screenshot, marked: true, attention: { reuseCached: true, level: 'reflex', reason: 'UNCHANGED' }
  }), false);
  assert.equal(shouldAttachScreenshot({
    status: 'ok', screenshot, marked: true, attention: { reuseCached: false, level: 'reason', reason: 'FIRST_OBSERVATION' }
  }), true);
  assert.equal(shouldAttachScreenshot({
    status: 'failed', screenshot, attention: { reuseCached: true }
  }), true);
});

test('browser receipts keep auth state so Mission Core can see a live sign-in block', async () => {
  const source = await readFile(new URL('../src/adapters/browser/browser-tools.mjs', import.meta.url), 'utf8');
  assert.match(source, /authState: \{/);
  assert.match(source, /signInEscalation: \{/);
  const receipt = {
    id: 'b2', kind: 'tool', name: 'browser_snapshot', status: 'ok',
    output: {
      snapshot: { url: 'https://example.com/login' },
      authState: { state: 'needs_sign_in', domain: 'example.com', requiresTakeover: true },
      observation: { digest, screenshotDigest: 'b'.repeat(64) }
    }
  };
  const knowledge = composeComputerKnowledge({ receipts: [receipt] });
  assert.equal(knowledge.latestBrowser.authState, 'needs_sign_in');
  assert.ok(knowledge.knowledgeGaps.includes('browser_auth_blocked'));
});

test('interrupted handoff resume reuses a waiting checkpoint id instead of minting a new one', async () => {
  const source = await readFile(new URL('../src/runner/worker-api.mjs', import.meta.url), 'utf8');
  assert.match(source, /getBrowserTakeover/);
  assert.match(source, /clearBrowserTakeover/);
  assert.match(source, /persistedTakeover\?\.status === 'waiting'/);
  const waiting = 'handoff_' + 'c'.repeat(32);
  assert.equal(resolveBrowserHandoffId({ requestedHandoffId: waiting, runId: 'run-2', step: 9, toolCallIndex: 1 }), waiting);
});
