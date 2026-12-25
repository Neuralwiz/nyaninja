import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { composeObservationWorkingSet, formatObservationWorkingSet } from '../src/core/investigation-target.mjs';
import { composeComputerKnowledge } from '../src/core/computer-working-set.mjs';
import { composeMissionIntelligence } from '../src/core/closed-loop-decision.mjs';
import { composeCausalHypothesisSet } from '../src/core/causal-hypothesis.mjs';
import { focusMissionTools } from '../src/core/mission-tool-focus.mjs';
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

test('a released handoff receipt keeps verification so Mission Core can clear the auth blocker', () => {
  const blocked = {
    id: 'h0', kind: 'tool', name: 'browser_snapshot', status: 'ok',
    output: { url: 'https://example.com/login', authState: { state: 'needs_sign_in', domain: 'example.com', requiresTakeover: true }, observation: { digest } }
  };
  const released = {
    id: 'h1', kind: 'tool', name: 'browser_handoff', status: 'ok',
    output: {
      status: 'released', handoffId: 'handoff_' + 'd'.repeat(32),
      takeover: { domain: 'example.com', resumePoint: 'read inbox' },
      verification: { status: 'handoff_verified_cleared', cleared: true, afterState: 'signed_in', afterDomain: 'example.com', afterUrl: 'https://example.com/inbox' }
    }
  };
  const working = composeObservationWorkingSet({ receipts: [blocked, released] });
  assert.equal(working.knowledgeGaps.includes('browser_auth_blocked'), false);
  const hyp = composeCausalHypothesisSet({ receipts: [blocked, released] });
  assert.equal(hyp.hypotheses.find(item => item.id === 'browser_auth:example.com')?.status, 'confirmed');
});

test('interrupted handoff resume reuses a waiting checkpoint id instead of minting a new one', async () => {
  const source = await readFile(new URL('../src/runner/chat-runtime.mjs', import.meta.url), 'utf8');
  assert.match(source, /getBrowserTakeover/);
  assert.match(source, /clearBrowserTakeover/);
  assert.match(source, /persistedTakeover\?\.status === 'waiting'/);
  assert.match(source, /verification/);
  const loop = await readFile(new URL('../src/core/agent-loop.mjs', import.meta.url), 'utf8');
  assert.match(loop, /resumeSameStep:true/);
  assert.match(loop, /RESUMED BROWSER TAKEOVER/);
  const waiting = 'handoff_' + 'c'.repeat(32);
  assert.equal(resolveBrowserHandoffId({ requestedHandoffId: waiting, runId: 'run-2', step: 9, toolCallIndex: 1 }), waiting);
});

test('repeated failed browser actions and prediction mismatch require a strategy change', () => {
  const failed = [
    { id: 'a1', kind: 'tool', name: 'browser_snapshot', status: 'ok', output: { status: 'ok', url: 'https://app.example.com/inbox', authState: { state: 'signed_in', domain: 'app.example.com', requiresTakeover: false }, observation: { digest } } },
    { id: 'a2', kind: 'tool', name: 'browser_act', status: 'ok', output: { status: 'no_effect', reason: 'BROWSER_STAGNATION_LIMIT', url: 'https://app.example.com/inbox', prediction: { status: 'mismatch' }, authState: { state: 'signed_in', domain: 'app.example.com', requiresTakeover: false } } },
    { id: 'a3', kind: 'tool', name: 'browser_act', status: 'ok', output: { status: 'stale_ref', url: 'https://app.example.com/inbox', prediction: { status: 'mismatch' }, authState: { state: 'signed_in', domain: 'app.example.com', requiresTakeover: false } } }
  ];
  const intel = composeMissionIntelligence({ receipts: failed });
  assert.ok(intel.observations.knowledgeGaps.includes('browser_prediction_mismatch'));
  assert.ok(intel.observations.knowledgeGaps.includes('browser_action_loop'));
  assert.equal(intel.execute.nextAction, 'change_strategy');
  const hypothesis = composeCausalHypothesisSet({ receipts: failed }).hypotheses.find(item => item.id === 'browser_action_assumption');
  assert.equal(hypothesis?.nextProbe, 'change_strategy');
  const focused = focusMissionTools([
    { name: 'workspace_read_file', description: 'read' },
    { name: 'browser_snapshot', description: 'observe' },
    { name: 'browser_find', description: 'find' },
    { name: 'browser_tabs', description: 'tabs' }
  ], { goal: 'continue inbox task', receipts: failed });
  assert.ok(focused.slice(0, 3).some(tool => tool.name === 'browser_snapshot' || tool.name === 'browser_find'));
});

test('linux computer observations stay retained until a later terminal or job change', () => {
  const observe = {
    id: 'c1', kind: 'tool', name: 'computer_observe', status: 'ok',
    output: {
      schema: 'nyaninja/linux-computer-observation/v1',
      digest: 'd'.repeat(64),
      cpuSlots: 2,
      availableMemoryBytes: 512 * 1024 * 1024,
      diskFreeBytes: 1024 * 1024 * 1024,
      activeRunnerJobs: 1,
      jobs: [{ jobId: 'jabc12345', state: 'running', port: 5173 }],
      toolchain: [{ name: 'node', available: true, version: 'v22.24.0' }, { name: 'ffmpeg', available: true, version: 'ffmpeg 6' }]
    }
  };
  const retained = composeObservationWorkingSet({ receipts: [observe] });
  assert.equal(retained.computer.latestLinux.cpuSlots, 2);
  assert.equal(retained.retained.some(item => item.kind === 'linux_computer'), true);
  assert.match(formatObservationWorkingSet(retained), /Linux computer:/);
  assert.equal(composeComputerKnowledge({ receipts: [observe] }).latestLinux.availableTools.includes('node'), true);
  const withGenome = {
    ...observe,
    output: {
      ...observe.output,
      capabilitySnapshot: {
        schema: 'nyaninja/runtime-capability-snapshot/v1',
        environmentDigest: 'f'.repeat(64),
        rendering: { blender: true },
        physics: { mujoco: true }
      }
    }
  };
  const linux = composeObservationWorkingSet({ receipts: [withGenome] }).computer.latestLinux;
  assert.equal(linux.environmentDigest, 'f'.repeat(64));
  assert.equal(linux.blender, true);
  assert.equal(linux.mujoco, true);

  const stale = composeObservationWorkingSet({
    receipts: [observe, {
      id: 't1', kind: 'tool', name: 'terminal_exec', status: 'ok',
      input: { command: 'echo changed' },
      output: { exitCode: 0, stdout: 'changed', workspaceRevision: 2 }
    }]
  });
  assert.ok(stale.knowledgeGaps.includes('linux_observation_stale'));
  assert.equal(stale.retained.some(item => item.kind === 'linux_computer'), false);
  assert.equal(composeMissionIntelligence({
    receipts: [observe, {
      id: 't1', kind: 'tool', name: 'terminal_exec', status: 'ok',
      input: { command: 'echo changed' },
      output: { exitCode: 0, stdout: 'changed', workspaceRevision: 2 }
    }]
  }).execute.nextAction, 'observe');
});

test('a lost background job after snapshot restore is a linux observation gap', () => {
  const observe = {
    id: 'c2', kind: 'tool', name: 'computer_observe', status: 'ok',
    output: {
      schema: 'nyaninja/linux-computer-observation/v1',
      digest: 'e'.repeat(64),
      cpuSlots: 2,
      availableMemoryBytes: 256 * 1024 * 1024,
      diskFreeBytes: 512 * 1024 * 1024,
      jobs: [{ jobId: 'jdead0001', state: 'lost' }],
      toolchain: [],
      restoredFromSnapshot: true,
      processesPreserved: false,
      imageIdentity: 'f'.repeat(64)
    }
  };
  const knowledge = composeComputerKnowledge({ receipts: [observe] });
  assert.ok(knowledge.knowledgeGaps.includes('linux_job_lost'));
  assert.equal(knowledge.latestLinux.restoredFromSnapshot, true);
  assert.equal(knowledge.latestLinux.processesPreserved, false);
  assert.match(formatObservationWorkingSet(composeObservationWorkingSet({ receipts: [observe] })), /processes not preserved/);
  const focused = focusMissionTools([
    { name: 'workspace_read_file', description: 'read' },
    { name: 'computer_observe', description: 'observe computer' },
    { name: 'terminal_job', description: 'jobs' }
  ], { goal: 'continue the linux build', receipts: [observe] });
  assert.ok(focused.slice(0, 2).some(tool => tool.name === 'computer_observe' || tool.name === 'terminal_job'));
});
