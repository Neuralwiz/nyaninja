import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';

const DECISION_ID = /^d_[a-f0-9]{32}$/;
const OPTION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const PERMIT_ID = /^[A-Za-z0-9_-]{16,80}$/;
const ACTION_DIGEST = /^[a-f0-9]{64}$/;
const CONTROL_ACTORS = new Set(['studio-handoff', 'studio-owner-decision']);

const clip = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export function isOwnerControlActor(actorId) {
  return CONTROL_ACTORS.has(actorId);
}

export function ownerDecisionId({ runId, prompt, options }) {
  return 'd_' + createHash('sha256').update(canonicalJson({
    runId: String(runId ?? ''),
    prompt: clip(prompt, 240),
    options: (Array.isArray(options) ? options : []).map(option => clip(option?.label ?? option, 80))
  })).digest('hex').slice(0, 32);
}

export function normalizeOwnerQuestion(input = {}, { runId } = {}) {
  const prompt = clip(input.prompt ?? input.question, 240);
  if (!prompt) throw new Error('OWNER_DECISION_PROMPT_REQUIRED');
  const rawOptions = Array.isArray(input.options) ? input.options : [];
  if (rawOptions.length < 2 || rawOptions.length > 6) throw new Error('OWNER_DECISION_OPTIONS_INVALID');
  const seen = new Set();
  const options = rawOptions.map((option, index) => {
    const label = clip(typeof option === 'string' ? option : option?.label, 80);
    if (!label) throw new Error('OWNER_DECISION_OPTION_LABEL_REQUIRED');
    const id = clip(typeof option === 'object' && option?.id ? option.id : 'opt-' + (index + 1), 64);
    if (!OPTION_ID.test(id) || seen.has(id)) throw new Error('OWNER_DECISION_OPTION_ID_INVALID');
    seen.add(id);
    return {
      id,
      label,
      recommended: option?.recommended === true,
      detail: clip(option?.detail, 160) || null
    };
  });
  if (!options.some(option => option.recommended)) options[0].recommended = true;
  if (options.filter(option => option.recommended).length > 1) {
    let kept = false;
    for (const option of options) {
      if (!option.recommended) continue;
      if (kept) option.recommended = false;
      kept = true;
    }
  }
  const decisionId = typeof input.decisionId === 'string' && DECISION_ID.test(input.decisionId)
    ? input.decisionId
    : ownerDecisionId({ runId, prompt, options });
  return Object.freeze({
    schema: 'nyaninja/owner-decision/v1',
    decisionId,
    prompt,
    options: Object.freeze(options.map(option => Object.freeze(option))),
    allowOther: input.allowOther !== false
  });
}

export function normalizeOwnerContinuation(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.kind === 'approval') {
    if (typeof value.permitId !== 'string' || !PERMIT_ID.test(value.permitId)) throw new Error('OWNER_CONTINUATION_PERMIT_INVALID');
    if (typeof value.actionDigest !== 'string' || !ACTION_DIGEST.test(value.actionDigest)) throw new Error('OWNER_CONTINUATION_DIGEST_INVALID');
    return Object.freeze({ kind: 'approval', permitId: value.permitId, actionDigest: value.actionDigest });
  }
  if (value.kind === 'choice') {
    if (typeof value.decisionId !== 'string' || !DECISION_ID.test(value.decisionId)) throw new Error('OWNER_CONTINUATION_DECISION_INVALID');
    const optionId = typeof value.optionId === 'string' ? value.optionId : '';
    const otherText = clip(value.otherText, 400);
    if (optionId === 'other') {
      if (!otherText) throw new Error('OWNER_CONTINUATION_OTHER_REQUIRED');
      return Object.freeze({ kind: 'choice', decisionId: value.decisionId, optionId: 'other', otherText });
    }
    if (!OPTION_ID.test(optionId)) throw new Error('OWNER_CONTINUATION_OPTION_INVALID');
    return Object.freeze({ kind: 'choice', decisionId: value.decisionId, optionId, otherText: otherText || null });
  }
  throw new Error('OWNER_CONTINUATION_KIND_INVALID');
}

export function findOwnerDecisionRequest(events, decisionId) {
  const rows = Array.isArray(events) ? events : [];
  for (let index = rows.length - 1; index >= 0; index--) {
    const event = rows[index];
    const decisions = event?.type === 'mission.assistant_response' ? event.payload?.ownerDecisions : null;
    const match = Array.isArray(decisions) ? decisions.find(item => item?.decisionId === decisionId) : null;
    if (match) return match;
  }
  return null;
}

export function findOwnerDecisionAnswer(events, decisionId) {
  const rows = Array.isArray(events) ? events : [];
  for (let index = rows.length - 1; index >= 0; index--) {
    const event = rows[index];
    if (event?.type === 'mission.message_received' && event.actor?.id === 'studio-owner-decision' &&
        event.payload?.decisionId === decisionId && typeof event.payload?.message === 'string') {
      return {
        decisionId,
        optionId: typeof event.payload.optionId === 'string' ? event.payload.optionId : null,
        message: event.payload.message,
        otherText: typeof event.payload.otherText === 'string' ? event.payload.otherText : null
      };
    }
  }
  return null;
}

export function latestPausedOwnerRun(events) {
  const rows = Array.isArray(events) ? events : [];
  let latestUserSeq = -1;
  for (const event of rows) {
    if (event?.type === 'mission.accepted' && typeof event.payload?.goal === 'string') {
      latestUserSeq = Number.isSafeInteger(event.seq) ? event.seq : latestUserSeq;
    } else if (event?.type === 'mission.message_received' && !isOwnerControlActor(event.actor?.id) &&
        typeof event.payload?.message === 'string') {
      latestUserSeq = Number.isSafeInteger(event.seq) ? event.seq : latestUserSeq;
    }
  }
  const runStates = new Map();
  const responses = new Map();
  for (const event of rows) {
    if (Number.isSafeInteger(event?.seq) && latestUserSeq >= 0 && event.seq <= latestUserSeq) continue;
    const runId = event?.payload?.runId ?? event?.causationId ?? null;
    if (typeof runId !== 'string' || !runId) continue;
    if (event.type === 'mission.agent_run_started') runStates.set(runId, 'running');
    else if (event.type === 'mission.agent_run_completed') {
      runStates.set(runId, typeof event.payload?.status === 'string' ? event.payload.status : 'unknown');
    } else if (event.type === 'mission.assistant_response') {
      responses.set(runId, event.payload ?? {});
    }
  }
  const paused = [...runStates].filter(([, status]) => status === 'awaiting_approval' || status === 'awaiting_input');
  if (paused.length !== 1) return null;
  const [runId, status] = paused[0];
  if (!responses.has(runId)) return null;
  return { runId, status, response: responses.get(runId) };
}

export function ownerContinuationNote(continuation, answer = null) {
  if (continuation?.kind === 'approval') {
    return 'OWNER DECISION: The owner approved the exact held action bound to permit ' + continuation.permitId +
      '. This is not a new owner request. Resume the same Mission run, retry that exact action once, and continue. Do not ask again for the same permit.';
  }
  const chosen = answer?.message || continuation?.otherText || continuation?.optionId || '';
  return 'OWNER DECISION: The owner answered the pending question with: ' + JSON.stringify(chosen) +
    '. This is the owner speaking. Resume the same Mission run and continue from where you paused. Do not ask the same question again.';
}

export function publicOwnerDecision(decision) {
  if (!decision || typeof decision !== 'object') return null;
  try {
    const normalized = normalizeOwnerQuestion(decision, { runId: decision.runId });
    return {
      decisionId: normalized.decisionId,
      prompt: normalized.prompt,
      allowOther: normalized.allowOther,
      options: normalized.options.map(option => ({
        id: option.id, label: option.label, recommended: option.recommended === true,
        ...(option.detail ? { detail: option.detail } : {})
      }))
    };
  } catch {
    return null;
  }
}
