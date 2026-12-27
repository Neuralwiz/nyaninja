import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import {
  collectChatActivityFromEvents,
  pageChatActivityFromEvents,
  projectChatActivityFromEvents
} from '../src/runner/chat-activity-projection.mjs';

const helperSource = await readFile(new URL('../demo/studio/studio-journal-progress.js', import.meta.url), 'utf8');
const helperContext = { globalThis: {} };
helperContext.globalThis = helperContext;
helperContext.window = helperContext;
vm.runInNewContext(helperSource, helperContext);
const progress = helperContext.NyaNinjaJournalProgress;

function activityEvents(count, { runId = 'run-page', attemptId = 'attempt-page' } = {}) {
  const events = [];
  for (let index = 1; index <= count; index++) {
    events.push({
      eventId: 'evt-' + index,
      type: 'mission.agent_activity',
      seq: index,
      occurredAt: new Date(Date.UTC(2026, 11, 27, 13, 0, index)).toISOString(),
      payload: {
        runId,
        attemptId,
        firstActivityIndex: index,
        lastActivityIndex: index,
        items: [{
          index,
          activityType: index === count ? 'workspace.write_completed' : 'agent.tool_started',
          label: index === count ? 'Patch sparad' : 'Kör verktyg ' + index,
          tone: 'working',
          details: { toolName: index === count ? 'product_source_save_patch' : 'workspace_read_file', step: index }
        }]
      }
    });
  }
  return events;
}

test('journal progress helper dedups by entry id and seq/index', () => {
  const seen = new Set();
  const first = progress.dedupActivity([
    { id: 'evt-1:1', seq: 1, index: 1, kind: 'agent.tool_started' },
    { id: 'evt-1:1', seq: 1, index: 1, kind: 'agent.tool_started' },
    { seq: 2, index: 2, kind: 'agent.model_started' }
  ], seen);
  assert.equal(first.length, 2);
  assert.equal(first[0].id, 'evt-1:1');
  assert.equal(first[1].seq, 2);
  const second = progress.dedupActivity([
    { id: 'evt-1:1', seq: 1, index: 1 },
    { id: 'evt-3:3', seq: 3, index: 3 }
  ], seen);
  assert.equal(second.length, 1);
  assert.equal(second[0].id, 'evt-3:3');
  const cursor = progress.nextActivityCursor(second[0], { afterSeq: 2, afterIndex: 2 });
  assert.equal(cursor.afterSeq, 3);
  assert.equal(cursor.afterIndex, 3);
  assert.equal(cursor.afterId, 'evt-3:3');
});

test('journal progress classification separates work, wait, pause and terminal states', () => {
  const now = Date.parse('2026-12-27T13:10:00.000Z');
  const model = progress.classifyJournalProgress({
    activity: [{ kind: 'agent.model_started', occurredAt: '2026-12-27T13:09:50.000Z', details: {} }],
    pendingRun: { status: 'resume' }, now
  });
  assert.equal(model.state, 'model_working');
  assert.equal(model.ageMs, 10_000);

  const tool = progress.classifyJournalProgress({
    activity: [{ kind: 'agent.tool_started', occurredAt: '2026-12-27T13:09:55.000Z', details: { toolName: 'workspace_write_file' } }],
    pendingRun: { status: 'resume' }, now, liveSignalLost: true, pollingLive: true, serverReachable: true
  });
  assert.equal(tool.state, 'tool_running');
  assert.equal(tool.toolName, 'workspace_write_file');
  assert.equal(tool.state, 'tool_running');
  assert.equal(tool.connectionLabel, 'Live via journal · servern arbetar');

  const waiting = progress.classifyJournalProgress({
    activity: [{ kind: 'browser.handoff', occurredAt: '2026-12-27T13:09:40.000Z', details: {} }],
    pendingRun: { status: 'resume' },
    messages: [{ role: 'assistant', status: 'awaiting_approval' }],
    now
  });
  assert.equal(waiting.state, 'waiting');

  const paused = progress.classifyJournalProgress({
    activity: [{ kind: 'agent.run_budget_exhausted', occurredAt: '2026-12-27T13:09:40.000Z', details: { reason: 'COST_CEILING_EXCEEDED' } }],
    pendingRun: { status: 'resume', reason: 'COST_CEILING_EXCEEDED', liveStatus: 'paused' },
    now
  });
  assert.equal(paused.state, 'paused');
  assert.match(paused.label, /COST_CEILING_EXCEEDED/);

  const completed = progress.classifyJournalProgress({
    activity: [{ kind: 'agent.answer_ready', tone: 'success', occurredAt: '2026-12-27T13:09:58.000Z' }],
    messages: [{ role: 'assistant', status: 'completed' }],
    now
  });
  assert.equal(completed.state, 'completed');

  const failed = progress.classifyJournalProgress({
    activity: [{ kind: 'agent.model_failed', tone: 'error', occurredAt: '2026-12-27T13:09:58.000Z' }],
    pendingRun: { liveStatus: 'failed' },
    messages: [{ role: 'assistant', status: 'failed' }],
    now
  });
  assert.equal(failed.state, 'failed');

  const stalePause = progress.classifyJournalProgress({
    activity: [{ kind: 'agent.tool_started', occurredAt: '2026-12-27T13:09:55.000Z', details: { toolName: 'workspace_write_file' } }],
    pendingRun: { status: 'resume', live: true, liveStatus: 'running' },
    messages: [{ role: 'assistant', status: 'blocked', reason: 'MODEL_TIMEOUT' }],
    now
  });
  assert.equal(stalePause.state, 'tool_running');
  assert.equal(stalePause.toolName, 'workspace_write_file');

  const polling = progress.classifyJournalProgress({
    activity: [{ kind: 'agent.model_started', occurredAt: '2026-12-27T13:09:58.000Z', details: {} }],
    pendingRun: { status: 'resume', live: true },
    liveSignalLost: true, pollingLive: true, serverReachable: true, now
  });
  assert.equal(polling.state, 'model_working');
  assert.equal(polling.connectionLabel, 'Live via journal · servern arbetar');

  const lost = progress.classifyJournalProgress({
    activity: [{ kind: 'agent.model_started', occurredAt: '2026-12-27T13:09:00.000Z', details: {} }],
    pendingRun: { status: 'resume' },
    liveSignalLost: true, pollingLive: false, serverReachable: false, now
  });
  assert.equal(lost.state, 'connection_lost');
  assert.match(lost.connectionLabel, /når inte servern/);
});

test('journal fingerprints reconcile live SSE steps without dropping a later identical tool', () => {
  const rendered = new Map();
  progress.rememberRenderedFingerprint({ phase: 'tool', toolName: 'workspace_write_file' }, rendered);
  progress.rememberRenderedFingerprint({ phase: 'tool_complete', toolName: 'workspace_write_file' }, rendered);
  assert.equal(progress.consumeRenderedFingerprint({
    kind: 'agent.tool_started', details: { toolName: 'workspace_write_file' }
  }, rendered), true);
  assert.equal(progress.consumeRenderedFingerprint({
    kind: 'agent.tool_completed', details: { toolName: 'workspace_write_file' }
  }, rendered), true);
  assert.equal(progress.consumeRenderedFingerprint({
    kind: 'agent.tool_started', details: { toolName: 'workspace_write_file' }
  }, rendered), false);
});

test('chat activity pagination loads more than 256 entries with no gap or duplicate', () => {
  const events = activityEvents(300);
  const collected = collectChatActivityFromEvents(events, { runId: 'run-page', attemptId: 'attempt-page' });
  assert.equal(collected.length, 300);
  assert.equal(projectChatActivityFromEvents(events, 120, { runId: 'run-page', attemptId: 'attempt-page' }).length, 120);

  const seen = new Set();
  const loaded = [];
  let cursor = { afterSeq: 0, afterIndex: 0, afterId: null };
  for (let page = 0; page < 8; page++) {
    const result = pageChatActivityFromEvents(events, {
      runId: 'run-page', attemptId: 'attempt-page', limit: 120, ...cursor
    });
    const fresh = progress.dedupActivity(result.items, seen);
    assert.equal(fresh.length, result.items.length, 'page ' + page + ' must not repeat an earlier id');
    loaded.push(...fresh);
    if (!result.hasMore) break;
    cursor = {
      afterSeq: result.nextAfterSeq,
      afterIndex: result.nextAfterIndex,
      afterId: result.nextAfterId
    };
  }
  assert.equal(loaded.length, 300);
  assert.deepEqual(loaded.map(item => item.index), Array.from({ length: 300 }, (_, i) => i + 1));
  assert.equal(new Set(loaded.map(item => item.id)).size, 300);
  assert.equal(loaded[255].details.toolName, 'workspace_read_file');
  assert.equal(loaded[299].kind, 'workspace.write_completed');
  assert.equal(loaded[299].label, 'Patch sparad');
});

test('activity cursor continues inside a shared journal sequence without dropping siblings', () => {
  const events = [{
    eventId: 'batch-1',
    type: 'mission.agent_activity',
    seq: 9,
    occurredAt: '2026-12-27T13:05:12.000Z',
    payload: {
      runId: 'run-batch',
      attemptId: 'attempt-batch',
      items: [1, 2, 3, 4].map(index => ({
        index, activityType: 'agent.tool_started', label: 'Steg ' + index, tone: 'working',
        details: { toolName: 'workspace_read_file', step: index }
      }))
    }
  }];
  const first = pageChatActivityFromEvents(events, {
    runId: 'run-batch', attemptId: 'attempt-batch', limit: 2, afterSeq: 0, afterIndex: 0
  });
  assert.deepEqual(first.items.map(item => item.index), [1, 2]);
  assert.equal(first.hasMore, true);
  const second = pageChatActivityFromEvents(events, {
    runId: 'run-batch', attemptId: 'attempt-batch', limit: 2,
    afterSeq: first.nextAfterSeq, afterIndex: first.nextAfterIndex, afterId: first.nextAfterId
  });
  assert.deepEqual(second.items.map(item => item.index), [3, 4]);
  assert.equal(second.hasMore, false);
});
