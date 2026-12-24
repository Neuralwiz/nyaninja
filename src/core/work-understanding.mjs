/**
 * Deterministic work understanding over an owner assignment.
 * This is a projection for the existing Mission/Operator path. It does not
 * plan, authorize, execute, or declare completion.
 */
import { createHash } from 'node:crypto';
import { isSourceInspectionRequest } from './source-inspection-intent.mjs';

export const WORK_UNDERSTANDING_SCHEMA = 'nyaninja/work-understanding/v1';
export const OPERATING_MODES = Object.freeze(['coworker', 'candidate', 'apprentice', 'conversation']);

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function clip(value, max) {
  const text = String(value ?? '').trim();
  return text.length > max ? text.slice(0, max) : text;
}

function digest(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex');
}

export function resolveOperatingMode(goal = '', explicit = null) {
  if (typeof explicit === 'string' && OPERATING_MODES.includes(explicit)) return explicit;
  const text = String(goal ?? '');
  if (/\b(?:job candidate|candidate evaluation|hiring assignment|interview task|apply(?:ing)? for (?:a |the )?(?:job|role|position)|utvärdera(?:s)? som kandidat)\b/i.test(text)) {
    return 'candidate';
  }
  if (/\b(?:apprentice|learn(?:ing)? (?:an |this )?unfamiliar|lärling|nybörjarläge|transfer (?:the |this )?skill)\b/i.test(text)) {
    return 'apprentice';
  }
  if (text.trim().length <= 160 && /^(?:hi|hello|hey|hej|hallå|thanks|thank you|tack|ok|okej)\b/i.test(text.trim())) {
    return 'conversation';
  }
  if (/^(?:förklara|vad|hur|varför|vilken|vilka|what|why|how|explain|describe)\b/i.test(text.trim()) && text.length <= 240 &&
      !/\b(?:fix|repair|implement|build|inspect|investigate|debug|deploy|write|edit)\b/i.test(text) &&
      !isSourceInspectionRequest(text)) {
    return 'conversation';
  }
  return 'coworker';
}

function classifyRisk(goal) {
  const text = String(goal ?? '');
  if (/\b(?:deploy|production|merge to main|släpp|produktions?)\b/i.test(text)) return 'production';
  if (/\b(?:pay|purchase|buy|invoice|billing|köp|betala|faktura)\b/i.test(text)) return 'financial';
  if (/\b(?:delete|erase|drop database|irreversible|radera|ta bort permanent)\b/i.test(text)) return 'irreversible';
  if (/\b(?:email|tweet|post to|send (?:the |a )?(?:mail|message)|slack)\b/i.test(text)) return 'external_communication';
  if (/\b(?:publish|writeback|commit|pull request|github_writeback|publicera|öppna en pr)\b/i.test(text)) return 'publication';
  if (/\b(?:fix|repair|implement|edit|patch|refactor|write|ändra|reparera|implementera)\b/i.test(text)) return 'code_modification';
  if (/\b(?:create|build|save|workspace|skapa|bygg)\b/i.test(text)) return 'reversible_workspace';
  return 'read_only';
}

function requiredCapabilities(goal) {
  const text = String(goal ?? '');
  const capabilities = [];
  if (/\b(?:repo(?:sitory)?|github|codebase|kodbas|source|källkod|nyaninja|test|build|debug|defect|bugg)\b/i.test(text)) {
    capabilities.push('repository_inspect');
  }
  if (/\b(?:fix|repair|implement|patch|edit|refactor|reparera|implementera)\b/i.test(text)) {
    capabilities.push('workspace_edit', 'terminal_exec');
  }
  if (/\b(?:browser|website|web app|navigate|klicka|webbplats)\b/i.test(text)) capabilities.push('browser');
  if (/\b(?:research|investigate|compare|documentation|undersök|jämför)\b/i.test(text)) capabilities.push('research');
  if (/\b(?:verify|test|ci|bevisa|verifiera)\b/i.test(text)) capabilities.push('verification');
  if (capabilities.length === 0) capabilities.push('conversation');
  return Object.freeze([...new Set(capabilities)]);
}

function knowledgeGaps(goal, capabilities, { repositoryKnown = false } = {}) {
  const text = String(goal ?? '');
  const gaps = [];
  // A Studio workspace, failing test or local debug request is not an unnamed
  // GitHub repository. Ask which repository only when the owner named that surface.
  if (/\b(?:repo(?:sitory)?|github)\b/i.test(text) && repositoryKnown !== true &&
      !/\b(?:neuralwiz\/[a-z0-9._-]+|github\.com\/)\b/i.test(text)) {
    gaps.push('repository_identity');
  }
  if (capabilities.includes('browser') && !/https?:\/\//i.test(text)) gaps.push('target_url');
  if (/\b(?:this|that|it|det|den)\b/i.test(text) && text.trim().split(/\s+/).length <= 6) {
    gaps.push('referent');
  }
  return Object.freeze(gaps);
}

function clarificationQuestion(gaps) {
  if (gaps.includes('referent')) return 'Which specific artifact, repository or page should this assignment use?';
  if (gaps.includes('target_url')) return 'Which exact URL should be opened?';
  if (gaps.includes('repository_identity')) return 'Which repository should be inspected?';
  return null;
}

/**
 * Derive a bounded job model from the owner goal. Missing evidence stays
 * explicit. The model never invents acceptance that the owner did not state.
 */
export function composeWorkUnderstanding({
  goal = '',
  message = '',
  operatingMode = null,
  projectId = null,
  missionId = null,
  repositoryKnown = false
} = {}) {
  const objective = clip(goal || message, 4000);
  if (!objective) throw new Error('WORK_UNDERSTANDING_GOAL_REQUIRED');
  const mode = resolveOperatingMode(objective, operatingMode);
  const capabilities = requiredCapabilities(objective);
  const gaps = mode === 'conversation' ? Object.freeze([]) : knowledgeGaps(objective, capabilities, { repositoryKnown });
  const risk = mode === 'conversation' ? 'read_only' : classifyRisk(objective);
  const approvalRequired = ['publication', 'financial', 'irreversible', 'production', 'external_communication'].includes(risk);
  const question = mode === 'conversation' ? null : clarificationQuestion(gaps);
  const understanding = {
    schema: WORK_UNDERSTANDING_SCHEMA,
    operatingMode: mode,
    objective,
    objectiveDigest: digest(objective),
    deliverables: Object.freeze(mode === 'conversation'
      ? ['direct_answer']
      : ['observed_findings', 'executed_work', 'verification_status', 'honest_remainder']),
    acceptanceCriteria: Object.freeze(mode === 'conversation'
      ? ['answer_matches_question']
      : ['objective_addressed', 'claims_separated_from_evidence', 'independent_verification_or_explicit_not_run']),
    constraints: Object.freeze([
      'do_not_invent_requirements',
      'do_not_bypass_approval',
      'do_not_treat_model_prose_as_proof',
      ...(approvalRequired ? ['owner_approval_required_before_crossing_risk_boundary'] : ['autonomy_allowed_inside_existing_grants'])
    ]),
    availableContext: Object.freeze({
      projectId: typeof projectId === 'string' ? projectId : null,
      missionId: typeof missionId === 'string' ? missionId : null,
      currentMessage: clip(message || objective, 4000)
    }),
    knowledgeGaps: gaps,
    requiredCapabilities: capabilities,
    riskClassification: risk,
    approvalRequired,
    clarificationQuestion: question,
    proceedWithoutClarification: question == null,
    executionPlan: Object.freeze(mode === 'conversation'
      ? ['answer_directly']
      : ['inspect_current_state', 'fill_material_knowledge_gaps', 'execute_permitted_work', 'verify_independently', 'report_remainder']),
    verificationPlan: Object.freeze(mode === 'conversation'
      ? ['no_tool_proof_required']
      : ['bind_receipts', 'independent_verifier_or_not_run', 'do_not_self_certify']),
    completionConditions: Object.freeze(mode === 'conversation'
      ? ['question_answered']
      : ['requested_outcome_observed_or_blocker_named', 'verification_status_explicit', 'incomplete_work_listed']),
    authority: 'projection_only'
  };
  return Object.freeze({
    ...understanding,
    digest: digest(JSON.stringify(understanding))
  });
}

/**
 * Rebuild understanding for the current turn from the original Mission goal
 * plus the latest owner message. A later message can fill a gap; it cannot
 * erase a still-underspecified original assignment.
 */
export function composeTurnWorkUnderstanding({
  goal = '',
  message = '',
  operatingMode = null,
  projectId = null,
  missionId = null,
  repositoryKnown = false
} = {}) {
  const original = clip(goal || message, 4000);
  const current = clip(message || goal, 4000);
  const combined = original && current && original !== current
    ? clip(original + '\n' + current, 4000)
    : (original || current);
  return composeWorkUnderstanding({
    goal: combined,
    message: current || original,
    operatingMode,
    projectId,
    missionId,
    repositoryKnown
  });
}

export function ownerClarificationAnswer(understanding) {
  if (!isRecord(understanding) || understanding.proceedWithoutClarification === true) return null;
  const gaps = Array.isArray(understanding.knowledgeGaps) ? understanding.knowledgeGaps : [];
  if (gaps.includes('referent')) {
    return 'Vilken specifik artefakt, vilket repository eller vilken sida ska det här uppdraget använda?';
  }
  if (gaps.includes('target_url')) return 'Vilken exakt URL ska öppnas?';
  if (gaps.includes('repository_identity')) return 'Vilket repository ska inspekteras?';
  return typeof understanding.clarificationQuestion === 'string' ? understanding.clarificationQuestion : null;
}

export function workUnderstandingFromEvents(events, fallback = {}) {
  const rows = Array.isArray(events) ? events : [];
  for (let index = rows.length - 1; index >= 0; index--) {
    const payload = rows[index]?.payload;
    if (rows[index]?.type === 'mission.understanding_started' && isRecord(payload?.workUnderstanding) &&
        payload.workUnderstanding.schema === WORK_UNDERSTANDING_SCHEMA) {
      return payload.workUnderstanding;
    }
  }
  if (typeof fallback.goal === 'string' && fallback.goal.trim()) {
    return composeWorkUnderstanding(fallback);
  }
  return null;
}

export function renderWorkUnderstanding(understanding) {
  if (!isRecord(understanding) || understanding.schema !== WORK_UNDERSTANDING_SCHEMA) return '';
  return [
    'WORK UNDERSTANDING (projection, not permission or proof):',
    JSON.stringify({
      operatingMode: understanding.operatingMode,
      objective: understanding.objective,
      deliverables: understanding.deliverables,
      acceptanceCriteria: understanding.acceptanceCriteria,
      constraints: understanding.constraints,
      knowledgeGaps: understanding.knowledgeGaps,
      requiredCapabilities: understanding.requiredCapabilities,
      riskClassification: understanding.riskClassification,
      approvalRequired: understanding.approvalRequired,
      clarificationQuestion: understanding.clarificationQuestion,
      proceedWithoutClarification: understanding.proceedWithoutClarification,
      executionPlan: understanding.executionPlan,
      verificationPlan: understanding.verificationPlan,
      completionConditions: understanding.completionConditions
    })
  ].join('\n');
}
