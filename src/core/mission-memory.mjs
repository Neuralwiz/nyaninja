/**
 * Working memory for long agent missions (80–100 steps).
 *
 * The model keeps its own plan, findings and next step through the loop-native
 * `update_plan` tool. The loop uses that state to keep going while steps are open,
 * to notice when progress stalls, and to rebuild a compact context (a mission
 * brief) when the conversation grows too large, without losing the thread.
 *
 * Everything here is data the model wrote about its own work. It is bounded,
 * validated and never treated as authority: tool policy, receipts and the
 * answer-truth check still decide what happened.
 */

export const MISSION_LIMITS = Object.freeze({
  planSteps: 30,
  stepTitleChars: 160,
  stepNoteChars: 240,
  findings: 40,
  findingsPerUpdate: 10,
  findingChars: 400,
  nextStepChars: 300,
  goalChars: 600,
  receiptRefsPerFinding: 6,
  observations: 24,
  observationsPerUpdate: 8,
  observationChars: 400,
  hypotheses: 16,
  hypothesesPerUpdate: 6,
  hypothesisChars: 400,
  unknowns: 16,
  unknownsPerUpdate: 8,
  unknownChars: 240
});

export const PLAN_STATUSES = Object.freeze(['pending', 'in_progress', 'done', 'blocked', 'skipped']);
const OPEN = new Set(['pending', 'in_progress']);

export const UPDATE_PLAN_TOOL = Object.freeze({
  name: 'update_plan',
  version: '1.0.0',
  description: 'Your working memory for this mission (free: no tool budget). Use it at the start of any multi-step research or engineering task, and whenever the situation changes. For research, create steps such as “search official docs”, “read top sources”, “triangulate conflicts”, “summarize verified facts”. ' +
    '`plan` replaces the whole plan: up to 30 concrete steps, each with a status (pending, in_progress, done, blocked, skipped) and an optional short note; keep exactly one step in_progress. Step IDs remain stable when an unchanged title is moved during replanning; do not rename a step unless its underlying work has materially changed. ' +
    '`findings` appends up to 10 short, evidence-backed facts. Every finding must cite one or more successful tool receipt ids from this run; failed tools, model turns and mission bookkeeping are not evidence. Findings without a valid successful tool receipt are rejected. `observations` appends tool-backed observations, each citing successful tool receipts. These are reports of tool output, not independent proof. `hypotheses` replaces the current unverified hypotheses; each must cite successful tool receipts and must remain labelled as a hypothesis until independently verified. `unknowns` replaces the current open questions; unresolved information must stay unknown rather than being guessed. A new `goal` starts a fresh mission and clears old findings and world model. `nextStep` states what you will do next. ' +
    'You cannot finish while steps are pending or in_progress: complete them, or mark them blocked/skipped with a reason. The plan and findings survive context compaction, so record anything you will need later.',
  inputSchema: Object.freeze({
    type: 'object',
    properties: {
      goal: { type: 'string', minLength: 3, maxLength: MISSION_LIMITS.goalChars },
      plan: {
        type: 'array', maxItems: MISSION_LIMITS.planSteps,
        items: {
          type: 'object',
          properties: {
            title: { type: 'string', minLength: 2, maxLength: MISSION_LIMITS.stepTitleChars },
            status: { type: 'string', enum: [...PLAN_STATUSES] },
            note: { type: 'string', maxLength: MISSION_LIMITS.stepNoteChars }
          },
          required: ['title', 'status'], additionalProperties: false
        }
      },
      findings: {
        type: 'array', maxItems: MISSION_LIMITS.findingsPerUpdate,
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', minLength: 3, maxLength: MISSION_LIMITS.findingChars },
            receipts: { type: 'array', minItems: 1, maxItems: MISSION_LIMITS.receiptRefsPerFinding, items: { type: 'string', minLength: 1, maxLength: 40 } }
          },
          required: ['text', 'receipts'], additionalProperties: false
        }
      },
      observations: {
        type: 'array', maxItems: MISSION_LIMITS.observationsPerUpdate,
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', minLength: 3, maxLength: MISSION_LIMITS.observationChars },
            receipts: { type: 'array', minItems: 1, maxItems: MISSION_LIMITS.receiptRefsPerFinding, items: { type: 'string', minLength: 1, maxLength: 40 } }
          },
          required: ['text', 'receipts'], additionalProperties: false
        }
      },
      hypotheses: {
        type: 'array', maxItems: MISSION_LIMITS.hypothesesPerUpdate,
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', minLength: 3, maxLength: MISSION_LIMITS.hypothesisChars },
            receipts: { type: 'array', minItems: 1, maxItems: MISSION_LIMITS.receiptRefsPerFinding, items: { type: 'string', minLength: 1, maxLength: 40 } }
          },
          required: ['text', 'receipts'], additionalProperties: false
        }
      },
      unknowns: {
        type: 'array', maxItems: MISSION_LIMITS.unknownsPerUpdate,
        items: { type: 'string', minLength: 3, maxLength: MISSION_LIMITS.unknownChars }
      },
      nextStep: { type: 'string', maxLength: MISSION_LIMITS.nextStepChars }
    },
    additionalProperties: false
  })
});

const clean = (value, max) => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);

export function createMissionMemory({ goal = '' } = {}) {
  return { goal: clean(goal, MISSION_LIMITS.goalChars), plan: [], findings: [], worldModel: { observations: [], hypotheses: [], unknowns: [] }, nextStep: '', updates: 0 };
}

export function openSteps(memory) {
  return (memory?.plan ?? []).filter(step => OPEN.has(step.status));
}

/**
 * Apply one update_plan call. Returns a new memory (the input is not mutated) and
 * a list of corrections the loop reports back to the model. `knownReceiptIds` keeps
 * findings from citing receipts that do not exist.
 */
export function applyPlanUpdate(memory, update = {}, { knownReceiptIds = new Set() } = {}) {
  const next = { ...memory, plan: [...memory.plan], findings: [...memory.findings], worldModel: { observations: [...(memory.worldModel?.observations ?? [])], hypotheses: [...(memory.worldModel?.hypotheses ?? [])], unknowns: [...(memory.worldModel?.unknowns ?? [])] }, updates: memory.updates + 1 };
  const corrections = [];
  if (typeof update.goal === 'string' && clean(update.goal, MISSION_LIMITS.goalChars) && clean(update.goal, MISSION_LIMITS.goalChars) !== next.goal) {
    next.goal = clean(update.goal, MISSION_LIMITS.goalChars);
    next.findings = [];
    next.plan = [];
    next.worldModel = { observations: [], hypotheses: [], unknowns: [] };
  }
  if (Array.isArray(update.plan)) {
    // Replanning may reorder or refine the DAG. Preserve identity for unchanged work
    // and allocate new monotonic IDs instead of silently renumbering every later step.
    const priorByTitle = new Map();
    let nextId = 1;
    for (const prior of next.plan) {
      if (Number.isSafeInteger(prior?.id) && prior.id > 0) nextId = Math.max(nextId, prior.id + 1);
      const key = clean(prior?.title, MISSION_LIMITS.stepTitleChars).toLowerCase();
      if (!key || !Number.isSafeInteger(prior?.id) || prior.id < 1) continue;
      const ids = priorByTitle.get(key) ?? [];
      ids.push(prior.id);
      priorByTitle.set(key, ids);
    }
    next.plan = update.plan.slice(0, MISSION_LIMITS.planSteps).map(step => {
      const title = clean(step.title, MISSION_LIMITS.stepTitleChars);
      const key = title.toLowerCase();
      const priorIds = priorByTitle.get(key);
      const id = priorIds?.length ? priorIds.shift() : nextId++;
      return {
        id,
        title,
        status: PLAN_STATUSES.includes(step.status) ? step.status : 'pending',
        ...(step.note ? { note: clean(step.note, MISSION_LIMITS.stepNoteChars) } : {})
      };
    }).filter(step => step.title);
    const active = next.plan.filter(step => step.status === 'in_progress');
    if (active.length > 1) {
      for (const step of active.slice(1)) step.status = 'pending';
      corrections.push('ONLY_ONE_STEP_IN_PROGRESS');
    }
  }
  if (Array.isArray(update.findings)) {
    for (const finding of update.findings.slice(0, MISSION_LIMITS.findingsPerUpdate)) {
      const text = clean(finding.text, MISSION_LIMITS.findingChars);
      if (!text) continue;
      const cited = [...new Set((Array.isArray(finding.receipts) ? finding.receipts : []).map(ref => clean(ref, 40)).filter(Boolean))];
      const receipts = cited.filter(ref => knownReceiptIds.has(ref)).slice(0, MISSION_LIMITS.receiptRefsPerFinding);
      if (receipts.length < cited.length) corrections.push('UNKNOWN_RECEIPT_REFERENCES_DROPPED');
      if (!receipts.length) {
        corrections.push('UNSUPPORTED_FINDING_DROPPED');
        continue;
      }
      next.findings.push({ text, receipts });
    }
    if (next.findings.length > MISSION_LIMITS.findings) {
      next.findings = next.findings.slice(-MISSION_LIMITS.findings);
      corrections.push('OLDEST_FINDINGS_DROPPED');
    }
  }
  if (Array.isArray(update.observations)) {
    const incoming = [];
    for (const observation of update.observations.slice(0, MISSION_LIMITS.observationsPerUpdate)) {
      const text = clean(observation?.text, MISSION_LIMITS.observationChars);
      if (!text) continue;
      const cited = [...new Set((Array.isArray(observation.receipts) ? observation.receipts : []).map(ref => clean(ref, 40)).filter(Boolean))];
      const receipts = cited.filter(ref => knownReceiptIds.has(ref)).slice(0, MISSION_LIMITS.receiptRefsPerFinding);
      if (receipts.length < cited.length) corrections.push('WORLD_UNKNOWN_RECEIPT_REFERENCES_DROPPED');
      if (!receipts.length) { corrections.push('WORLD_UNSUPPORTED_OBSERVATION_DROPPED'); continue; }
      incoming.push({ text, receipts });
    }
    for (const observation of incoming) {
      const prior = next.worldModel.observations.find(item => item.text.toLowerCase() === observation.text.toLowerCase());
      if (prior) {
        prior.receipts = [...new Set([...prior.receipts, ...observation.receipts])].slice(0, MISSION_LIMITS.receiptRefsPerFinding);
        continue;
      }
      next.worldModel.observations.push(observation);
    }
    if (next.worldModel.observations.length > MISSION_LIMITS.observations) {
      next.worldModel.observations = next.worldModel.observations.slice(-MISSION_LIMITS.observations);
      corrections.push('OLDEST_WORLD_OBSERVATIONS_DROPPED');
    }
  }
  if (Array.isArray(update.hypotheses)) {
    const hypotheses = [];
    for (const hypothesis of update.hypotheses.slice(0, MISSION_LIMITS.hypothesesPerUpdate)) {
      const text = clean(hypothesis?.text, MISSION_LIMITS.hypothesisChars);
      if (!text) continue;
      const cited = [...new Set((Array.isArray(hypothesis.receipts) ? hypothesis.receipts : []).map(ref => clean(ref, 40)).filter(Boolean))];
      const receipts = cited.filter(ref => knownReceiptIds.has(ref)).slice(0, MISSION_LIMITS.receiptRefsPerFinding);
      if (receipts.length < cited.length) corrections.push('WORLD_UNKNOWN_RECEIPT_REFERENCES_DROPPED');
      if (!receipts.length) { corrections.push('WORLD_UNSUPPORTED_HYPOTHESIS_DROPPED'); continue; }
      if (!hypotheses.some(item => item.text.toLowerCase() === text.toLowerCase())) hypotheses.push({ text, receipts });
    }
    if (hypotheses.length || update.hypotheses.length === 0) next.worldModel.hypotheses = hypotheses;
    else corrections.push('WORLD_PRIOR_HYPOTHESES_PRESERVED');
  }
  if (Array.isArray(update.unknowns)) {
    next.worldModel.unknowns = [...new Set(update.unknowns.slice(0, MISSION_LIMITS.unknownsPerUpdate)
      .map(value => clean(value, MISSION_LIMITS.unknownChars)).filter(Boolean))].slice(0, MISSION_LIMITS.unknowns);
  }
  if (typeof update.nextStep === 'string') next.nextStep = clean(update.nextStep, MISSION_LIMITS.nextStepChars);
  return { memory: next, corrections };
}

const mark = { pending: '[ ]', in_progress: '[>]', done: '[x]', blocked: '[!]', skipped: '[-]' };

export function worldModelText(memory) {
  const world = memory?.worldModel ?? {};
  const observations = (world.observations ?? []).map((item, index) =>
    (index + 1) + '. ' + item.text + ' [' + item.receipts.join(', ') + ']').join('\n');
  const hypotheses = (world.hypotheses ?? []).map((item, index) =>
    (index + 1) + '. HYPOTHESIS (unverified): ' + item.text + ' [' + item.receipts.join(', ') + ']').join('\n');
  const unknowns = (world.unknowns ?? []).map((item, index) => (index + 1) + '. ' + item).join('\n');
  return [
    observations ? 'World observations (tool-reported, not independently verified):\n' + observations : '',
    hypotheses ? 'Unverified hypotheses (never present these as facts):\n' + hypotheses : '',
    unknowns ? 'Open uncertainties (unknown, not assumed false):\n' + unknowns : ''
  ].filter(Boolean).join('\n');
}

export function planText(memory) {
  const plan = memory.plan.map(step => mark[step.status] + ' ' + step.id + '. ' + step.title + (step.note ? ' — ' + step.note : '')).join('\n');
  const findings = memory.findings.map((finding, index) => (index + 1) + '. ' + finding.text + (finding.receipts.length ? ' (' + finding.receipts.join(', ') + ')' : '')).join('\n');
  return [
    'Goal: ' + (memory.goal || '(not set)'),
    'Plan:\n' + (plan || '(no plan yet)'),
    findings ? 'Findings:\n' + findings : '',
    worldModelText(memory),
    memory.nextStep ? 'Next step: ' + memory.nextStep : ''
  ].filter(Boolean).join('\n');
}

/** One line per receipt: enough to remember what was done and where to look. */
export function receiptDigest(receipts, limit = 60) {
  return (Array.isArray(receipts) ? receipts : []).filter(receipt => receipt?.kind === 'tool').slice(-limit).map(receipt => {
    const output = receipt.output ?? {}, input = receipt.input ?? {};
    const detail = [
      input.url ?? output.url, input.query, input.path ?? output.path,
      Number.isInteger(output.exitCode) ? 'exit ' + output.exitCode : null,
      output.title ? '\"' + String(output.title).slice(0, 80) + '\"' : null,
      output.reason ?? output.error ?? null
    ].filter(Boolean).map(value => String(value).slice(0, 140)).join(' · ');
    return (receipt.id ?? '?') + ' ' + receipt.name + ' ' + receipt.status + (detail ? ' · ' + detail : '');
  }).join('\n');
}

/** Compact brief that replaces the conversation when the context is rebuilt. */
export function missionBrief(memory, receipts, { step, maxSteps, toolCalls, maxToolCalls, elapsedMs, reason = 'context_limit' } = {}) {
  return [
    'MISSION BRIEF — the conversation was compacted (' + reason + '). This brief, the owner messages above and the latest tool results below are your full working context. ' +
      'Receipts listed here are authoritative records of completed work: do not repeat completed reads or actions; continue from the next open plan step.',
    planText(memory),
    'Progress: step ' + step + ' of ' + maxSteps + ', ' + toolCalls + ' of ' + maxToolCalls + ' tool calls used, ' + Math.round((elapsedMs ?? 0) / 1000) + ' s elapsed.',
    'Receipts so far (newest last):\n' + (receiptDigest(receipts) || '(none)')
  ].join('\n\n');
}

/** Visible summary of unfinished work, appended to an answer that ends with open steps. */
export function remainingPlanText(memory) {
  const open = openSteps(memory);
  if (!open.length) return '';
  return '\n\nÅterstående plan (skriv "fortsätt" så tar jag vid här):\n' +
    open.map(step => '- ' + step.title + (step.status === 'in_progress' ? ' (pågår)' : '') + (step.note ? ' — ' + step.note : '')).join('\n');
}

/** Rough provider-neutral context size: characters of everything the model will receive. */
/**
 * An image costs the model a bounded number of tokens however many base64 characters it has, so
 * it counts as a fixed size here. Counting its base64 text made one screenshot look like a whole
 * context window: the loop then compacted after every browser step and dropped the very
 * screenshot the model had just taken.
 */
export const IMAGE_CONTEXT_CHARS = 6000;
export const isImagePart = part => Boolean(part) && typeof part === 'object' &&
  (part.type === 'input_image' || part.type === 'image' || part.type === 'image_url');
function partChars(part) {
  if (isImagePart(part)) return IMAGE_CONTEXT_CHARS;
  if (typeof part === 'string') return part.length;
  if (typeof part?.text === 'string') return part.text.length + 16;
  return JSON.stringify(part ?? '').length;
}

export function contextChars(messages) {
  let total = 0;
  for (const message of messages) {
    const content = message?.content;
    if (typeof content === 'string') total += content.length;
    else if (Array.isArray(content)) for (const part of content) total += partChars(part);
    else total += JSON.stringify(content ?? '').length;
    if (Array.isArray(message?.toolCalls)) total += JSON.stringify(message.toolCalls).length;
  }
  return total;
}

export const RETIRED_IMAGE_TEXT = '[An earlier screenshot was removed from context. Take a new snapshot if you need to see the page again.]';
/**
 * Keep only the newest `keep` tool screenshots in context; older ones become a short note. Bounds
 * request size and cost on long browser missions while the model always sees its latest views.
 * Images the owner attached (user messages) are never touched.
 */
export function retireOldToolImages(messages, keep) {
  let seen = 0, retired = 0;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message?.role !== 'tool' || !Array.isArray(message.content) || !message.content.some(isImagePart)) continue;
    const parts = [];
    for (let at = message.content.length - 1; at >= 0; at--) {
      const part = message.content[at];
      if (isImagePart(part) && ++seen > keep) { retired++; parts.unshift({ type: 'input_text', text: RETIRED_IMAGE_TEXT }); }
      else parts.unshift(part);
    }
    if (parts.some((part, at) => part !== message.content[at])) messages[index] = { ...message, content: parts };
  }
  return retired;
}
