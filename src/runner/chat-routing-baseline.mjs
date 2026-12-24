/**
 * Policy-level routing measurement for chat turns.
 * Live duration, cost and model rounds stay not_run unless a real run supplies them.
 */
import { composeChatOperatorSystemPrompt } from './chat-system-prompt.mjs';
import {
  chatModelForMessage,
  chatReasoningEffort,
  composeAdaptiveResourcePlan,
  isBoundedSourceInspectRequest,
  isDirectKnowledgeQuestion,
  isEngineeringRepairRequest,
  isPublicResearchRequest,
  isRepositoryEngineeringRequest,
  isSimpleConversation,
  isSourceInspectionRequest
} from './chat-policy.mjs';
import { classifyChatExecutionIntent } from '../core/source-inspection-intent.mjs';
import { composeSourceInspectAllowlist } from '../core/source-inspect-allowlist.mjs';
import { resolveNamedFileInspectionTarget } from '../core/named-file-inspection.mjs';

export const CHAT_ROUTING_BASELINE_SCHEMA = 'nyaninja/chat-routing-baseline/v1';
export const P0_BASELINE_PROMPTS = Object.freeze([
  'Vad är NyaNinja?',
  'Hur fungerar NyaNinjas chat?',
  'Läs src/core/agent-loop.mjs',
  'Gör en djup analys av NyaNinjas arkitektur',
  'Kartlägg verktygsregistreringen i NyaNinja',
  'Jämför agent-loop.mjs och chat-policy.mjs',
  'Reparera felet i src/core/agent-loop.mjs'
]);

/** Historical policy classification on main 4baa29ec, measured before this change. */
export const P0_MAIN_BASELINE_CLASSIFICATION = Object.freeze([
  Object.freeze({ message: 'Vad är NyaNinja?', intent: 'other', executionPath: 'none', model: 'grok-4.3', inspect: false, research: false, simple: true }),
  Object.freeze({ message: 'Hur fungerar NyaNinjas chat?', intent: 'other', executionPath: 'none', model: 'grok-4.3', inspect: false, research: false, simple: true }),
  Object.freeze({ message: 'Läs src/core/agent-loop.mjs', intent: 'other', executionPath: 'full', model: 'grok-4.3', inspect: false, research: false, simple: false }),
  Object.freeze({ message: 'Gör en djup analys av NyaNinjas arkitektur', intent: 'other', executionPath: 'full', model: 'grok-4.7', inspect: false, research: false, simple: false }),
  Object.freeze({ message: 'Kartlägg verktygsregistreringen i NyaNinja', intent: 'other', executionPath: 'full', model: 'grok-4.3', inspect: false, research: false, simple: false }),
  Object.freeze({ message: 'Jämför agent-loop.mjs och chat-policy.mjs', intent: 'other', executionPath: 'research', model: 'grok-4.3', inspect: false, research: true, simple: false }),
  Object.freeze({ message: 'Reparera felet i src/core/agent-loop.mjs', intent: 'other', executionPath: 'full', model: 'grok-4.7', inspect: false, research: false, simple: false })
]);

function unavailable(reason = 'not_run') {
  return Object.freeze({ status: reason, value: null, measured: false });
}

function measured(value) {
  return Object.freeze({ status: 'measured', value, measured: true });
}

function estimateTokens(chars) {
  return Math.ceil(Number(chars || 0) / 4);
}

export function projectChatRoutingBaseline({
  message = '',
  remainingUsd = null,
  live = null
} = {}) {
  const plan = composeAdaptiveResourcePlan({ message, remainingUsd });
  const intent = classifyChatExecutionIntent(message);
  const namedFile = resolveNamedFileInspectionTarget(message);
  const prompt = composeChatOperatorSystemPrompt({
    promptScope: plan.promptScope,
    policyMessage: message,
    message,
    directKnowledgeQuestion: isDirectKnowledgeQuestion(message),
    repositoryEngineering: isRepositoryEngineeringRequest(message)
  });
  const inspectAllowlist = plan.toolScope === 'source_inspect'
    ? composeSourceInspectAllowlist({ repositoryKnown: namedFile.repositoryStatus === 'named' || namedFile.repositoryStatus === 'own_product' })
    : null;
  const catalogSize = plan.toolScope === 'none' ? 0
    : plan.toolScope === 'research' ? 2
    : plan.toolScope === 'source_inspect' ? inspectAllowlist.length
    : null;
  const liveRun = live && typeof live === 'object' ? live : null;
  return Object.freeze({
    schema: CHAT_ROUTING_BASELINE_SCHEMA,
    message,
    intent: measured(intent),
    sourceInspection: measured(isSourceInspectionRequest(message)),
    repair: measured(isEngineeringRepairRequest(message)),
    engineering: measured(isRepositoryEngineeringRequest(message)),
    inspect: measured(isBoundedSourceInspectRequest(message)),
    research: measured(isPublicResearchRequest(message)),
    simple: measured(isSimpleConversation(message) || isDirectKnowledgeQuestion(message)),
    executionPath: measured(plan.toolScope),
    promptScope: measured(plan.promptScope),
    model: measured(plan.model),
    routedModel: measured(chatModelForMessage({ message })),
    reasoning: measured(plan.reasoningEffort),
    policyReasoning: measured(chatReasoningEffort({ message })),
    promptChars: measured(prompt.length),
    promptTokenEstimate: measured(estimateTokens(prompt.length)),
    toolCatalogSize: catalogSize == null ? unavailable('unavailable_without_runtime_registry') : measured(catalogSize),
    namedFile,
    live: Object.freeze({
      modelRounds: liveRun?.modelRounds != null ? measured(liveRun.modelRounds) : unavailable(),
      toolCalls: liveRun?.toolCalls != null ? measured(liveRun.toolCalls) : unavailable(),
      repeatedReads: liveRun?.repeatedReads != null ? measured(liveRun.repeatedReads) : unavailable(),
      cacheHits: liveRun?.cacheHits != null ? measured(liveRun.cacheHits) : unavailable(),
      durationMs: liveRun?.durationMs != null ? measured(liveRun.durationMs) : unavailable(),
      costUsd: liveRun?.costUsd != null ? measured(liveRun.costUsd) : unavailable()
    })
  });
}

export function projectP0BaselineSuite({ remainingUsd = null, liveByMessage = {} } = {}) {
  return Object.freeze(P0_BASELINE_PROMPTS.map(message => projectChatRoutingBaseline({
    message,
    remainingUsd,
    live: liveByMessage[message] ?? null
  })));
}
