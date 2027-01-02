import { classifyToolOutcome } from './tool-outcome-classification.mjs';
import { composeObservationWorkingSet, formatObservationWorkingSet } from './investigation-target.mjs';
import { composeCausalHypothesisSet, formatCausalHypothesisSet } from './causal-hypothesis.mjs';
import { composeObservationBatch, composeTypedObservations, formatObservationBatch, formatTypedObservations } from './observation-batch.mjs';
import { projectNegativeKnowledge, formatNegativeKnowledge, strategyEnvironmentFromReceipts } from './negative-knowledge.mjs';
import { composeCognitiveDeltaFromReceipts, formatCognitiveDelta } from './cognitive-delta.mjs';
import { constructionProductUnderstanding, formatConstructionObservation, formatConstructionProductUnderstanding } from './construction-finish-guard.mjs';
import { analyzeMissionTrajectory, formatMissionTrajectory } from './mission-trajectory.mjs';
import { composeObservationFeedback, formatObservationFeedback } from './adaptive-observation.mjs';
import { compactContextSegments } from './incremental-context.mjs';

const receiptSegmentCache = new Map();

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
  receiptRefsPerFinding: 6
});

export const PLAN_STATUSES = Object.freeze(['pending', 'in_progress', 'done', 'blocked', 'skipped']);
const OPEN = new Set(['pending', 'in_progress']);

export const UPDATE_PLAN_TOOL = Object.freeze({
  name: 'update_plan',
  version: '1.0.0',
  description: 'Display-only working memory for this mission (free: no tool budget). It does not commit a Mission DAG, allocate taskId/claimId, or authorize Laboratory execution. Use it at the start of any multi-step research or engineering task, and whenever the situation changes. For substantial engineering that needs independent Laboratory verification, call mission_commit_plan and then mission_laboratory_* or mission_execute_committed. For research, create steps such as “search official docs”, “read top sources”, “triangulate conflicts”, “summarize verified facts”. ' +
    '`plan` replaces the whole plan: up to 30 concrete steps, each with a status (pending, in_progress, done, blocked, skipped) and an optional short note; keep exactly one step in_progress. For done steps, include receipts from relevant successful work; a receipt reference alone does not establish completion. Preserve unfinished steps by title; explicitly mark obsolete steps skipped or blocked before removing them. ' +
    '`findings` appends up to 10 short facts you have established, each citing the receipt ids (e.g. r12) that prove it. `nextStep` states what you will do next. The owner goal is fixed during a running mission; adapt the plan, not the goal. ' +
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
            note: { type: 'string', maxLength: MISSION_LIMITS.stepNoteChars },
            optional: { type: 'boolean' },
            receipts: { type: 'array', maxItems: MISSION_LIMITS.receiptRefsPerFinding, items: { type: 'string', maxLength: 40 } }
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
            receipts: { type: 'array', maxItems: MISSION_LIMITS.receiptRefsPerFinding, items: { type: 'string', maxLength: 40 } }
          },
          required: ['text'], additionalProperties: false
        }
      },
      nextStep: { type: 'string', maxLength: MISSION_LIMITS.nextStepChars }
    },
    additionalProperties: false
  })
});

const clean = (value, max) => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);

export function createMissionMemory({ goal = '' } = {}) {
  return { goal: clean(goal, MISSION_LIMITS.goalChars), plan: [], findings: [], nextStep: '', updates: 0 };
}

export function openSteps(memory) {
  return (memory?.plan ?? []).filter(step => OPEN.has(step.status));
}

/**
 * Apply one update_plan call. Returns a new memory (the input is not mutated) and
 * a list of corrections the loop reports back to the model. `knownReceiptIds` keeps
 * findings from citing receipts that do not exist.
 */
export function applyPlanUpdate(memory, update = {}, { knownReceiptIds = new Set(), lockGoal = false, successfulToolReceiptIds = null } = {}) {
  const next = { ...memory, plan: [...memory.plan], findings: [...memory.findings], updates: memory.updates + 1 };
  const corrections = [];
  if (typeof update.goal === 'string' && clean(update.goal, MISSION_LIMITS.goalChars) && clean(update.goal, MISSION_LIMITS.goalChars) !== next.goal) {
    if (lockGoal && next.goal) {
      corrections.push('OWNER_GOAL_LOCKED');
    } else {
      next.goal = clean(update.goal, MISSION_LIMITS.goalChars);
      next.findings = [];
      next.plan = [];
      next.nextStep = '';
    }
  }
  if (Array.isArray(update.plan)) {
    next.plan = update.plan.slice(0, MISSION_LIMITS.planSteps).map((step, index) => ({
      id: index + 1,
      title: clean(step.title, MISSION_LIMITS.stepTitleChars),
      status: PLAN_STATUSES.includes(step.status) ? step.status : 'pending',
      ...(step.note ? { note: clean(step.note, MISSION_LIMITS.stepNoteChars) } : {}),
      ...(step.optional === true ? { optional: true } : {}),
      ...(lockGoal ? { receipts: [...new Set([...(memory.plan.find(prior => prior.title === clean(step.title, MISSION_LIMITS.stepTitleChars))?.receipts ?? []), ...(Array.isArray(step.receipts) ? step.receipts : [])].filter(ref => knownReceiptIds.has(ref)))].slice(-MISSION_LIMITS.receiptRefsPerFinding) } : {})
    })).filter(step => step.title);
    // A plan rewrite must not silently erase unfinished work. Explicitly mark
    // obsolete steps skipped or blocked with a reason before removing them.
    const titles=new Set(next.plan.map(step=>step.title));
    const omitted=memory.goal===next.goal?memory.plan.filter(step=>OPEN.has(step.status)&&!titles.has(step.title)):[];
    if(omitted.length){
      corrections.push('OPEN_PLAN_STEPS_OMITTED');
      const retained=omitted.map(step=>({...step,status:'pending'}));
      next.plan=[...next.plan.slice(0,Math.max(0,MISSION_LIMITS.planSteps-retained.length)),...retained].map((step,index)=>({...step,id:index+1}));
    }
    if (lockGoal) {
      const previous = new Map(memory.plan.map(step => [step.title, step]));
      next.plan = next.plan.map(step => {
        const prior = previous.get(step.title);
        if (['blocked', 'skipped'].includes(step.status) &&
            (!prior || OPEN.has(prior.status)) && !step.note) {
          corrections.push('PLAN_DISPOSITION_REASON_REQUIRED');
          return { ...step, status: prior?.status ?? 'pending' };
        }
        return step;
      });
    }
    if (lockGoal && successfulToolReceiptIds instanceof Set) {
      next.plan = next.plan.map(step => {
        const receipts = (step.receipts ?? []).filter(ref => successfulToolReceiptIds.has(ref));
        if (receipts.length !== (step.receipts ?? []).length) corrections.push('NON_SUCCESSFUL_TOOL_EVIDENCE_DROPPED');
        return { ...step, receipts };
      });
    }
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
      const cited = (Array.isArray(finding.receipts) ? finding.receipts : []).map(ref => clean(ref, 40)).filter(Boolean);
      const receipts = cited.filter(ref => knownReceiptIds.has(ref));
      if (receipts.length < cited.length) corrections.push('UNKNOWN_RECEIPT_REFERENCES_DROPPED');
      const existing=next.findings.findIndex(item=>item.text===text);
      const merged=[...new Set([...(existing>=0?next.findings[existing].receipts:[]),...receipts])].slice(-MISSION_LIMITS.receiptRefsPerFinding);
      if(existing>=0)next.findings.splice(existing,1);
      next.findings.push({text,receipts:merged});
    }
    if (next.findings.length > MISSION_LIMITS.findings) {
      const ranked=next.findings.map((item,index)=>({item,index})).sort((a,b)=>Number(Boolean(b.item.receipts.length))-Number(Boolean(a.item.receipts.length))||b.index-a.index);
      next.findings=ranked.slice(0,MISSION_LIMITS.findings).sort((a,b)=>a.index-b.index).map(entry=>entry.item);
      corrections.push('OLDEST_FINDINGS_DROPPED');
    }
  }
  if (typeof update.nextStep === 'string') next.nextStep = clean(update.nextStep, MISSION_LIMITS.nextStepChars);
  if (lockGoal && !next.nextStep && openSteps(next).length) {
    next.nextStep = (next.plan.find(step => step.status === 'in_progress') ?? openSteps(next)[0]).title;
    corrections.push('NEXT_STEP_RESTORED_FROM_PLAN');
  }
  return { memory: next, corrections };
}

const mark = { pending: '[ ]', in_progress: '[>]', done: '[x]', blocked: '[!]', skipped: '[-]' };

export function planText(memory) {
  const plan = memory.plan.map(step => mark[step.status] + ' ' + step.id + '. ' + step.title + (step.note ? ' — ' + step.note : '') +
    (step.status === 'done' && Array.isArray(step.receipts) ? (step.receipts.length ? ' [receipt references, support not established: ' + step.receipts.join(', ') + ']' : ' [self-reported completion; no receipt references]') : '')).join('\n');
  const findings = memory.findings.map((finding, index) => (index + 1) + '. ' + finding.text + (finding.receipts.length ? ' [receipt references, support not established: ' + finding.receipts.join(', ') + ']' : ' [unverified: no known receipt]')).join('\n');
  return [
    'Goal: ' + (memory.goal || '(not set)'),
    'Plan:\n' + (plan || '(no plan yet)'),
    findings ? 'Agent findings (working notes, not verified facts):\n' + findings : '',
    memory.nextStep ? 'Next step: ' + memory.nextStep : ''
  ].filter(Boolean).join('\n');
}

/** One line per receipt: enough to remember what was done and where to look. */
export function receiptDigest(receipts, limit = 60) {
  return (Array.isArray(receipts) ? receipts : []).filter(receipt => receipt?.kind === 'tool').slice(-limit).map(receipt => {
    const output = receipt.output ?? {}, input = receipt.input ?? {};
    const outcome = classifyToolOutcome(receipt);
    const detail = [
      input.url ?? output.url, input.query, input.repository ?? output.repository, input.path ?? output.path,
      output.commitSha ? 'commit '+output.commitSha : null,
      Number.isInteger(output.startLine)&&Number.isInteger(output.endLine)?'lines '+output.startLine+'–'+output.endLine:null,
      Number.isInteger(output.revision)?'revision '+output.revision:null,
      Number.isInteger(output.exitCode) ? 'exit ' + output.exitCode : null,
      output.title ? '\"' + String(output.title).slice(0, 80) + '\"' : null,
      output.reason ?? output.error ?? null
    ].filter(Boolean).map(value => String(value).slice(0, 140)).join(' · ');
    return (receipt.id ?? '?') + ' ' + receipt.name + ' ' + receipt.status +
      (receipt.historical === true ? ' · historical' : '') + (outcome === 'unknown' || outcome === 'partial' ? ' · semantic outcome unknown' : outcome === 'blocked' ? ' · semantic outcome blocked' : outcome === 'failure' ? ' · semantic outcome failed' : '') + (detail ? ' · ' + detail : '');
  }).join('\n');
}

/** Compact brief that replaces the conversation when the context is rebuilt. */
export function missionBrief(memory, receipts, {
  step, maxSteps, toolCalls, maxToolCalls, elapsedMs, reason = 'context_limit',
  priorReceipts = [], workspaceRevision = null, repository = null, sourceCommitSha = null
} = {}) {
  const historical = (Array.isArray(priorReceipts) ? priorReceipts : [])
    .filter(row => row?.historical === true && typeof row.priorRunId === 'string' &&
      (row.kind === 'tool' || row.kind === 'verification' ||
        (row.kind === 'cognition' && row.name === 'intelligence.pulse') ||
        (row.kind === 'mission' && ['mission.task_completed', 'mission.task_reverified'].includes(row.name))))
    .slice(-80);
  const evidence = [...historical, ...(Array.isArray(receipts) ? receipts : [])];
  compactContextSegments(evidence.map((receipt, index) => ({
    id: String(receipt?.id ?? 'receipt-' + index),
    digest: typeof receipt?.hash === 'string' ? receipt.hash : String(receipt?.id ?? index),
    revision: Number.isSafeInteger(receipt?.seq) ? receipt.seq : index + 1,
    dependencies: workspaceRevision != null ? [{ id: 'workspace', revision: workspaceRevision }] : [],
    text: String(receipt?.name ?? ''),
    status: 'active',
    rendered: String(receipt?.id ?? '') + ' ' + String(receipt?.name ?? '')
  })), {
    previous: [...receiptSegmentCache.values()],
    changedIds: evidence.filter(receipt => {
      const cached = receiptSegmentCache.get(String(receipt?.id ?? ''));
      return !cached || cached.digest !== receipt?.hash;
    }).map(receipt => String(receipt?.id ?? '')),
    goal: memory?.goal ?? ''
  });
  for (const receipt of evidence) {
    if (receipt?.id) receiptSegmentCache.set(receipt.id, {
      id: receipt.id, digest: receipt.hash ?? receipt.id, revision: receipt.seq ?? 1,
      dependencies: workspaceRevision != null ? [{ id: 'workspace', revision: workspaceRevision }] : [],
      rendered: receipt.id + ' ' + receipt.name, status: 'active'
    });
  }
  return [
    'MISSION BRIEF — the conversation was compacted (' + reason + '). This brief, the owner messages above and the latest tool results below are your full working context. ' +
      'Receipts listed here record observed outcomes, including failures and blocked actions. Do not treat failed or partial reads as completed work. Revalidate observations when the revision changes; continue from the next open plan step.',
    planText(memory),
    ...((memory.plan ?? []).some(item => item.status === 'done' && Array.isArray(item.receipts) && !item.receipts.length)
      ? ['EVIDENCE REVIEW: completed steps without successful tool references: ' +
        memory.plan.filter(item => item.status === 'done' && Array.isArray(item.receipts) && !item.receipts.length)
          .map(item => item.id + '. ' + item.title).join('; ') +
        '. For claims of external work, inspect relevant receipts or perform targeted verification. Pure reasoning does not require a tool. Do not repeat work solely to obtain a receipt.']
      : []),
    'Progress: step ' + step + ' of ' + maxSteps + ', ' + toolCalls + ' of ' + maxToolCalls + ' tool calls used, ' + Math.round((elapsedMs ?? 0) / 1000) + ' s elapsed.',
    'Receipts so far (newest last):\n' + (receiptDigest(evidence) || '(none)'),
    formatObservationWorkingSet(composeObservationWorkingSet({
      receipts: evidence, workspaceRevision, repository, sourceCommitSha
    })),
    formatObservationBatch(composeObservationBatch({
      receipts: evidence, repository, commitSha: sourceCommitSha
    })),
    formatTypedObservations(composeTypedObservations({ receipts: evidence })),
    formatObservationFeedback(composeObservationFeedback({
      receipts: evidence, repository, sourceCommitSha, workspaceRevision
    })),
    formatCausalHypothesisSet(composeCausalHypothesisSet({
      receipts: evidence, workspaceRevision, repository, sourceCommitSha
    })),
    formatNegativeKnowledge(projectNegativeKnowledge({
      receipts: evidence, workspaceRevision, repository, commitSha: sourceCommitSha,
      ...strategyEnvironmentFromReceipts(evidence)
    })),
    formatCognitiveDelta(composeCognitiveDeltaFromReceipts({ receipts: evidence })),
    formatConstructionProductUnderstanding(constructionProductUnderstanding(evidence)),
    formatConstructionObservation(evidence),
    formatMissionTrajectory(analyzeMissionTrajectory({ receipts: evidence }))
  ].filter(Boolean).join('\n\n');
}

/**
 * Compact, model-facing plan end-state. Injected on every mission turn so the
 * model can see which steps and verification remain before it answers.
 */
export function formatCurrentPlanState(memory, { verificationStatus = 'not_run' } = {}) {
  if (!memory || typeof memory !== 'object') return null;
  const open = openSteps(memory);
  const verification = ['passed', 'failed', 'blocked', 'unknown', 'not_run'].includes(verificationStatus) ? verificationStatus : 'not_run';
  const lines = (memory.plan ?? []).map(step =>
    (mark[step.status] ?? '[ ]') + ' ' + step.id + '. ' + step.title + ' (' + step.status + ')' +
    (step.note ? ' — ' + step.note : '')
  );
  return [
    'CURRENT PLAN STATE (working memory; not permission and not verification):',
    'Goal: ' + (memory.goal || '(not set)'),
    lines.length ? lines.join('\n') : '(no plan yet)',
    open.length
      ? 'OPEN STEPS (' + open.length + '): ' + open.map(step => step.id + '. ' + step.title + ' [' + step.status + ']').join('; ')
      : 'OPEN STEPS: none',
    memory.nextStep ? 'Next step: ' + memory.nextStep : 'Next step: ' + (open[0] ? open[0].title : 'none'),
    'Independent verification: ' + verification + '. Missing verification stays not_run. Failed, blocked or unknown checks stay distinct from passed. Never report verified without a passed independent verifier receipt.',
    open.length
      ? 'You cannot finish while steps are pending or in_progress. Complete the open steps, or mark them blocked or skipped with a concrete reason using update_plan.'
      : 'All plan steps are closed. Independent verification is still required before claiming the goal is verified.'
  ].join('\n');
}

/** Visible summary of unfinished work, appended to an answer that ends with open steps. */
export function remainingPlanText(memory) {
  const open = openSteps(memory);
  if (!open.length) return '';
  return '\n\nÅterstående plan (arbetet är sparat i samma uppdrag och kan återupptas):\n' +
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

export const RETIRED_IMAGE_TEXT = '[An earlier image was removed from context. Observe again if you need to see it.]';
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
    // One retirement marker per adjacent run is enough; retain all live images and other text.
    const compact = parts.filter((part, at) => !(part?.type === 'input_text' &&
      part.text === RETIRED_IMAGE_TEXT && parts[at - 1]?.type === 'input_text' &&
      parts[at - 1].text === RETIRED_IMAGE_TEXT));
    if (compact.length !== message.content.length || compact.some((part, at) => part !== message.content[at])) {
      messages[index] = { ...message, content: compact };
    }
  }
  return retired;
}
