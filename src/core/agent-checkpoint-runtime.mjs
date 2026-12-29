/**
 * Checkpoint restore and persist helpers for the existing Operator.
 * The checkpoint store remains the durable owner. This module does not
 * create a second run loop or replay unverified reasoning.
 */
import { createMissionInertiaController } from './mission-inertia-controller.mjs';
import { createProgressLedger } from './progress-ledger.mjs';
import { isImagePart, missionBrief } from './mission-memory.mjs';

const CHECKPOINT_IMAGE_NOTE = '[A screenshot was left out of the saved checkpoint. Take a new snapshot if you need to see the page.]';
const CHECKPOINT_CONSTRUCTION_IMAGE_NOTE = '[A bound construction render was left out of the saved checkpoint. Call application_visual_observe to reattach the persisted renders if their hashes still match the current scene.]';
export const RESUMED_BROWSER_TAKEOVER = 'RESUMED BROWSER TAKEOVER';
const CHECKPOINT_MAX_MESSAGES = 240;
const clip = (text, limit) => text.length > limit ? text.slice(0, limit) + '…[compacted for the checkpoint]' : text;

/**
 * The saved form of the conversation for a checkpoint. Level 0 leaves out tool screenshots (a resumed run can look
 * again); level 1 also shortens long tool output; level 2 also leaves out the owner's images and shortens long tool
 * arguments. Over the store's message limit, the oldest steps give way to a summary (the mission brief when kept).
 */
export function checkpointMessages(list, level, {
  base = [], mission = null, receipts = [], priorReceipts = [], workspaceRevision = null, repository = null, sourceCommitSha = null
} = {}) {
  const textLimit = level >= 2 ? 1500 : 4000;
  const compact = message => {
    if (!message || typeof message !== 'object') return message;
    let out = message;
    if (Array.isArray(message.content)) {
      const parts = message.content.map(part => {
        if (isImagePart(part) && (message.role !== 'user' || level >= 2)) {
          return { type: 'input_text', text: message.name === 'application_visual_observe' ? CHECKPOINT_CONSTRUCTION_IMAGE_NOTE : CHECKPOINT_IMAGE_NOTE };
        }
        if (level >= 1 && message.role === 'tool' && typeof part?.text === 'string') return { ...part, text: clip(part.text, textLimit) };
        return part;
      });
      out = { ...message, content: parts };
    } else if (level >= 1 && message.role === 'tool' && typeof message.content === 'string') {
      out = { ...message, content: clip(message.content, textLimit) };
    }
    if (level >= 2 && Array.isArray(message.toolCalls)) {
      out = {
        ...out,
        toolCalls: message.toolCalls.map(call => ({
          ...call,
          arguments: Object.fromEntries(Object.entries(call?.arguments ?? {}).map(([key, value]) => [key, typeof value === 'string' ? clip(value, textLimit) : value]))
        }))
      };
    }
    return out;
  };
  let saved = list.map(compact);
  if (saved.length > CHECKPOINT_MAX_MESSAGES) {
    const keepTail = Math.floor(CHECKPOINT_MAX_MESSAGES / 2);
    let start = saved.length - keepTail;
    while (start < saved.length && saved[start]?.role !== 'assistant') start++;
    const head = base.length && base.length < CHECKPOINT_MAX_MESSAGES / 2 ? base.map(compact) : saved.slice(0, Math.min(8, saved.length));
    saved = [...head, {
      role: 'system',
      content: mission
        ? missionBrief(mission, receipts, { reason: 'checkpoint', priorReceipts, workspaceRevision, repository, sourceCommitSha })
        : 'Earlier steps of this run were left out of the saved checkpoint; check the project state before relying on them.'
    }, ...saved.slice(start)];
  }
  return saved;
}

export async function restoreAgentCheckpoint({
  checkpointStore,
  checkpointKey,
  goalDigest,
  policy,
  now = () => Date.now(),
  getWorkspaceRevision = null,
  messages,
  baseMessages,
  mission,
  budget,
  onEvent = null
} = {}) {
  const emit = event => { try { onEvent?.(event); } catch {} };
  const state = {
    checkpoint: null,
    checkpointVersion: 0,
    checkpointSequence: 0,
    nextStep: 1,
    toolCalls: 0,
    stalled: 0,
    openPlanNoProgressContinuations: 0,
    lastPlanProgressSignature: null,
    lastProgressReceipt: null,
    finishGuardContinuations: 0,
    handoffContinuations: 0,
    protocolRecoveries: 0,
    forceFinal: null,
    timeNoteSent: false,
    remapWorkspace: false,
    messages,
    baseMessages,
    mission,
    lastStepStart: messages.length,
    progressLedger: createProgressLedger(),
    inertiaController: createMissionInertiaController(),
    blocked: null
  };
  if (!checkpointStore) return state;
  const stored = await checkpointStore.get({ runId: checkpointKey });
  let staleRevision = null;
  if (stored) {
    state.checkpointVersion = stored.version;
    state.checkpoint = stored.checkpoint;
    if (state.checkpoint.runId !== checkpointKey || state.checkpoint.goalDigest !== goalDigest) {
      throw new Error('AGENT_CHECKPOINT_CONTEXT_MISMATCH');
    }
    budget.restore({
      remainingActiveMs: state.checkpoint.remainingActiveMs,
      runCostUsd: state.checkpoint.runCostUsd,
      integrity: stored.integrity
    });
    if (stored.integrity !== 'legacy_unverified' &&
        state.checkpoint.workspaceRevision !== null &&
        state.checkpoint.workspaceRevision !== undefined) {
      if (typeof getWorkspaceRevision !== 'function') throw new Error('AGENT_CHECKPOINT_WORKSPACE_REVISION_UNAVAILABLE');
      let currentRevision = null;
      try { currentRevision = await getWorkspaceRevision({ tool: 'project_build' }); } catch {}
      if (!Number.isSafeInteger(currentRevision) || currentRevision < 0) {
        state.blocked = { status: 'blocked', reason: 'AGENT_CHECKPOINT_WORKSPACE_REVISION_UNAVAILABLE' };
        return state;
      }
      if (currentRevision !== state.checkpoint.workspaceRevision) {
        staleRevision = { checkpoint: state.checkpoint.workspaceRevision, current: currentRevision };
      }
    }
  }
  if (stored && stored.integrity !== 'legacy_unverified') {
    if (!Number.isSafeInteger(state.checkpoint.sequence) || state.checkpoint.sequence < 1 ||
        !Number.isSafeInteger(state.checkpoint.nextStep) || state.checkpoint.nextStep < 1 ||
        (state.checkpoint.toolCalls !== undefined &&
          (!Number.isSafeInteger(state.checkpoint.toolCalls) || state.checkpoint.toolCalls < 0))) {
      throw new Error('AGENT_CHECKPOINT_VALUE_INVALID');
    }
    state.nextStep = state.checkpoint.nextStep;
    state.toolCalls = state.checkpoint.toolCalls ?? 0;
    state.inertiaController = createMissionInertiaController(state.checkpoint.inertia);
    state.forceFinal = state.checkpoint.forceFinal ?? null;
    state.stalled = Number.isSafeInteger(state.checkpoint.stalled) ? state.checkpoint.stalled : 0;
    for (const key of ['protocolRecoveries', 'finishGuardContinuations', 'handoffContinuations']) {
      if (state.checkpoint[key] !== undefined &&
          (!Number.isSafeInteger(state.checkpoint[key]) || state.checkpoint[key] < 0)) {
        throw new Error('AGENT_CHECKPOINT_VALUE_INVALID');
      }
    }
    state.protocolRecoveries = state.checkpoint.protocolRecoveries ?? 0;
    state.finishGuardContinuations = state.checkpoint.finishGuardContinuations ?? 0;
    state.handoffContinuations = state.checkpoint.handoffContinuations ?? 0;
  }
  if (stored?.integrity === 'legacy_unverified') {
    const cleared = await checkpointStore.clear({ runId: checkpointKey, expectedVersion: stored.version });
    if (!cleared?.cleared) throw new Error('AGENT_CHECKPOINT_LEGACY_UNVERIFIED_CLEANUP_FAILED');
    state.checkpointVersion = 0;
    state.checkpoint = null;
    state.messages = [...messages, {
      role: 'system',
      content: 'RESUMED AFTER AN INTERRUPTION: an older saved checkpoint could not be integrity-verified, so its previous reasoning and continuation state were discarded. Continue from the owner\'s original request. Inspect the current project and durable tool receipts before acting; preserve correct work already present and never repeat an external action that may already have happened.'
    }];
    state.baseMessages = [...state.messages];
    state.lastStepStart = state.messages.length;
    emit({ type: 'agent.checkpoint_untrusted', reason: 'LEGACY_CHECKPOINT_WITHOUT_INTEGRITY_DIGEST' });
  } else if (stored && staleRevision) {
    state.checkpointSequence = state.checkpoint.sequence;
    state.remapWorkspace = true;
    state.checkpoint = null;
    state.messages = [...messages, {
      role: 'system',
      content: 'RESUMED AFTER AN INTERRUPTION: an earlier attempt at this same request was cut off mid-step, after it had already changed the project (workspace revision ' + staleRevision.checkpoint + ' → ' + (staleRevision.current ?? 'unknown') + '). You are starting over from the owner\'s request with the earlier reasoning discarded. Inspect the current state of the project before changing anything, keep what the earlier attempt already did correctly instead of redoing it, and never repeat an external action (sending, posting, buying, deploying) that may already have happened — check first and ask the owner if unsure.'
    }];
    state.baseMessages = [...state.messages];
    emit({
      type: 'agent.checkpoint_stale',
      reason: 'WORKSPACE_REVISION_CHANGED',
      checkpointRevision: staleRevision.checkpoint,
      currentRevision: staleRevision.current
    });
  } else if (stored) {
    if (!Array.isArray(state.checkpoint.messages) || !Array.isArray(state.checkpoint.baseMessages)) {
      throw new Error('AGENT_CHECKPOINT_VALUE_INVALID');
    }
    state.messages = structuredClone(state.checkpoint.messages);
    state.baseMessages = structuredClone(state.checkpoint.baseMessages);
    state.mission = state.checkpoint.mission ?? null;
    state.checkpointSequence = state.checkpoint.sequence;
    state.progressLedger = createProgressLedger(state.checkpoint.progress);
    state.lastProgressReceipt = state.checkpoint.lastProgressReceipt ?? null;
    state.openPlanNoProgressContinuations = Number.isSafeInteger(state.checkpoint.openPlanNoProgressContinuations)
      ? Math.max(0, state.checkpoint.openPlanNoProgressContinuations) : 0;
    state.lastPlanProgressSignature = /^[a-f0-9]{64}$/.test(state.checkpoint.lastPlanProgressSignature ?? '')
      ? state.checkpoint.lastPlanProgressSignature : null;
    state.timeNoteSent = state.checkpoint.timeNoteSent === true;
    state.lastStepStart = Number.isSafeInteger(state.checkpoint.lastStepStart)
      ? state.checkpoint.lastStepStart : state.baseMessages.length;
    if (state.checkpoint.browserTakeover && typeof state.checkpoint.browserTakeover === 'object') {
      const handoffId = typeof state.checkpoint.browserTakeover.handoffId === 'string' &&
        /^handoff_[a-f0-9]{32}$/.test(state.checkpoint.browserTakeover.handoffId)
        ? state.checkpoint.browserTakeover.handoffId : null;
      const takeoverNote = RESUMED_BROWSER_TAKEOVER + ': the previous browser handoff was interrupted' +
        (handoffId ? ' (handoffId ' + handoffId + ')' : '') +
        '. Reuse the same waiting handoff, do not replay the previous browser click or navigation, and re-observe the same session after the owner returns control.';
      if (!state.messages.some(message => message?.role === 'system' && message.content === takeoverNote)) {
        state.messages.push({ role: 'system', content: takeoverNote });
        state.baseMessages.push({ role: 'system', content: takeoverNote });
      }
    }
  }
  return state;
}

export function createAgentCheckpointController({
  checkpointStore,
  checkpointKey,
  goalDigest,
  getWorkspaceRevision = null,
  budget,
  onEvent = null
} = {}) {
  let checkpointVersion = 0;
  let checkpointSequence = 0;
  let checkpointDisabled = false;
  const emit = event => { try { onEvent?.(event); } catch {} };

  return {
    version() { return checkpointVersion; },
    sequence() { return checkpointSequence; },
    disabled() { return checkpointDisabled; },
    bindRestored({ version = 0, sequence = 0 } = {}) {
      checkpointVersion = version;
      checkpointSequence = sequence;
    },
    async save(step, extra, snapshot) {
      if (!checkpointStore || checkpointDisabled) return;
      const sequence = checkpointSequence + 1;
      let checkpointRevision = null;
      if (typeof getWorkspaceRevision === 'function') {
        try { checkpointRevision = await getWorkspaceRevision({ tool: 'project_build' }); }
        catch { throw new Error('AGENT_CHECKPOINT_WORKSPACE_REVISION_UNAVAILABLE'); }
        if (checkpointRevision !== null && (!Number.isSafeInteger(checkpointRevision) || checkpointRevision < 0)) {
          throw new Error('AGENT_CHECKPOINT_WORKSPACE_REVISION_INVALID');
        }
      }
      const valueAt = level => {
        const sourceMessages = extra?.resumeSameStep === true
          ? snapshot.messages.slice(0, Math.max(0, snapshot.lastStepStart))
          : snapshot.messages;
        const savedMessages = checkpointMessages(sourceMessages, level, {
          base: snapshot.baseMessages,
          mission: snapshot.mission,
          receipts: snapshot.receipts,
          priorReceipts: snapshot.priorReceipts,
          workspaceRevision: checkpointRevision ?? snapshot.workspaceRevision,
          repository: snapshot.repository,
          sourceCommitSha: snapshot.sourceCommitSha
        });
        return {
          schema: 'nyaninja/agent-checkpoint/v1',
          runId: checkpointKey,
          sequence,
          nextStep: extra?.resumeSameStep === true ? step : step + 1,
          goalDigest,
          workspaceRevision: checkpointRevision,
          messages: structuredClone(savedMessages),
          baseMessages: structuredClone(checkpointMessages(snapshot.baseMessages, level)),
          mission: snapshot.mission ? structuredClone(snapshot.mission) : null,
          toolCalls: extra?.resumeSameStep === true ? Math.max(0, snapshot.toolCalls - 1) : snapshot.toolCalls,
          stalled: snapshot.stalled,
          progress: snapshot.progress,
          inertia: snapshot.inertia,
          openPlanNoProgressContinuations: snapshot.openPlanNoProgressContinuations,
          lastPlanProgressSignature: snapshot.lastPlanProgressSignature,
          forceFinal: snapshot.forceFinal,
          timeNoteSent: snapshot.timeNoteSent,
          protocolRecoveries: snapshot.protocolRecoveries,
          finishGuardContinuations: snapshot.finishGuardContinuations,
          handoffContinuations: snapshot.handoffContinuations,
          lastProgressReceipt: snapshot.lastProgressReceipt,
          lastStepStart: Math.max(0, savedMessages.length - (sourceMessages.length - snapshot.lastStepStart)),
          remainingActiveMs: budget.remainingRunMs(),
          runCostUsd: budget.costUsd(),
          ...(extra?.browserTakeover ? { browserTakeover: extra.browserTakeover } : {})
        };
      };
      let saved = null;
      for (let level = 0; level <= 2; level++) {
        try {
          saved = await checkpointStore.save({
            runId: checkpointKey,
            expectedVersion: checkpointVersion,
            checkpoint: valueAt(level)
          });
          break;
        } catch (error) {
          if (error?.message !== 'AGENT_CHECKPOINT_VALUE_TOO_LARGE' || level === 2) throw error;
        }
      }
      if (saved?.saved !== true) throw new Error(saved?.reason || 'AGENT_CHECKPOINT_PERSIST_FAILED');
      checkpointVersion = saved.version;
      checkpointSequence = sequence;
    },
    async clear() {
      if (!checkpointStore || checkpointVersion < 1) return;
      try {
        const result = await checkpointStore.clear({ runId: checkpointKey, expectedVersion: checkpointVersion });
        if (result?.cleared) {
          checkpointVersion = 0;
          checkpointSequence = 0;
        } else emit({ type: 'agent.checkpoint_cleanup_deferred' });
      } catch {
        emit({ type: 'agent.checkpoint_cleanup_deferred' });
      }
    },
    disable() {
      checkpointDisabled = true;
    }
  };
}
