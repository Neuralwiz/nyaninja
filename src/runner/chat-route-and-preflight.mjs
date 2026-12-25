/**
 * Early chat routing and preflight.
 *
 * Model, toolScope and source-evidence requirements are decided here, before
 * the Operator catalog is assembled. This module does not own a journal,
 * Mission engine or receipt store; callers keep the existing Operator path.
 */
import {
  composeAdaptiveResourcePlan,
  hasPublicWebTarget,
  isBoundedSourceInspectRequest,
  isBrowserExecutionRequest,
  isConstructionExecutionRequest,
  isDirectKnowledgeQuestion,
  isEngineeringRepairRequest,
  isIndependentWebMission,
  isOrdinaryChatQuestion,
  isOwnProductSourceRequest,
  isPublicResearchRequest,
  isPublicUrlReadRequest,
  isRepositoryEngineeringRequest,
  isSimpleConversation,
  isSourceInspectionRequest,
  missionPolicyMessage
} from './chat-policy.mjs';
import { composeSourceInspectAllowlist, sourceInspectCapabilities } from '../core/source-inspect-allowlist.mjs';
import { resolveNamedFileInspectionTarget } from '../core/named-file-inspection.mjs';

export const CHAT_ROUTE_SCHEMA = 'nyaninja/chat-route-and-preflight/v1';

export function chatTurnRequiresSourceRead(message = '', { ownerGoal = '' } = {}) {
  if (isPublicUrlReadRequest(message)) return true;
  // Named-site research must not skip source checks just because no tool ran.
  // Generic compare/research without a URL keeps the previous evidence rule:
  // source checks apply after this run actually searched or read a page.
  return isPublicResearchRequest(message, { ownerGoal }) && hasPublicWebTarget(message);
}

export function resolveChatPolicyMessage({
  message = '', ownerGoal = '', hasMission = false, resumed = false
} = {}) {
  return missionPolicyMessage({ message, ownerGoal, hasMission, resumed }) || String(message ?? '');
}

/**
 * Fetch the remaining Mission/grant budget used by resource planning.
 * Failures stay conservative: a missing budget read does not invent remainingUsd.
 */
export async function resolveChatRemainingUsd({
  agentGrant = null,
  projectCoordinator = null,
  missionId = null,
  missionContext = null,
  missionContinuationAuthorization = null,
  runId = null
} = {}) {
  if (missionContext?.resumed === true && !agentGrant && !missionContinuationAuthorization &&
      projectCoordinator && missionId && typeof projectCoordinator.continueMissionModelCostBudget === 'function') {
    try { await projectCoordinator.continueMissionModelCostBudget({ missionId, grantKey: runId }); }
    catch { /* The atomic reservation remains authoritative if migration is unavailable. */ }
  }
  let remainingUsd = Number.isFinite(agentGrant?.remainingUsd) ? agentGrant.remainingUsd : null;
  if (projectCoordinator && missionId && typeof projectCoordinator.getMissionModelCostBudget === 'function') {
    try {
      const budget = await projectCoordinator.getMissionModelCostBudget({ missionId });
      const missionRemaining = Number.isSafeInteger(budget?.remainingMicroUsd) ? budget.remainingMicroUsd / 1_000_000 : null;
      if (missionRemaining != null) remainingUsd = remainingUsd == null ? missionRemaining : Math.min(remainingUsd, missionRemaining);
    } catch { /* Keep the grant remainder when the Mission budget cannot be read. */ }
  }
  return remainingUsd;
}

export function composeChatRouteAndPreflight({
  message = '',
  ownerGoal = '',
  remainingUsd = null,
  webSearch = false,
  hasMission = false,
  resumed = false
} = {}) {
  const policyMessage = resolveChatPolicyMessage({ message, ownerGoal, hasMission, resumed });
  const resourcePlan = composeAdaptiveResourcePlan({
    message: policyMessage, ownerGoal, remainingUsd, webSearch
  });
  const urlRead = isPublicUrlReadRequest(policyMessage);
  const research = isPublicResearchRequest(policyMessage, { ownerGoal });
  const browserExecution = isBrowserExecutionRequest(policyMessage);
  const sourceReadRequired = chatTurnRequiresSourceRead(policyMessage, { ownerGoal });
  const ordinaryQuestion = isOrdinaryChatQuestion(message) || isSimpleConversation(message);
  const directKnowledge = (isDirectKnowledgeQuestion(message) || isSimpleConversation(message)) &&
    webSearch !== true;
  const namedFileTarget = resolveNamedFileInspectionTarget(policyMessage);
  return Object.freeze({
    schema: CHAT_ROUTE_SCHEMA,
    policyMessage,
    resourcePlan,
    model: resourcePlan.model,
    toolScope: resourcePlan.toolScope,
    promptScope: resourcePlan.promptScope,
    reasoningEffort: resourcePlan.reasoningEffort,
    maxOutputTokens: resourcePlan.maxOutputTokens,
    maxContextChars: resourcePlan.maxContextChars,
    urlRead,
    research,
    browserExecution,
    sourceReadRequired,
    ordinaryQuestion,
    directKnowledge,
    skipProjectMemory: directKnowledge,
    skipPriorMissionFanout: ordinaryQuestion,
    independentWebMission: isIndependentWebMission(policyMessage),
    repositoryEngineering: isRepositoryEngineeringRequest(policyMessage),
    ownProductSource: isOwnProductSourceRequest(policyMessage),
    boundedSourceInspect: isBoundedSourceInspectRequest(policyMessage),
    sourceInspection: isSourceInspectionRequest(policyMessage),
    engineeringRepair: isEngineeringRepairRequest(policyMessage),
    construction: isConstructionExecutionRequest(policyMessage),
    namedFileTarget,
    sourceInspectDispatchAllowlist: resourcePlan.toolScope === 'source_inspect'
      ? composeSourceInspectAllowlist({
        repositoryKnown: namedFileTarget.repositoryStatus === 'named' || namedFileTarget.repositoryStatus === 'own_product',
        connectionValidationRequired: true,
        planPersistence: true,
        workspaceRead: false
      })
      : null
  });
}

export function composeChatToolCapabilities({
  toolScope = 'full',
  policyMessage = '',
  ownerGoal = '',
  projectOwned = false,
  workspaceAvailable = false,
  agentGrant = null,
  missionId = null,
  missionRunStarted = false,
  subNinjaEnabled = false,
  executionReady = false,
  browserExecutionReady = false,
  handoffAvailable = false,
  missionExecutionReady = false,
  workspaceCapabilities = [],
  executionCapabilities = [],
  memoryCapabilities = [],
  missionCapabilities = [],
  missionExecutionCapabilities = [],
  missionExperimentCapabilities = [],
  missionResearchCapabilities = [],
  opsSecretReadCapabilities = [],
  opsHttpCapabilities = [],
  opsCloudflareReadCapabilities = [],
  opsCloudflareWriteCapabilities = [],
  delegatedCapabilities = null
} = {}) {
  const planned = toolScope === 'none' ? []
    : toolScope === 'research' ? ['web.search', 'web.read']
    : toolScope === 'source_inspect' ? [
      ...sourceInspectCapabilities({ connectionValidationRequired: true }),
      ...(workspaceAvailable ? ['workspace.read'] : [])
    ]
    : toolScope === 'compact' ? [
      'web.read',
      ...(workspaceAvailable ? ['workspace.read', 'workspace.history.read'] : []),
      ...(workspaceAvailable ? ['github.repositories.read'] : []),
      'mission.plan.commit'
    ]
    : isPublicResearchRequest(policyMessage, { ownerGoal }) ? ['web.search', 'web.read']
    : [
      ...(subNinjaEnabled ? ['agent.review'] : []),
      'web.search',
      'web.read',
      ...(projectOwned ? workspaceCapabilities : []),
      ...(projectOwned ? ['github.connection.read', 'github.repositories.read'] : []),
      ...(projectOwned && !agentGrant && missionId && missionRunStarted ? ['github.writeback'] : []),
      ...(projectOwned && !agentGrant && missionId ? [
        ...opsSecretReadCapabilities, ...opsHttpCapabilities,
        ...opsCloudflareReadCapabilities, ...opsCloudflareWriteCapabilities
      ] : []),
      ...(projectOwned && missionId ? memoryCapabilities : []),
      ...(missionId && missionRunStarted ? missionResearchCapabilities : []),
      ...(missionId && missionRunStarted ? ['owner.decision'] : []),
      ...(executionReady ? executionCapabilities.filter(capability => !['browser.inspect', 'browser.interact', 'browser.handoff'].includes(capability)) : []),
      ...(browserExecutionReady ? ['browser.inspect', 'browser.interact'] : []),
      ...(handoffAvailable ? ['browser.handoff'] : []),
      ...(missionExecutionReady ? [...missionCapabilities, ...missionExecutionCapabilities, ...missionExperimentCapabilities] : [])
    ];
  if (!agentGrant) return planned;
  const allowed = new Set(Array.isArray(delegatedCapabilities) ? delegatedCapabilities : []);
  return planned.filter(capability => allowed.has(capability));
}
