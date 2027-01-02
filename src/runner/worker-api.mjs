import { handleGitHubProjectRoutes } from './github-project-routes.mjs';
import { persistOwnerGitHubConnection } from './owner-connections.mjs';
import { readProjectAccessPolicy } from './project-access-policy.mjs';
import { handleGitHubWebhookRequest } from './github-webhook-http.mjs';
import { executeCommittedMissionWithoutChat, settleContinuationLease } from './mission-continuation-adapter.mjs';
import { chatAnswerPolicy } from './answer-evidence-policy.mjs';
export { chatAnswerPolicy };
import { CHAT_BODY_LIMIT, chatModelConfigured } from './chat-http-handler.mjs';
import { recordOwnerChatStartFailure } from './chat-start-diagnostics.mjs';
import {
  assertRoleCredentialSeparation,
  coordinator,
  errorResponse,
  jobFromPath,
  projectFromPath,
  readJson,
  rejectMismatchedStaticRunnerIdentity,
  requireMappedCredential,
  requireRunnerCredential,
  requireSingleCredential,
  response,
  statusFor
} from './repair-control-http.mjs';
import { projectChatMessagesFromEvents, buildProjectMemoryContext, selectChatHistoryActivityFilter } from './project-memory-projection.mjs';
import { pageChatActivityFromEvents, projectChatActivityFromEvents } from './chat-activity-projection.mjs';
export { projectChatMessagesFromEvents, buildProjectMemoryContext, projectChatActivityFromEvents, pageChatActivityFromEvents };
import { chatAgentPolicy, chatReasoningEffort, isQuickBoundedGameRequest, isQuickArcadeRequest, projectAssetScopeForGoal, shouldOfferGameAssetTools, sourcesReadFromReceipts, swedishToolLabel } from './chat-policy.mjs';

export { chatAgentPolicy, chatReasoningEffort, isQuickBoundedGameRequest, isQuickArcadeRequest, projectAssetScopeForGoal, shouldOfferGameAssetTools, sourcesReadFromReceipts, swedishToolLabel };
export { publicRepairControlEnvironment } from './worker-environment.mjs';
import { nonCanonicalWorkerHostResponse } from './access-identity.mjs';
import { projectPreviewUrl, buildArtifactPreviewUrl, buildArtifactBrowserRunCode, summarizeBuildArtifactBrowserRun, buildPlayableArtifactEvent, buildArtifactStreamEvents, resolveBuildHtmlEntrypoint } from './artifact-browser-contract.mjs';
export { projectPreviewUrl, buildArtifactPreviewUrl, buildArtifactBrowserRunCode, summarizeBuildArtifactBrowserRun, buildPlayableArtifactEvent, buildArtifactStreamEvents, resolveBuildHtmlEntrypoint };
import { serveAssetPackFile } from './asset-pack-integration.mjs';
import { normalizeCreativeStudioComposition } from '../core/creative-studio-composition.mjs';
import {
  FRICTION_OBSERVATION_SCHEMA,
  createMirrorPacket,
  recordFrictionObservation
} from '../reality/friction-observation.mjs';
import { consolidateMissionExperience } from '../reality/experience-consolidation.mjs';
import { runMissionIntelligencePulse } from '../core/mission-intelligence-pulse.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { decodeCanonicalBase64 } from '../core/base64-validation.mjs';
import { createXaiCredits } from '../core/xai-credits.mjs';
import { createProjectAssetDeleteTool } from './project-asset-tools.mjs';
import { resolveChatMissionRecovery } from '../core/chat-mission-recovery.mjs';
import { projectAccessCookieHeader } from './project-access.mjs';
import { handleOwnerWorkspaceRequest, resolveWorkspaceProjectKey } from './owner-workspace-http.mjs';
import { GITHUB_API_USER_AGENT, exchangeGitHubUserCode } from './github-repository-provider.mjs';
import { delegatedAgentGrantFromRequest } from './delegated-agent-grant-store.mjs';
import { handleProjectImport } from './project-import.mjs';
import { deriveTaskReadiness } from '../core/mission-task-graph.mjs';
import { canonicalJson, RunJournal } from '../core/journal.mjs';
import { createMissionReplaySnapshot } from '../core/mission-replay-projection.mjs';
import { collectMissionEvidenceEntries, projectRequirementCoverage, workspaceTaskEvidenceCurrent } from '../core/requirement-coverage.mjs';
import {
  loadProjectBinaryAssetsForExecution,
  projectBinaryAssetInputDigest
} from './project-binary-assets.mjs';
export { loadProjectBinaryAssetsForExecution, projectBinaryAssetInputDigest };
import { summarizeProjectOutcome } from './project-outcome.mjs';
export { summarizeProjectOutcome };
import {
  chatMessageIdempotencyKey,
  handleXaiChat,
  repairWouldRun
} from './chat-runtime.mjs';
export { chatMessageIdempotencyKey, handleXaiChat, repairWouldRun };
import {
  authorizeProjectPreview,
  authorizeProjectOrGrant,
  executionAgentForProject,
  executionNamespaceFor,
  readCompleteWorkspaceText,
  isArtifactCapabilityToken,
  serveOwnerPreviewAsset,
  consumeRuntimeLaunchRequest,
  issueArtifactLaunch,
  issuePreviewLaunch,
  serveBuildArtifact,
  serveProjectPreviewFile
} from './project-preview-http.mjs';
import {
  artifactHostRole,
  artifactPublicOrigin,
  nonCanonicalArtifactPath,
  rejectNonCanonicalArtifactRequest
} from './artifact-access.mjs';
import {
  handleProjectBotRoutes,
  handleProjectFinanceRoutes,
  handleProjectContinuityRoutes,
  handleProjectMemoryRoutes,
  handleProjectWorkspaceReadRoutes
} from './owner-project-http.mjs';

/**
 * Project chats run in the mission's live run host (a Durable Object), not in this request: the
 * browser only subscribes, so a locked phone or a dropped connection no longer stops the agent.
 * Anything that is not a well-formed, owner-authorized project chat keeps the direct path, which
 * also produces the exact same validation errors as before.
 */
const LIVE_MISSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function liveRunHost(env, projectId, missionId) {
  return typeof env.CHAT_RUN_HOST?.getByName === 'function' ? env.CHAT_RUN_HOST.getByName(projectId + ':' + missionId) : null;
}
async function readLiveRunSnapshot(env, projectId, missionId) {
  const host = LIVE_MISSION_ID.test(missionId) ? liveRunHost(env, projectId, missionId) : null;
  if (!host) return null;
  try {
    const response = await host.fetch('https://live-run/state');
    const body = await response.json().catch(() => null);
    if (!response.ok || !body || typeof body !== 'object') return null;
    return {
      live: body.live === true,
      status: typeof body.status === 'string' ? body.status.slice(0, 64) : null,
      recorded: body.recorded === true
    };
  } catch {
    return null;
  }
}
function reconcileLastAgentRun(lastAgentRun, snapshot) {
  if (!lastAgentRun || typeof lastAgentRun !== 'object') return null;
  const receiptCount = Number.isSafeInteger(lastAgentRun.receiptCount) && lastAgentRun.receiptCount >= 0
    ? lastAgentRun.receiptCount : 0;
  let status = typeof lastAgentRun.status === 'string' ? lastAgentRun.status.slice(0, 64) : 'unknown';
  if (status === 'running' && snapshot && snapshot.live !== true) {
    status = ['failed', 'completed', 'stopped', 'timed_out', 'cancelled', 'paused'].includes(snapshot.status)
      ? snapshot.status
      : 'paused';
  }
  return { status, receiptCount };
}
function livePauseReason(snapshot) {
  if (!snapshot || snapshot.live === true) return null;
  if (snapshot.status === 'failed' || snapshot.status === 'rejected') return 'LIVE_RUN_FAILED';
  if (snapshot.status === 'paused' || snapshot.status === 'running') return 'LIVE_RUN_PAUSED';
  if (snapshot.status) return 'LIVE_RUN_ENDED';
  return snapshot.recorded === true ? 'LIVE_RUN_PAUSED' : 'LIVE_RUN_NOT_FOUND';
}
function cloneChatRequest(request) {
  try { return typeof request?.clone === 'function' ? request.clone() : request; }
  catch { return request; }
}
async function routeChat(request, env) {
  const diagnosticRequest = cloneChatRequest(request);
  try {
    const chat = await dispatchChat(request, env);
    if (!chat.ok) await recordOwnerChatStartFailure(diagnosticRequest, env, chat);
    return chat;
  } catch (error) {
    const chat = errorResponse(error);
    await recordOwnerChatStartFailure(diagnosticRequest, env, chat, error);
    return chat;
  }
}
async function dispatchChat(request, env) {
  if (request.method !== 'POST' || typeof env.CHAT_RUN_HOST?.getByName !== 'function') return handleXaiChat(request, env);
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return handleXaiChat(request, env);
  if (!chatModelConfigured(env)) return handleXaiChat(request, env);
  let body;
  try { body = await readJson(request.clone(), CHAT_BODY_LIMIT); } catch { return handleXaiChat(request, env); }
  const projectId = typeof body?.projectId === 'string' && /^[a-f0-9]{32}$/.test(body.projectId) ? body.projectId : null;
  const missionId = typeof body?.missionId === 'string' && LIVE_MISSION_ID.test(body.missionId) ? body.missionId : null;
  const delegationDepth = request.headers.get('x-nyaninja-delegation-depth') ?? body?.delegationDepth ?? null;
  if (delegationDepth != null && String(delegationDepth) !== '1') {
    return response(403, { ok: false, error: 'DELEGATION_DEPTH_EXCEEDED' });
  }
  const headerKey = request.headers.get('x-nyaninja-project-key');
  const grantToken = delegatedAgentGrantFromRequest(request);
  const projectKey = (typeof headerKey === 'string' && /^[a-f0-9]{64}$/.test(headerKey) ? headerKey : null) ??
    (projectId && !grantToken ? await resolveWorkspaceProjectKey(request, env, projectId) : null);
  if (!projectId || !missionId || env.RECEIPT_SIGNING_KEY_CONFIGURED !== true || typeof body.message !== 'string') {
    return handleXaiChat(request, env);
  }
  if (!grantToken && (typeof projectKey !== 'string' || !/^[a-f0-9]{64}$/.test(projectKey))) {
    return handleXaiChat(request, env);
  }
  try {
    if (grantToken) {
      const access = await coordinator(env, projectId).authorizeDelegatedAgentGrant({
        projectId, grantToken, scope: 'chat', depth: 1
      });
      if (!access?.authorized) return handleXaiChat(request, env);
    } else {
      const access = await coordinator(env, projectId).authorizeProjectAccess({ projectId, projectKey });
      if (!access?.authorized) return handleXaiChat(request, env);
    }
  } catch { return handleXaiChat(request, env); }
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const hosted = await liveRunHost(env, projectId, missionId).fetch('https://live-run/start', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      url: request.url,
      headers: {
        'cf-connecting-ip': ip,
        ...(grantToken ? { 'x-nyaninja-agent-grant': grantToken } : { 'x-nyaninja-project-key': projectKey }),
        ...(delegationDepth != null ? { 'x-nyaninja-delegation-depth': String(delegationDepth) } : {})
      },
      body
    })
  });
  const result = new Response(hosted.body, hosted);
  if (hosted.ok && projectKey) result.headers.set('set-cookie', projectAccessCookieHeader(projectId, projectKey));
  return result;
}
/**
 * The owner's real xAI credits (prepaid balance and today's spend) from the xAI Management API.
 * Read-only: it spends nothing and starts nothing. The management key stays in the Worker.
 */
const creditsReaders = new Map();
async function handleCredits(request, env) {
  const url = new URL(request.url);
  const projectId = url.searchParams.get('projectId');
  const headerKey = request.headers.get('x-nyaninja-project-key');
  const grantToken = delegatedAgentGrantFromRequest(request);
  const projectKey = (typeof headerKey === 'string' && /^[a-f0-9]{64}$/.test(headerKey) ? headerKey : null) ??
    (/^[a-f0-9]{32}$/.test(projectId ?? '') && !grantToken ? await resolveWorkspaceProjectKey(request, env, projectId) : null);
  if (!/^[a-f0-9]{32}$/.test(projectId ?? '')) return response(401, { ok: false, error: 'PROJECT_ACCESS_KEY_REQUIRED' });
  if (grantToken) {
    try {
      const access = await coordinator(env, projectId).authorizeDelegatedAgentGrant({
        projectId, grantToken, scope: 'credits.read', depth: 1
      });
      if (!access?.authorized) return response(403, { ok: false, error: access?.reason || 'DELEGATED_AGENT_GRANT_DENIED' });
      return response(200, {
        ok: true,
        source: 'delegated_agent_grant',
        remainingUsd: access.grant.remainingUsd,
        spentUsd: access.grant.spentUsd,
        budgetUsd: access.grant.budgetUsd,
        expiresAt: access.grant.expiresAt
      });
    } catch { return response(503, { ok: false, error: 'PROJECT_ACCESS_STORE_UNAVAILABLE' }); }
  }
  if (!/^[a-f0-9]{64}$/.test(projectKey ?? '')) return response(401, { ok: false, error: 'PROJECT_ACCESS_KEY_REQUIRED' });
  try {
    const access = await coordinator(env, projectId).authorizeProjectAccess({ projectId, projectKey });
    if (!access?.authorized) return response(403, { ok: false, error: 'PROJECT_ACCESS_DENIED' });
  } catch { return response(503, { ok: false, error: 'PROJECT_ACCESS_STORE_UNAVAILABLE' }); }
  // One reader per key keeps the short cache alive between requests inside the same isolate.
  const cacheKey = String(env.XAI_MANAGEMENT_KEY ?? '') + '|' + String(env.XAI_TEAM_ID ?? '');
  let reader = creditsReaders.get(cacheKey);
  if (!reader) {
    if (creditsReaders.size > 4) creditsReaders.clear();
    reader = createXaiCredits({ managementKey: env.XAI_MANAGEMENT_KEY, teamId: env.XAI_TEAM_ID });
    creditsReaders.set(cacheKey, reader);
  }
  return response(200, { ok: true, ...(await reader.read()) });
}

async function handleDelegatedAgentGrantRoutes(request, env, parts, projectId) {
  const access = await authorizeProjectPreview(request, projectId, env);
  if (access.response) return access.response;
  const project = access.project;
  if (typeof project.mintDelegatedAgentGrant !== 'function' ||
      typeof project.listDelegatedAgentGrants !== 'function' ||
      typeof project.revokeDelegatedAgentGrant !== 'function') {
    return response(503, { ok: false, error: 'DELEGATED_AGENT_GRANT_STORE_UNAVAILABLE' });
  }
  try {
    if (parts.length === 4 && request.method === 'GET') {
      return response(200, { ok: true, grants: await project.listDelegatedAgentGrants({ projectId }) });
    }
    if (parts.length === 4 && request.method === 'POST') {
      const origin = request.headers.get('origin');
      if (origin && origin !== new URL(request.url).origin) return response(403, { ok: false, error: 'DELEGATED_AGENT_ORIGIN_REJECTED' });
      const body = await readJson(request, 4 * 1024);
      const minted = await project.mintDelegatedAgentGrant({
        projectId,
        scopes: body.scopes,
        budgetUsd: body.budgetUsd,
        ttlMs: body.ttlMs,
        maxDelegationDepth: body.maxDelegationDepth ?? 1
      });
      return response(200, { ok: true, grant: minted });
    }
    if (parts.length === 5 && request.method === 'DELETE') {
      const grantId = parts[4];
      const revoked = await project.revokeDelegatedAgentGrant({ projectId, grantId });
      return response(200, { ok: true, ...revoked });
    }
  } catch (error) {
    const code = String(error?.message ?? 'DELEGATED_AGENT_GRANT_FAILED');
    const status = /INVALID|EXCEEDED|LIMIT/.test(code) ? 400 : 503;
    return response(status, { ok: false, error: code.slice(0, 80) });
  }
  return response(405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
}

async function handleDelegatedMcp(request, env) {
  if (request.method !== 'POST') return response(405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return response(403, { ok: false, error: 'MCP_ORIGIN_REJECTED' });
  let body;
  try { body = await readJson(request, 32 * 1024); }
  catch (error) { return errorResponse(error); }
  const id = body?.id ?? null;
  const method = body?.method;
  const rpc = (result, error = null) => response(200, {
    jsonrpc: '2.0', id, ...(error ? { error } : { result })
  });
  if (body?.jsonrpc !== '2.0' || typeof method !== 'string') {
    return rpc(null, { code: -32600, message: 'INVALID_REQUEST' });
  }
  if (method === 'notifications/initialized' &&
      !Object.hasOwn(body, 'id')) {
    return new Response(null, { status: 202 });
  }
  if (method === 'ping') return rpc({});
  if (method === 'initialize') {
    const supported = ['2024-11-05', '2025-03-26'];
    const requested = body?.params?.protocolVersion;
    return rpc({
      protocolVersion: supported.includes(requested)
        ? requested : '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'nyaninja-delegated-intelligence', version: '1.0.0' }
    });
  }
  if (method === 'tools/list') {
    return rpc({
      tools: [
        { name: 'nyaninja.chat', description: 'Run one bounded NyaNinja Mission turn on the existing Operator runtime.', inputSchema: { type: 'object', required: ['projectId', 'missionId', 'message', 'clientMessageId'] } },
        {
          name: 'nyaninja.missions.list',
          description: 'List recent Mission IDs and states for Mirror and replay without returning prompts.',
          inputSchema: { type: 'object', required: ['projectId'], additionalProperties: false,
            properties: { projectId: { type: 'string', pattern: '^[a-f0-9]{32}$' },
              limit: { type: 'integer', minimum: 1, maximum: 30 } } }
        },
        { name: 'nyaninja.replay', description: 'Read durable Mission replay and outcome verification.', inputSchema: { type: 'object', required: ['projectId', 'missionId'] } },
        { name: 'nyaninja.credits', description: 'Read remaining delegated grant budget or owner credits.', inputSchema: { type: 'object', required: ['projectId'] } },
        {
          name: 'nyaninja.computer.observe',
          description: 'Read capacity of the running project Linux container. Does not start or restore it. Requires computer.observe permission.',
          annotations: { readOnlyHint: true },
          inputSchema: { type: 'object', required: ['projectId'], additionalProperties: false,
            properties: { projectId: { type: 'string', pattern: '^[a-f0-9]{32}$' } } }
        },
        {
          name: 'nyaninja.terminal.execute',
          description: 'Execute a command in the project persistent Linux container (terminal session, workspace, Blender available). No Grok inference. Requires explicit terminal.execute grant.',
          annotations: { readOnlyHint: false },
          inputSchema: {
            type: 'object',
            required: ['projectId', 'command'],
            additionalProperties: false,
            properties: {
              projectId: { type: 'string', pattern: '^[a-f0-9]{32}$' },
              command: { type: 'string', minLength: 1, maxLength: 8000 },
              cwd: { type: 'string', pattern: '^/workspace(/[A-Za-z0-9._-]{1,120}){0,8}$' },
              timeoutSeconds: { type: 'integer', minimum: 1, maximum: 120 }
            }
          }
        },
        { name: 'nyaninja.workspace.list', description: 'List project workspace files.', inputSchema: { type: 'object', required: ['projectId'] } },
        {
          name: 'nyaninja.workspace.read',
          description: 'Read a project workspace file without model inference. Returns content, version, SHA-256 and truncation status.',
          inputSchema: {
            type: 'object',
            properties: {
              projectId: { type: 'string', pattern: '^[a-f0-9]{32}$' },
              path: { type: 'string', minLength: 1, maxLength: 1024 },
              version: { type: 'integer', minimum: 1 }
            },
            required: ['projectId', 'path'],
            additionalProperties: false
          }
        },
        {
          name: 'nyaninja.mission.continue',
          description: 'Execute an existing owner-authorized committed Mission without chat inference. Does not create plans or grant permissions.',
          inputSchema: {
            type: 'object',
            properties: {
              projectId: { type: 'string', pattern: '^[a-f0-9]{32}$' },
              missionId: {
                type: 'string',
                pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'
              }
            },
            required: ['projectId', 'missionId'],
            additionalProperties: false
          }
        },
        { name: 'nyaninja.mirror', description: 'Read a signal-only evidence packet for a Mission. Never grants permission.', inputSchema: { type: 'object', required: ['projectId', 'missionId'] } },
        { name: 'nyaninja.friction.submit', description: 'Submit an untrusted friction observation bound to Mission journal receipts. Does not grant permission.', inputSchema: { type: 'object', required: ['projectId', 'missionId', 'kind', 'claim', 'citedReceipts'] } }
      ]
    });
  }
  if (method !== 'tools/call') return rpc(null, { code: -32601, message: 'METHOD_NOT_FOUND' });
  if (!request.headers.get('x-nyaninja-agent-grant') && !request.headers.get('x-nyaninja-project-key') && !request.headers.get('cookie')) {
    return rpc(null, { code: -32001, message: 'PROJECT_ACCESS_KEY_REQUIRED' });
  }
  const name = body?.params?.name;
  const args = body?.params?.arguments && typeof body.params.arguments === 'object' ? body.params.arguments : {};
  const headers = new Headers();
  for (const key of ['x-nyaninja-project-key', 'x-nyaninja-agent-grant', 'x-nyaninja-delegation-depth', 'cookie']) {
    const value = request.headers.get(key);
    if (value) headers.set(key, value);
  }
  headers.set('x-nyaninja-delegation-depth', headers.get('x-nyaninja-delegation-depth') || '1');
  try {
    if (name === 'nyaninja.chat') {
      headers.set('content-type', 'application/json');
      const chat = await handleXaiChat(new Request(new URL('/api/chat', request.url), {
        method: 'POST', headers, body: JSON.stringify({
          projectId: args.projectId, missionId: args.missionId, message: args.message,
          clientMessageId: args.clientMessageId, stream: true, webSearch: args.webSearch === true, delegationDepth: 1
        })
      }), env);
      const text = await chat.text();
      const done = [...text.split('\n\n')].reverse().map(block => {
        const line = block.split('\n').find(item => item.startsWith('data:'));
        if (!line) return null;
        try { return JSON.parse(line.slice(5).trim()); } catch { return null; }
      }).find(item => item && (item.status || item.answer));
      return rpc({ content: [{ type: 'text', text: JSON.stringify(done ?? { status: chat.status, body: text.slice(0, 2000) }) }] });
    }
    if (name === 'nyaninja.missions.list') {
      const { projectId, limit = 12 } = args;
      if (typeof projectId !== 'string' || !/^[a-f0-9]{32}$/.test(projectId) ||
          Object.keys(args).some(key => !['projectId', 'limit'].includes(key)) ||
          !Number.isInteger(limit) || limit < 1 || limit > 30) {
        return rpc(null, { code: -32602, message: 'MCP_INVALID_ARGUMENTS' });
      }
      const listed = await handleRepairControlRequest(new Request(
        new URL('/v1/projects/' + projectId + '/missions?limit=' + limit, request.url),
        { method: 'GET', headers }
      ), env);
      if (!listed.ok) return rpc(null, { code: -32001, message: 'MISSION_LIST_UNAVAILABLE' });
      const { missions, backfillComplete } = await listed.json();
      const rows = missions.filter(item => item.projectId === projectId).slice(0, limit)
        .map(({ missionId, state, updatedAt }) => ({ missionId, state, updatedAt }));
      return rpc({ content: [{ type: 'text', text: JSON.stringify({ projectId, missions: rows, backfillComplete }) }] });
    }
    if (name === 'nyaninja.replay') {
      const replay = await handleRepairControlRequest(new Request(
        new URL('/v1/projects/' + args.projectId + '/missions/' + args.missionId + '/replay?limit=180', request.url),
        { method: 'GET', headers }
      ), env);
      return rpc({ isError: !replay.ok, content: [{ type: 'text', text: await replay.text() }] });
    }
    if (name === 'nyaninja.credits') {
      const credits = await handleCredits(new Request(new URL('/api/credits?projectId=' + args.projectId, request.url), {
        method: 'GET', headers
      }), env);
      return rpc({ content: [{ type: 'text', text: await credits.text() }] });
    }
    if (name === 'nyaninja.computer.observe') {
      if (typeof args.projectId !== 'string' || !/^[a-f0-9]{32}$/.test(args.projectId) ||
          Object.keys(args).some(key => key !== 'projectId')) {
        return rpc(null, { code: -32602, message: 'INVALID_ARGUMENTS' });
      }
      const access = await authorizeProjectOrGrant(request, args.projectId, env, 'computer.observe');
      if (access.response) return rpc(null, { code: -32001, message: 'COMPUTER_OBSERVE_DENIED' });
      try {
        const namespace = await access.project.getProjectExecutionNamespaceId({ projectId: args.projectId });
        if (typeof namespace !== 'string' || !/^exec-[a-f0-9]{64}$/.test(namespace)) {
          return rpc(null, { code: -32002, message: 'COMPUTER_NAMESPACE_UNAVAILABLE' });
        }
        const agent = env.NYANINJA_EXECUTION.getByName(namespace);
        const observation = await agent.readRunningComputerCapacity();
        return rpc({ content: [{ type: 'text', text: JSON.stringify(observation) }] });
      } catch {
        return rpc(null, { code: -32002, message: 'COMPUTER_OBSERVATION_UNAVAILABLE' });
      }
    }
    if (name === 'nyaninja.terminal.execute') {
      if (typeof args.projectId !== 'string' || !/^[a-f0-9]{32}$/.test(args.projectId) ||
          typeof args.command !== 'string' || !args.command.trim() || args.command.length > 8000 ||
          (args.cwd !== undefined && (typeof args.cwd !== 'string' || !/^\/workspace(?:\/[A-Za-z0-9._-]{1,120}){0,8}$/.test(args.cwd) || args.cwd.split('/').some(segment => segment === '.' || segment === '..'))) ||
          (args.timeoutSeconds !== undefined && (!Number.isInteger(args.timeoutSeconds) || args.timeoutSeconds < 1 || args.timeoutSeconds > 120)) ||
          Object.keys(args).some(key => !['projectId', 'command', 'cwd', 'timeoutSeconds'].includes(key))) {
        return rpc(null, { code: -32602, message: 'INVALID_ARGUMENTS' });
      }
      const access = await authorizeProjectOrGrant(request, args.projectId, env, 'terminal.execute');
      if (access.response) return rpc(null, { code: -32001, message: 'TERMINAL_EXECUTE_DENIED' });
      try {
        const namespace = await access.project.getProjectExecutionNamespaceId({ projectId: args.projectId });
        if (typeof namespace !== 'string' || !/^exec-[a-f0-9]{64}$/.test(namespace)) {
          return rpc(null, { code: -32002, message: 'TERMINAL_NAMESPACE_UNAVAILABLE' });
        }
        const agent = env.NYANINJA_EXECUTION.getByName(namespace);
        const result = await agent.executeDelegatedTerminal({
          command: args.command,
          cwd: args.cwd || '/workspace',
          timeoutSeconds: args.timeoutSeconds || 60,
          session: true
        });
        return rpc({ content: [{ type: 'text', text: JSON.stringify(result) }] });
      } catch (error) {
        return rpc(null, { code: -32002, message: String(error?.message ?? 'TERMINAL_EXECUTE_FAILED').slice(0, 80) });
      }
    }
    if (name === 'nyaninja.workspace.list') {
      const listed = await handleRepairControlRequest(new Request(
        new URL('/v1/projects/' + args.projectId + '/workspace', request.url),
        { method: 'GET', headers }
      ), env);
      return rpc({ isError: !listed.ok, content: [{ type: 'text', text: await listed.text() }] });
    }
    if (name === 'nyaninja.workspace.read') {
      if (!/^[a-f0-9]{32}$/.test(args.projectId ?? '') ||
          typeof args.path !== 'string' ||
          !args.path.length || args.path.length > 1024 ||
          (args.version !== undefined &&
            (!Number.isSafeInteger(args.version) || args.version < 1))) {
        return rpc(null, { code: -32602, message: 'INVALID_ARGUMENTS' });
      }
      const target = new URL(
        '/v1/projects/' + args.projectId + '/workspace/file',
        request.url
      );
      target.searchParams.set('path', args.path);
      if (args.version !== undefined) {
        target.searchParams.set('version', String(args.version));
      }
      const read = await handleRepairControlRequest(
        new Request(target, { method: 'GET', headers }), env
      );
      return rpc({
        isError: !read.ok,
        content: [{ type: 'text', text: await read.text() }]
      });
    }
    if (name === 'nyaninja.mission.continue') {
      if (!/^[a-f0-9]{32}$/.test(args.projectId ?? '') ||
          typeof args.missionId !== 'string' ||
          !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(args.missionId) ||
          Object.keys(args).some(key =>
            !['projectId', 'missionId'].includes(key))) {
        return rpc(null, {
          code: -32602, message: 'INVALID_ARGUMENTS'
        });
      }
      if (request.headers.has('x-nyaninja-agent-grant')) {
        return rpc(null, {
          code: -32001, message: 'MISSION_CONTINUATION_OWNER_REQUIRED'
        });
      }
      const target = new URL(
        '/v1/projects/' + args.projectId +
        '/missions/' + encodeURIComponent(args.missionId) +
        '/continuation/run',
        request.url
      );
      const continued = await handleRepairControlRequest(
        new Request(target, { method: 'POST', headers }), env
      );
      const result = await continued.json();
      return rpc({
        isError: !continued.ok || result.status !== 'completed',
        content: [{ type: 'text', text: JSON.stringify(result) }]
      });
    }
    if (name === 'nyaninja.mirror') {
      const mirrored = await handleRepairControlRequest(new Request(
        new URL('/v1/projects/' + args.projectId + '/missions/' + args.missionId + '/mirror', request.url),
        { method: 'GET', headers }
      ), env);
      return rpc({ isError: !mirrored.ok, content: [{ type: 'text', text: await mirrored.text() }] });
    }
    if (name === 'nyaninja.friction.submit') {
      headers.set('content-type', 'application/json');
      const submitted = await handleRepairControlRequest(new Request(
        new URL('/v1/projects/' + args.projectId + '/missions/' + args.missionId + '/friction', request.url),
        {
          method: 'POST', headers, body: JSON.stringify({
            schema: FRICTION_OBSERVATION_SCHEMA,
            kind: args.kind, claim: args.claim, citedReceipts: args.citedReceipts,
            observedCostUsd: args.observedCostUsd, observedLatencyMs: args.observedLatencyMs
          })
        }
      ), env);
      return rpc({ content: [{ type: 'text', text: await submitted.text() }] });
    }
    return rpc(null, { code: -32602, message: 'UNKNOWN_TOOL' });
  } catch (error) {
    return rpc(null, { code: -32000, message: String(error?.message ?? 'MCP_TOOL_FAILED').slice(0, 120) });
  }
}

function githubRedirect(origin, projectId, status, reason = null) {
  const target = new URL('/connections.html', origin);
  target.searchParams.set('github', status);
  if (projectId) target.searchParams.set('projectId', projectId);
  if (reason) target.searchParams.set('reason', reason);
  return new Response(null, { status: 302, headers: {
    location: target.toString(), 'cache-control': 'no-store', 'referrer-policy': 'no-referrer'
  }});
}
function decodeGitHubOAuthState(value) {
  if (typeof value !== 'string' || value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!/^[a-f0-9]{32}$/.test(parsed?.projectId ?? '') ||
        !/^[A-Za-z0-9_-]{43}$/.test(parsed?.nonce ?? '')) return null;
    return parsed;
  } catch { return null; }
}
async function handleGitHubOAuthCallback(request, env) {
  const url = new URL(request.url);
  const state = decodeGitHubOAuthState(url.searchParams.get('state'));
  if (!state) return response(400, { ok: false, error: 'GITHUB_OAUTH_STATE_INVALID' });
  let consumed;
  try {
    consumed = await coordinator(env, state.projectId).consumeGitHubOAuthState({
      projectId: state.projectId, nonce: state.nonce
    });
  } catch { return githubRedirect(url.origin, state.projectId, 'error', 'GITHUB_OAUTH_STATE_STORE_UNAVAILABLE'); }
  if (!consumed?.valid) return githubRedirect(url.origin, state.projectId, 'error', 'GITHUB_OAUTH_STATE_EXPIRED_OR_UNKNOWN');
  if (url.searchParams.has('error') || !url.searchParams.get('code')) {
    return githubRedirect(url.origin, state.projectId, 'error', 'GITHUB_OAUTH_DENIED');
  }
  try {
    const redirectUri = new URL('/api/connections/github/callback', url.origin).toString();
    const token = await exchangeGitHubUserCode({
      code: url.searchParams.get('code'),
      clientId: env.GITHUB_APP_CLIENT_ID,
      clientSecret: env.GITHUB_APP_CLIENT_SECRET,
      redirectUri
    });
    const profileResponse = await fetch('https://api.github.com/user', {
      headers: { authorization: 'Bearer ' + token.accessToken,
        accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28',
        'user-agent': GITHUB_API_USER_AGENT }
    });
    if (profileResponse.status === 401) throw new Error('GITHUB_TOKEN_REAUTH_REQUIRED');
    if (!profileResponse.ok) throw new Error('GITHUB_PROFILE_LOOKUP_FAILED');
    const profile = await profileResponse.json();
    if (!Number.isSafeInteger(profile?.id) || profile.id < 1 ||
        typeof profile.login !== 'string' || !/^[A-Za-z0-9-]{1,39}$/.test(profile.login)) {
      throw new Error('GITHUB_PROFILE_RESPONSE_INVALID');
    }
    const project = coordinator(env, state.projectId);
    const credentialRecord = {
      projectId: state.projectId, provider: 'github', accountId: String(profile.id),
      credentials: {
        accessToken: token.accessToken,
        ...(token.refreshToken ? { refreshToken: token.refreshToken } : {}),
        tokenType: token.tokenType,
        ...(token.expiresAt !== undefined ? { expiresAt: token.expiresAt } : {})
      },
      scopes: token.scopes, subject: profile.login
    };
    await project.putProjectConnectionCredential(credentialRecord);
    try {
      await persistOwnerGitHubConnection(env, credentialRecord);
    } catch {
      // Project connection remains authoritative even if owner-level persistence is unavailable.
    }
    return githubRedirect(url.origin, state.projectId, 'connected');
  } catch (error) {
    const reason = String(error?.message ?? '').startsWith('GITHUB_')
      ? String(error.message) : 'GITHUB_OAUTH_CALLBACK_FAILED';
    return githubRedirect(url.origin, state.projectId, 'error', reason);
  }
}
export async function handleRepairControlRequest(request, env) {
  try {
    if (rejectNonCanonicalArtifactRequest(request)) return response(404, { ok: false, error: 'NOT_FOUND' });
    const url = new URL(request.url);
    const foreignHost = nonCanonicalWorkerHostResponse(request);
    if (foreignHost) return foreignHost;
    const hostRole = artifactHostRole(request, env);
    if (hostRole === 'unconfigured' && /\/(?:artifacts|preview-file|preview-launch|artifact-launch)(?:\/|$)/.test(url.pathname)) {
      return response(503, { ok: false, error: 'ARTIFACT_ORIGIN_REQUIRED' });
    }
    if (hostRole === 'artifact') {
      if (nonCanonicalArtifactPath(url.pathname)) return response(404, { ok: false, error: 'NOT_FOUND' });
      const artifactParts = url.pathname.split('/').filter(Boolean);
      let projectId = null;
      try {
        if (artifactParts[0] === 'v1' && artifactParts[1] === 'projects' && artifactParts[2]) {
          projectId = projectFromPath(artifactParts[2]);
        }
      } catch { projectId = null; }
      if (!projectId) return response(404, { ok: false, error: 'NOT_FOUND' });
      if (artifactParts[3] === 'artifact-launch' && request.method === 'POST') {
        return await consumeRuntimeLaunchRequest(projectId, request, env, 'artifact');
      }
      if (artifactParts[3] === 'preview-launch' && request.method === 'POST') {
        return await consumeRuntimeLaunchRequest(projectId, request, env, 'preview');
      }
      if (artifactParts[3] === 'artifact-launch' || artifactParts[3] === 'preview-launch') {
        return response(405, { ok: false, error: 'RUNTIME_LAUNCH_POST_REQUIRED' });
      }
      if (artifactParts[3] === 'artifacts' && request.method === 'GET' && artifactParts.length >= 6) {
        if (isArtifactCapabilityToken(artifactParts[5])) return response(404, { ok: false, error: 'NOT_FOUND' });
        let artifactPath;
        try { artifactPath = artifactParts.slice(5).map(part => decodeURIComponent(part)).join('/'); }
        catch { return response(404, { ok: false, error: 'BUILD_ARTIFACT_NOT_FOUND' }); }
        return await serveBuildArtifact(projectId, artifactParts[4], artifactPath, env, request);
      }
      if (artifactParts[3] === 'preview-file' && ['GET', 'OPTIONS'].includes(request.method) && artifactParts.length >= 5) {
        if (/^[A-Za-z0-9_-]{43}$/.test(artifactParts[4] ?? '')) return response(404, { ok: false, error: 'NOT_FOUND' });
        return await serveProjectPreviewFile(projectId, artifactParts.slice(4).join('/'), request, env);
      }
      return response(404, { ok: false, error: 'NOT_FOUND' });
    }
    if (url.pathname === '/api/connections/github/callback' && request.method === 'GET') {
      return await handleGitHubOAuthCallback(request, env);
    }
    if (url.pathname === '/api/github/webhook') {
      return await handleGitHubWebhookRequest(request, env);
    }
    if (url.pathname === '/api/chat') return await routeChat(request, env);
    if (url.pathname === '/api/credits' && request.method === 'GET') return await handleCredits(request, env);
    if (url.pathname === '/mcp') return await handleDelegatedMcp(request, env);
    if (url.pathname === '/health' && request.method === 'GET') {
      const version = env.CF_VERSION_METADATA;
      return response(200, {
        ok: true,
        service: 'nyaninja-repair-control',
        version: version && typeof version.id === 'string'
          ? { id: version.id, tag: version.tag ?? '', timestamp: version.timestamp ?? '' }
          : null
      });
    }
    const workspaceResponse = await handleOwnerWorkspaceRequest(request, env);
    if (workspaceResponse) return workspaceResponse;
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[0] !== 'v1' || parts[1] !== 'projects' || !parts[2]) {
      return response(404, { ok: false, error: 'NOT_FOUND' });
    }
    if ((parts[3] === 'artifacts' || parts[3] === 'preview' || parts[3] === 'preview-file' ||
        parts[3] === 'artifact-launch' || parts[3] === 'preview-launch') &&
        nonCanonicalArtifactPath(url.pathname)) {
      return response(404, { ok: false, error: 'NOT_FOUND' });
    }
    const projectId = projectFromPath(parts[2]);
    if (parts[3] === 'agent-grants') {
      return await handleDelegatedAgentGrantRoutes(request, env, parts, projectId);
    }
    if (parts[3] === 'finance' && parts.length >= 4 && parts.length <= 5) {
      return await handleProjectFinanceRoutes(request, env, url, parts, projectId);
    }
    if (parts[3] === 'bots' && (parts.length === 4 || parts.length === 5)) {
      return await handleProjectBotRoutes(request, env, url, parts, projectId);
    }
    if (parts[3] === 'connections' && parts[4] === 'github') {
      return await handleGitHubProjectRoutes(request, env, url, parts, projectId, { authorizeProjectPreview, response, readJson });
    }
    if (parts[3] === 'repository-observations' && parts.length === 4 && request.method === 'GET') {
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      const project = access.project;
      if (typeof project.listGitHubEventAdmissions !== 'function') {
        return response(503, { ok: false, error: 'GITHUB_EVENT_ADMISSION_UNAVAILABLE' });
      }
      const events = await project.listGitHubEventAdmissions({ projectId, limit: 50 });
      const projection = await project.getGitHubRepositoryProjection({ projectId });
      const metrics = await project.getGitHubStewardshipMetrics({ projectId });
      return response(200, {
        ok: true,
        stage: 'observation',
        events: events.map(record => ({
          deliveryId: record.deliveryId,
          observationId: record.observation?.observationId ?? null,
          event: record.observation?.event ?? null,
          repository: record.observation?.repository ?? null,
          afterSha: record.observation?.afterSha ?? null,
          selfGenerated: record.observation?.selfGenerated === true,
          acceptedAt: record.acceptedAt
        })),
        projection,
        metrics
      });
    }
    if (parts[3] === 'access-policy' && parts.length === 4 && ['GET', 'PUT'].includes(request.method)) {
      if (request.headers.get('x-nyaninja-agent-grant')) {
        return response(403, { ok: false, error: 'DELEGATED_AGENT_GRANT_ACCESS_POLICY_FORBIDDEN' });
      }
      const origin = request.headers.get('origin');
      if (request.method === 'PUT' && origin && origin !== url.origin) {
        return response(403, { ok: false, error: 'PROJECT_ACCESS_POLICY_ORIGIN_REJECTED' });
      }
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      const project = access.project;
      if (typeof project.getProjectAccessPolicy !== 'function' || typeof project.putProjectAccessPolicy !== 'function') {
        return response(503, { ok: false, error: 'PROJECT_ACCESS_POLICY_UNAVAILABLE' });
      }
      if (request.method === 'GET') {
        const policy = await readProjectAccessPolicy(project, projectId);
        return response(200, { ok: true, policy });
      }
      let body;
      try { body = await readJson(request); }
      catch (error) { return response(400, { ok: false, error: error.message || 'INVALID_JSON' }); }
      if (!body || typeof body !== 'object' || Array.isArray(body) ||
          Object.keys(body).some(key => !['github', 'cloudflare'].includes(key)) ||
          (body.github !== undefined && typeof body.github !== 'boolean') ||
          (body.cloudflare !== undefined && typeof body.cloudflare !== 'boolean')) {
        return response(400, { ok: false, error: 'PROJECT_ACCESS_POLICY_INVALID' });
      }
      const current = await readProjectAccessPolicy(project, projectId);
      const policy = await project.putProjectAccessPolicy({
        projectId,
        github: body.github ?? current.github,
        cloudflare: body.cloudflare ?? current.cloudflare
      });
      return response(200, { ok: true, policy });
    }
    if (parts[3] === 'secrets') {
      if (request.headers.get('x-nyaninja-agent-grant')) {
        return response(403, { ok: false, error: 'DELEGATED_AGENT_GRANT_SECRETS_FORBIDDEN' });
      }
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      const project = access.project;
      if (!(await project.projectSecretVaultAvailable?.())) {
        return response(503, { ok: false, error: 'PROJECT_SECRET_VAULT_KEY_UNAVAILABLE' });
      }
      if (parts.length === 4 && request.method === 'GET') {
        const secrets = await project.listProjectSecrets({ projectId });
        return response(200, { ok: true, count: secrets.length, secrets });
      }
      if (parts.length === 5 && parts[4] === 'rotate' && request.method === 'POST') {
        if (typeof project.rotateProjectSecrets !== 'function') {
          return response(503, { ok: false, error: 'PROJECT_SECRET_ROTATION_UNAVAILABLE' });
        }
        try {
          const rotated = await project.rotateProjectSecrets({ projectId });
          return response(200, rotated);
        } catch (error) {
          const code = String(error?.message ?? 'PROJECT_SECRET_ROTATION_FAILED');
          return response(statusFor(code), { ok: false, error: code });
        }
      }
      if (parts.length === 5 && request.method === 'PUT') {
        const name = decodeURIComponent(parts[4] ?? '');
        let body;
        try { body = await readJson(request); } catch (error) {
          return response(400, { ok: false, error: error.message || 'INVALID_JSON' });
        }
        try {
          const stored = await project.putProjectSecret({
            projectId,
            name,
            value: body?.value,
            description: body?.description ?? null,
            source: 'owner',
            expiresAt: body?.expiresAt ?? null,
            allowTerminalExec: body?.allowTerminalExec === true,
            allowedHosts: Array.isArray(body?.allowedHosts) ? body.allowedHosts : []
          });
          return response(200, { ok: true, secret: stored });
        } catch (error) {
          const code = String(error?.message ?? 'PROJECT_SECRET_WRITE_FAILED');
          return response(statusFor(code), { ok: false, error: code });
        }
      }
      if (parts.length === 5 && request.method === 'DELETE') {
        const name = decodeURIComponent(parts[4] ?? '');
        try {
          const deleted = await project.deleteProjectSecret({ projectId, name });
          return response(200, { ok: true, ...deleted });
        } catch (error) {
          const code = String(error?.message ?? 'PROJECT_SECRET_DELETE_FAILED');
          return response(statusFor(code), { ok: false, error: code });
        }
      }
      return response(404, { ok: false, error: 'PROJECT_SECRET_ROUTE_NOT_FOUND' });
    }
    if (parts[3] === 'workspace' && request.method === 'GET') {
      return await handleProjectWorkspaceReadRoutes(request, env, url, parts, projectId);
    }
    if (parts.length === 5 && parts[3] === 'assets' && request.method === 'DELETE') {
      const origin = request.headers.get('origin');
      if (origin && origin !== url.origin) return response(403, { ok: false, error: 'PROJECT_ASSET_ORIGIN_REJECTED' });
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      const assetId = parts[4];
      try {
        const body = await readJson(request, 1024);
        if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(assetId) ||
            !/^[a-f0-9]{64}$/.test(body?.expectedSha256 ?? '')) {
          return response(400, { ok: false, error: 'PROJECT_ASSET_DELETE_IDENTITY_INVALID' });
        }
        const tool = createProjectAssetDeleteTool({ coordinator: access.project, projectId });
        const result = await tool.execute({ assetId, expectedSha256: body.expectedSha256 });
        if (result.status === 'not_found') return response(404, { ok: false, error: result.reason });
        if (result.status === 'blocked') return response(409, { ok: false, error: result.reason });
        if (result.status !== 'deleted' || result.deleted !== true) return response(503, { ok: false, error: 'PROJECT_ASSET_DELETE_UNCONFIRMED' });
        return response(200, { ok: true, asset: result });
      } catch (error) {
        if (['PROJECT_ASSET_CONCURRENT_MODIFICATION', 'PROJECT_ASSET_WORKSPACE_CHANGED'].includes(error?.message)) {
          return response(409, { ok: false, error: error.message });
        }
        return errorResponse(error);
      }
    }
    if (parts.length === 4 && parts[3] === 'assets' && request.method === 'GET') {
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      try {
        const listed = await access.project.listProjectAssets({ projectId });
        const imageAssets = (Array.isArray(listed) ? listed : []).filter(asset =>
          typeof asset?.contentType === 'string' && asset.contentType.startsWith('image/')
        );
        let previewCapability = null;
        if (imageAssets.length) {
          previewCapability = await access.project.issueProjectPreviewCapability({
            projectId, projectKey: access.projectKey
          });
          if (!previewCapability || !/^[A-Za-z0-9_-]{43}$/.test(previewCapability.token ?? '') ||
              !Number.isSafeInteger(previewCapability.expiresAt) || previewCapability.expiresAt <= Date.now()) {
            throw new Error('PROJECT_PREVIEW_CAPABILITY_UNAVAILABLE');
          }
        }
        const previewBase = previewCapability
          ? '/v1/projects/' + encodeURIComponent(projectId) + '/preview-file/'
          : null;
        const assets = (Array.isArray(listed) ? listed : []).map(asset => {
          const image = typeof asset?.contentType === 'string' && asset.contentType.startsWith('image/');
          return {
            assetId: asset.assetId, scope: asset.scope ?? 'game', kind: asset.kind,
            role: asset.role, path: asset.path, contentType: asset.contentType,
            sha256: asset.sha256, size: asset.size, version: asset.version,
            binding: asset.binding ?? null,
            ...(image && previewBase ? {
              previewUrl: previewBase + encodeURIComponent(asset.path),
              previewExpiresAt: previewCapability.expiresAt
            } : {})
          };
        });
        let budget = null;
        if (typeof access.project.getGameAssetBudget === 'function') {
          const value = await access.project.getGameAssetBudget();
          budget = {
            budgetUsd: value.budgetUsd ?? null, spentUsd: value.spentUsd ?? null,
            reservedUsd: value.reservedUsd ?? null, remainingUsd: value.remainingUsd ?? null
          };
        }
        return response(200, { ok: true, projectId, assets, budget });
      } catch {
        return response(503, { ok: false, error: 'PROJECT_ASSET_INVENTORY_UNAVAILABLE' });
      }
    }
    const creativeStudioCompositionRoute = parts.length === 5 &&
      parts[3] === 'creative-studio' && parts[4] === 'composition';
    if (creativeStudioCompositionRoute && ['GET', 'PUT'].includes(request.method)) {
      if (request.method === 'PUT') {
        const origin = request.headers.get('origin');
        if (origin && origin !== url.origin) return response(403, { ok: false, error: 'CREATIVE_STUDIO_ORIGIN_REJECTED' });
      }
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      const path = 'data/creative-studio/composition.json';
      if (request.method === 'GET') {
        try {
          const saved = await access.project.readWorkspaceFile({ path, offset: 0, maxChars: 48 * 1024 });
          if (!saved) return response(200, { ok: true, composition: null, sha256: null, version: null });
          if (saved.nextOffset !== null) return response(503, { ok: false, error: 'CREATIVE_STUDIO_DOCUMENT_TOO_LARGE' });
          const composition = JSON.parse(saved.content);
          const normalized = normalizeCreativeStudioComposition(composition, projectId);
          if (normalized.content !== saved.content) return response(503, { ok: false, error: 'CREATIVE_STUDIO_DOCUMENT_CORRUPT' });
          return response(200, { ok: true, composition: normalized.document, sha256: saved.sha256, version: saved.version });
        } catch { return response(503, { ok: false, error: 'CREATIVE_STUDIO_READ_FAILED' }); }
      }
      let body;
      try { body = await readJson(request, 56 * 1024); }
      catch (error) { return errorResponse(error); }
      if (body.expectedSha256 !== null &&
          (typeof body.expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(body.expectedSha256))) {
        return response(400, { ok: false, error: 'CREATIVE_STUDIO_EXPECTED_HASH_INVALID' });
      }
      let normalized;
      try { normalized = normalizeCreativeStudioComposition(body.composition, projectId); }
      catch (error) { return errorResponse(error); }
      try {
        const saved = await access.project.writeWorkspaceFile({
          path, content: normalized.content,
          mode: body.expectedSha256 === null ? 'create' : 'replace',
          expectedSha256: body.expectedSha256
        });
        return response(200, { ok: true, sha256: saved.sha256, version: saved.version, revision: saved.revision });
      } catch (error) {
        if (error?.message === 'PROJECT_WORKSPACE_CONCURRENT_MODIFICATION' ||
            error?.message === 'PROJECT_WORKSPACE_FILE_ALREADY_EXISTS' ||
            error?.message === 'PROJECT_WORKSPACE_FILE_NOT_FOUND') {
          return response(409, { ok: false, error: 'CREATIVE_STUDIO_VERSION_CONFLICT' });
        }
        return errorResponse(error);
      }
    }
    // The room state lives in the same project Durable Object as the owner, workspace and mission journal.
    // Joining is invite-capability based; gameplay actions require the per-player bearer token.
    if (parts.length === 5 && parts[3] === 'world' && parts[4] === 'rooms' && request.method === 'POST') {
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      let input;
      try { input = await readJson(request, 8 * 1024); }
      catch (error) { return errorResponse(error); }
      try {
        const created = await access.project.createWorldSession({ displayName: input.displayName });
        return response(201, { ok: true, ...created });
      } catch { return response(503, { ok: false, error: 'WORLD_SESSION_CREATE_FAILED' }); }
    }
    if (parts.length === 7 && parts[3] === 'world' && parts[4] === 'rooms' && parts[6] === 'join' && request.method === 'POST') {
      let input;
      try { input = await readJson(request, 8 * 1024); }
      catch (error) { return errorResponse(error); }
      try {
        const joined = await coordinator(env, projectId).joinWorldSession({
          roomId: parts[5], inviteCode: input.inviteCode, displayName: input.displayName
        });
        return response(joined.ok ? 200 : 403, joined);
      } catch { return response(503, { ok: false, error: 'WORLD_SESSION_JOIN_FAILED' }); }
    }
    if (parts.length === 7 && parts[3] === 'world' && parts[4] === 'rooms' && parts[6] === 'state' && request.method === 'GET') {
      const playerToken = request.headers.get('x-nyaninja-world-player');
      try {
        const result = await coordinator(env, projectId).getWorldSessionState({ roomId: parts[5], playerToken });
        return response(result.ok ? 200 : 403, result);
      } catch { return response(503, { ok: false, error: 'WORLD_SESSION_READ_FAILED' }); }
    }
    if (parts.length === 7 && parts[3] === 'world' && parts[4] === 'rooms' && parts[6] === 'actions' && request.method === 'POST') {
      const playerToken = request.headers.get('x-nyaninja-world-player');
      let input;
      try { input = await readJson(request, 8 * 1024); }
      catch (error) { return errorResponse(error); }
      try {
        const result = await coordinator(env, projectId).actInWorldSession({
          roomId: parts[5], playerToken, clientSeq: input.clientSeq, action: input.action
        });
        return response(result.ok ? 200 : 403, result);
      } catch { return response(503, { ok: false, error: 'WORLD_ACTION_FAILED' }); }
    }
    if (parts.length === 7 && parts[3] === 'world' && parts[4] === 'rooms' && parts[6] === 'close' && request.method === 'POST') {
      const playerToken = request.headers.get('x-nyaninja-world-player');
      try {
        const result = await coordinator(env, projectId).closeWorldSession({ roomId: parts[5], playerToken });
        return response(result.ok ? 200 : 403, result);
      } catch { return response(503, { ok: false, error: 'WORLD_SESSION_CLOSE_FAILED' }); }
    }
    if (parts.length === 5 && parts[3] === 'repair-sandbox' && parts[4] === 'probe' && request.method === 'POST') {
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      if (typeof env.NYANINJA_REPAIR_SANDBOX?.getByName !== 'function') {
        return response(503, { ok: false, error: 'REPAIR_SANDBOX_NOT_CONFIGURED' });
      }
      const sandbox = env.NYANINJA_REPAIR_SANDBOX.getByName(projectId);
      const result = await sandbox.probeIsolation();
      return response(result?.status === 'verified' ? 200 : 503, {
        ok: result?.status === 'verified',
        sandbox: result
      });
    }
    if (parts.length === 5 && parts[3] === 'repair-sandbox' && parts[4] === 'python-probe' && request.method === 'POST') {
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      if (typeof env.NYANINJA_REPAIR_SANDBOX?.getByName !== 'function') {
        return response(503, { ok: false, error: 'REPAIR_SANDBOX_NOT_CONFIGURED' });
      }
      const sandbox = env.NYANINJA_REPAIR_SANDBOX.getByName(projectId);
      if (typeof sandbox.probePythonEvaluation !== 'function') {
        return response(503, { ok: false, error: 'REPAIR_SANDBOX_PYTHON_PROBE_UNAVAILABLE' });
      }
      const result = await sandbox.probePythonEvaluation();
      return response(result?.status === 'verified' ? 200 : 503, {
        ok: result?.status === 'verified',
        sandbox: result
      });
    }
    if (parts.length === 5 && parts[3] === 'repair-sandbox' && parts[4] === 'candidate-probe' && request.method === 'POST') {
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      if (typeof env.NYANINJA_REPAIR_SANDBOX?.getByName !== 'function') {
        return response(503, { ok: false, error: 'REPAIR_SANDBOX_NOT_CONFIGURED' });
      }
      const sandbox = env.NYANINJA_REPAIR_SANDBOX.getByName(projectId);
      const result = await sandbox.probeCandidateExecution();
      return response(result?.status === 'verified' ? 200 : 503, {
        ok: result?.status === 'verified',
        sandbox: result
      });
    }
    if (parts[3] === 'artifacts' && parts[5] === 'launch' && request.method === 'POST' && parts.length === 6) {
      return await issueArtifactLaunch(projectId, parts[4], request, env);
    }
    if (parts[3] === 'artifacts' && request.method === 'GET') {
      return response(404, { ok: false, error: 'NOT_FOUND' });
    }
    if (parts[3] === 'preview-launch' && request.method === 'POST') return await issuePreviewLaunch(projectId, request, env);
    if (parts.length === 4 && parts[3] === 'preview' && request.method === 'GET') return await issuePreviewLaunch(projectId, request, env);
    if (parts[3] === 'preview-file' && ['GET', 'OPTIONS'].includes(request.method) && parts.length >= 5) {
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      const filePath = parts.slice(4).map(part => decodeURIComponent(part)).join('/');
      if (!filePath.startsWith('public/assets/') && !filePath.startsWith('assets/')) {
        return response(404, { ok: false, error: 'NOT_FOUND' });
      }
      return await serveOwnerPreviewAsset(projectId, filePath, request, env, access.project);
    }

    if (parts.length >= 6 && parts.length <= 7 && parts[3] === 'asset-packs' && request.method === 'GET') {
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      try { return await serveAssetPackFile(env, projectId, parts[4], parts.slice(5).map(part => decodeURIComponent(part)).join('/')); }
      catch { return response(503, { ok: false, error: 'ASSET_PACK_READ_FAILED' }); }
    }
    if (parts.length === 6 && parts[3] === 'games' && parts[5] === 'thumbnail' && request.method === 'GET') {
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      const agent = executionAgentForProject(env, projectId, access.projectKey);
      if (!agent || !/^[a-f0-9]{64}$/.test(parts[4])) return response(404, { ok: false, error: 'GAME_THUMBNAIL_NOT_FOUND' });
      try {
        const bytes = await agent.getSavedGameThumbnail({ artifactDigest: parts[4] });
        if (!bytes) return response(404, { ok: false, error: 'GAME_THUMBNAIL_NOT_FOUND' });
        return new Response(bytes, { status: 200, headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400, immutable', 'x-content-type-options': 'nosniff' } });
      } catch { return response(503, { ok: false, error: 'GAME_THUMBNAIL_UNAVAILABLE' }); }
    }
    if (parts.length === 4 && parts[3] === 'assets' && request.method === 'POST') {
      const origin = request.headers.get('origin');
      if (origin && origin !== url.origin) return response(403, { ok: false, error: 'PROJECT_ASSET_ORIGIN_REJECTED' });
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      let body;
      try { body = await readJson(request, 11_300_000); }
      catch (error) { return errorResponse(error); }
      const allowed = ['assetId','kind','role','binding','path','contentType','contentBase64','expectedSha256'];
      if (Object.keys(body).some(key => !allowed.includes(key)) || allowed.some(key => !Object.hasOwn(body, key)) ||
          typeof body.expectedSha256 !== 'string' && body.expectedSha256 !== null ||
          typeof body.expectedSha256 === 'string' && !/^[a-f0-9]{64}$/.test(body.expectedSha256) ||
          !body.binding || typeof body.binding !== 'object' || Array.isArray(body.binding) ||
          typeof body.binding.gameObjectId !== 'string') {
        return response(400, { ok: false, error: 'PROJECT_ASSET_UPLOAD_INPUT_INVALID' });
      }
      const decoded = decodeCanonicalBase64(body.contentBase64, 8 * 1024 * 1024);
      if (!decoded.ok) return response(400, { ok: false, error: decoded.reason === 'too_large' ? 'PROJECT_ASSET_SIZE_OR_ENCODING_INVALID' : 'PROJECT_ASSET_BASE64_INVALID' });
      try {
        const textFiles = await access.project.listWorkspaceFiles();
        if (Array.isArray(textFiles) && textFiles.some(file => file?.path === body.path)) {
          return response(409, { ok: false, error: 'PROJECT_ASSET_PATH_CONFLICT_WITH_TEXT_WORKSPACE' });
        }
        const saved = await access.project.putProjectAsset({
          projectId, scope: 'game', assetId: body.assetId, kind: body.kind, role: body.role,
          binding: body.binding, path: body.path, contentType: body.contentType,
          bytes: new Uint8Array(decoded.bytes), expectedSha256: body.expectedSha256
        });
        return response(201, { ok: true, asset: {
          assetId: saved.assetId, path: saved.path, contentType: saved.contentType,
          sha256: saved.sha256, size: saved.size, version: saved.version, binding: saved.binding
        } });
      } catch (error) { return errorResponse(error); }
    }
    // Private project asset bytes: exact R2 object integrity is checked before any browser preview/download.
    if (parts.length === 4 && parts[3] === 'asset' && request.method === 'GET') {
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      const raw = url.searchParams.get('path') ?? '';
      const assetPath = raw.startsWith('assets/') ? 'public/' + raw : raw;
      if (!/^public\/assets\/[A-Za-z0-9_./-]{1,200}\.(?:png|webp|jpe?g|avif|glb|mp3|ogg|wav|mp4|woff2)$/i.test(assetPath) || assetPath.includes('..')) return response(400, { ok: false, error: 'PROJECT_ASSET_PATH_INVALID' });
      if (typeof env.GAME_ASSETS?.get !== 'function') return response(503, { ok: false, error: 'PROJECT_ASSET_BUCKET_NOT_CONFIGURED' });
      try {
        const asset = await access.project.getProjectAssetByPath({ projectId, path: assetPath });
        if (!asset) return response(404, { ok: false, error: 'PROJECT_ASSET_NOT_FOUND' });
        const object = await env.GAME_ASSETS.get(asset.objectKey);
        if (!object || object.size !== asset.size || object.customMetadata?.sha256 !== asset.sha256 || object.customMetadata?.projectId !== projectId) return response(503, { ok: false, error: 'PROJECT_ASSET_OBJECT_INTEGRITY_FAILED' });
        return new Response(object.body, { status: 200, headers: {
          'content-type': asset.contentType, 'content-length': String(asset.size),
          'cache-control': 'private, max-age=300', etag: '"' + asset.sha256 + '"',
          'x-content-type-options': 'nosniff', 'content-disposition': 'inline'
        } });
      } catch { return response(503, { ok: false, error: 'PROJECT_ASSET_READ_FAILED' }); }
    }
    if (parts.length === 5 && parts[3] === 'games' && request.method === 'DELETE') {
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      const artifactDigest = parts[4];
      if (!/^[a-f0-9]{64}$/.test(artifactDigest)) {
        return response(400, { ok: false, error: 'SAVED_GAME_ARTIFACT_DIGEST_INVALID' });
      }
      const agent = executionAgentForProject(env, projectId, access.projectKey);
      if (!agent || typeof agent.deleteSavedGame !== 'function') {
        return response(503, { ok: false, error: 'SAVED_GAME_DELETE_UNAVAILABLE' });
      }
      try {
        const result = await agent.deleteSavedGame({ artifactDigest });
        if (!result?.deleted) return response(404, { ok: false, error: 'SAVED_GAME_NOT_FOUND' });
        return response(200, { ok: true, deleted: true, artifactRetained: result.artifactRetained === true });
      } catch {
        return response(503, { ok: false, error: 'SAVED_GAME_DELETE_FAILED' });
      }
    }

    if (parts.length === 4 && parts[3] === 'games' && request.method === 'GET') {
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      // Saved games (pinned build artifacts) with fresh, short-lived launch links and thumbnails.
      let saved = [], savedInventoryComplete = false;
      const agent = executionAgentForProject(env, projectId, access.projectKey);
      if (agent && typeof agent.listSavedGames === 'function') {
        try {
          const executionNamespaceId = executionNamespaceFor(projectId, access.projectKey);
          const list = await agent.listSavedGames();
          if (!Array.isArray(list)) throw new Error('SAVED_GAME_INVENTORY_INVALID');
          const artifactOrigin = artifactPublicOrigin(env);
          saved = await Promise.all(list.slice(0, 60).map(async game => {
            const capability = game.entrypoint
              ? await agent.createBuildArtifactPreviewCapability({ projectId, executionNamespaceId, artifactDigest: game.artifactDigest }).catch(() => null)
              : null;
            const launchable = Boolean(capability?.token && artifactOrigin && game.entrypoint);
            const base = '/v1/projects/' + encodeURIComponent(projectId);
            return {
              gameId: game.artifactDigest, title: game.title, kind: game.kind, verdict: game.verdict, proven: game.proven, total: game.total, rtp: game.rtp,
              revision: game.workspaceRevision, savedAt: game.savedAt, fileCount: game.fileCount, launchable, saved: true,
              artifactUrl: launchable ? artifactOrigin + base + '/artifacts/' + game.artifactDigest + '/' + game.entrypoint : null,
              thumbnailUrl: game.thumbnail ? base + '/games/' + game.artifactDigest + '/thumbnail' : null
            };
          }));
          savedInventoryComplete = list.length <= 60;
        } catch { savedInventoryComplete = false; }
      }
      try {
        const snapshot = await access.project.getWorkspaceSnapshot();
        const entry = Array.isArray(snapshot?.files)
          ? snapshot.files.find(file => file?.path === 'index.html' && file.deleted !== true)
          : null;
        if (!entry) return response(200, {
          ok: true, savedInventoryComplete, games: saved, workspaceRevision: snapshot?.revision ?? 0
        });
        const html = await readCompleteWorkspaceText(access.project, 'index.html');
        if (typeof html !== 'string') return response(200, {
          ok: true, savedInventoryComplete, games: saved, workspaceRevision: snapshot?.revision ?? 0
        });
        const titleMatch = /<title(?:\s[^>]*)?>([\s\S]*?)<\/title>/i.exec(html);
        const title = titleMatch
          ? titleMatch[1].replace(/<[^>]*>/g, ' ').replace(/&(?:amp|lt|gt|quot|#39);/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100)
          : '';
        return response(200, {
          ok: true,
          savedInventoryComplete,
          workspaceRevision: snapshot.revision,
          games: [...saved, {
            gameId: 'current-workspace',
            title: title || 'Namnlöst spel',
            entrypoint: 'index.html',
            revision: snapshot.revision,
            updatedAt: entry.updatedAt ?? null,
            fileCount: Number.isSafeInteger(snapshot.fileCount) ? snapshot.fileCount : snapshot.files.length,
            launchable: Number.isSafeInteger(snapshot.revision) && snapshot.revision > 0
          }]
        });
      } catch {
        return saved.length ? response(200, { ok: true, savedInventoryComplete, games: saved }) : response(503, { ok: false, error: 'GAME_LIBRARY_UNAVAILABLE' });
      }
    }

    if (parts.length === 4 && parts[3] === 'chat-start-diagnostics' && request.method === 'GET') {
      if (request.headers.get('x-nyaninja-agent-grant')) return response(403, { ok: false, error: 'DELEGATED_AGENT_OWNER_ACTION_DENIED' });
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      const diagnostics = typeof access.project.listChatStartDiagnostics === 'function'
        ? await access.project.listChatStartDiagnostics() : [];
      return response(200, { ok: true, diagnostics: Array.isArray(diagnostics) ? diagnostics.slice(-50) : [] });
    }
    if (parts.length === 4 && parts[3] === 'missions' && request.method === 'GET') {
      const access = await authorizeProjectOrGrant(request, projectId, env, 'mission.read');
      if (access.response) return access.response;
      const rawLimit = url.searchParams.get('limit');
      const limit = rawLimit === null ? 24 : Number(rawLimit);
      if (rawLimit !== null && (!/^\d{1,2}$/.test(rawLimit) || !Number.isSafeInteger(limit) || limit < 1 || limit > 30)) {
        return response(400, { ok: false, error: 'MISSION_LIST_LIMIT_INVALID' });
      }
      try {
        const result = await access.project.listRecentMissions({ projectId, limit });
        const missions = Array.isArray(result) ? result : result?.missions;
        if (!Array.isArray(missions)) throw new Error('MISSION_LIST_RESULT_INVALID');
        const listed = missions
          .filter(mission => mission?.projectId === projectId &&
            typeof mission.missionId === 'string' &&
            /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(mission.missionId))
          .slice(0, limit);
        const safeMissions = [];
        for (const mission of listed) {
          const snapshot = mission.lastAgentRun?.status === 'running'
            ? await readLiveRunSnapshot(env, projectId, mission.missionId)
            : null;
          safeMissions.push({
            projectId,
            missionId: mission.missionId,
            goal: typeof mission.goal === 'string' ? mission.goal.slice(0, 2000) : '',
            state: typeof mission.state === 'string' ? mission.state.slice(0, 64) : 'unknown',
            createdAt: typeof mission.createdAt === 'string' ? mission.createdAt.slice(0, 64) : null,
            updatedAt: typeof mission.updatedAt === 'string' ? mission.updatedAt.slice(0, 64) : null,
            messageCount: Number.isSafeInteger(mission.messageCount) && mission.messageCount >= 0 ? mission.messageCount : 0,
            responseCount: Number.isSafeInteger(mission.responseCount) && mission.responseCount >= 0 ? mission.responseCount : 0,
            agentRunCount: Number.isSafeInteger(mission.agentRunCount) && mission.agentRunCount >= 0 ? mission.agentRunCount : 0,
            lastAgentRun: mission.lastAgentRun && typeof mission.lastAgentRun === 'object'
              ? reconcileLastAgentRun(mission.lastAgentRun, snapshot)
              : null
          });
        }
        return response(200, {
          ok: true,
          missions: safeMissions,
          backfillComplete: Array.isArray(result) || result.backfillComplete === true
        });
      } catch {
        return response(503, { ok: false, error: 'MISSION_LIBRARY_UNAVAILABLE' });
      }
    }

    const ownerPermitRoute = /^\/v1\/projects\/[^/]+\/missions\/([^/]+)\/permits\/([A-Za-z0-9_-]{16,80})(?:\/(approve|deny))?$/.exec(url.pathname);
    if (ownerPermitRoute && (request.method === 'GET' || (request.method === 'POST' && ['approve', 'deny'].includes(ownerPermitRoute[3])))) {
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      let missionId;
      try { missionId = decodeURIComponent(ownerPermitRoute[1]); }
      catch { return response(400, { ok: false, error: 'CHAT_MISSION_ID_INVALID' }); }
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(missionId)) return response(400, { ok: false, error: 'CHAT_MISSION_ID_INVALID' });
      const project = access.project;
      const permitId = ownerPermitRoute[2];
      if (request.method === 'GET') {
        const permit = await project.getOwnerPermit({ permitId, projectId, ownerId: projectId });
        if (!permit || permit.missionId !== missionId) return response(404, { ok: false, error: 'OWNER_PERMIT_NOT_FOUND' });
        if (permit.action?.kind === 'repair.candidate.apply') {
          const application = await project.getWorkspaceRepairApplication({ actionDigest: permit.actionDigest });
          let verification = { status: 'not_run' };
          if (application?.status === 'applied') {
            const mission = typeof project.getMission === 'function'
              ? await project.getMission({ projectId, missionId }) : null;
            const current = mission?.repairVerification;
            if (current?.actionDigest === permit.actionDigest) {
              const nextCheck = current.checks?.find(check => check.status === 'not_run')?.id ?? null;
              verification = {
                ...current, missionId,
                next: current.status === 'awaiting_verification' ? 'start_same_mission_verification'
                  : current.status === 'running' ? (nextCheck ?? 'complete_same_mission_verification')
                  : null
              };
            } else if (typeof project.listMissionEvents === 'function') {
              const events = await project.listMissionEvents({ projectId, missionId });
              const required = (Array.isArray(events) ? events : []).find(event =>
                event?.type === 'mission.repair_verification_required' &&
                event?.payload?.actionDigest === permit.actionDigest
              );
              verification = required ? {
                status: 'awaiting_verification', missionId,
                sourceRevision: required.payload.sourceRevision,
                next: 'start_same_mission_verification'
              } : {
                status: 'evidence_reconciliation_required',
                next: 'retry_same_approval_to_reconcile_mission_evidence'
              };
            } else verification = { status: 'unknown', reason: 'MISSION_VERIFICATION_STATE_UNAVAILABLE' };
          }
          return response(200, { ok: true, permit, application, verification });
        }
        return response(200, { ok: true, permit });
      }
      const body = await readJson(request);
      if (typeof body.actionDigest !== 'string' || !/^[a-f0-9]{64}$/.test(body.actionDigest)) {
        return response(400, { ok: false, error: 'OWNER_PERMIT_ACTION_DIGEST_INVALID' });
      }
      let permit = await project.getOwnerPermit({ permitId, projectId, ownerId: projectId });
      if (!permit || permit.missionId !== missionId) return response(404, { ok: false, error: 'OWNER_PERMIT_NOT_FOUND' });
      if (permit.actionDigest !== body.actionDigest) return response(409, { ok: false, error: 'OWNER_PERMIT_ACTION_MISMATCH' });
      if (ownerPermitRoute[3] === 'deny') {
        if (!['pending', 'denied'].includes(permit.status)) return response(409, { ok: false, error: 'OWNER_PERMIT_NOT_PENDING', permit });
        permit = await project.denyOwnerPermit({
          permitId, projectId, missionId, ownerId: projectId,
          actionDigest: body.actionDigest, deniedBy: 'project-owner'
        });
        return response(200, { ok: true, permit });
      }
      if (permit.status === 'pending') {
        permit = await project.approveOwnerPermit({
          permitId, projectId, missionId, ownerId: projectId,
          actionDigest: body.actionDigest, approvedBy: 'project-owner'
        });
      }
      if (permit.action?.kind !== 'repair.candidate.apply') {
        return response(200, { ok: true, permit });
      }
      const action = permit.action;
      const patchDigest = Array.isArray(action.patch)
        ? createHash('sha256').update(canonicalJson(action.patch)).digest('hex') : null;
      if (action.schema !== 'nyaninja/repair-candidate-apply/v1' ||
          action.projectId !== projectId || action.missionId !== missionId ||
          !/^[a-f0-9]{64}$/.test(action.capsuleSha256 ?? '') ||
          !/^[a-f0-9]{64}$/.test(action.baselineSha256 ?? '') ||
          !Number.isSafeInteger(action.workspaceRevision) || action.workspaceRevision < 0 ||
          typeof action.candidateId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(action.candidateId) ||
          patchDigest !== action.patchSha256 || !Array.isArray(action.patch) || action.patch.length < 1 || action.patch.length > 12) {
        return response(409, { ok: false, error: 'REPAIR_CANDIDATE_ACTION_INVALID' });
      }
      if (!['approved','consumed'].includes(permit.status)) {
        return response(409, { ok: false, error: 'OWNER_PERMIT_NOT_APPROVED' });
      }
      try {
        if (permit.status === 'approved') {
          permit = await project.consumeOwnerPermit({
            permitId, projectId, missionId, ownerId: projectId, action,
            actionDigest: body.actionDigest
          });
        }
        const application = await project.applyWorkspaceRepairEdits({
          expectedRevision: action.workspaceRevision,
          edits: action.patch,
          actionDigest: body.actionDigest,
          capsuleSha256: action.capsuleSha256,
          candidateId: action.candidateId
        });
        if (application?.status !== 'applied' || !Number.isSafeInteger(application.revision) ||
            application.revision <= action.workspaceRevision || !Array.isArray(application.files) ||
            application.files.length !== action.patch.length) {
          throw new Error('REPAIR_APPLICATION_RECEIPT_INVALID');
        }
        const appliedPayload = {
          schema: 'nyaninja/repair-candidate-applied/v1',
          permitId, actionDigest: body.actionDigest, candidateId: action.candidateId,
          capsuleSha256: action.capsuleSha256, baselineSha256: action.baselineSha256,
          previousRevision: application.previousRevision ?? action.workspaceRevision,
          revision: application.revision, appliedAt: application.appliedAt ?? null,
          files: application.files.map(file => ({
            path: file.path, previousSha256: file.previousSha256 ?? null,
            sha256: file.sha256 ?? null, version: file.version ?? null,
            revision: file.revision ?? null
          }))
        };
        // Apply is idempotent on actionDigest. If Mission persistence fails after the
        // workspace transaction, retrying this exact approval reconciles the missing events.
        try {
          await project.appendMissionEvent({
            projectId, missionId, type: 'mission.repair_candidate_applied',
            actor: { kind: 'system', id: 'repair-control-plane' },
            correlationId: missionId, causationId: permitId,
            idempotencyKey: 'repair-candidate-applied:' + body.actionDigest,
            payload: appliedPayload
          });
          await project.appendMissionEvent({
            projectId, missionId, type: 'mission.repair_verification_required',
            actor: { kind: 'system', id: 'repair-control-plane' },
            correlationId: missionId, causationId: permitId,
            idempotencyKey: 'repair-verification-required:' + body.actionDigest,
            payload: {
              actionDigest: body.actionDigest, capsuleSha256: action.capsuleSha256,
              sourceRevision: application.revision,
              requiredChecks: ['project_build', 'compiled_artifact_browser_run', 'independent_verifier'],
              status: 'awaiting_verification'
            }
          });
        } catch {
          return response(503, {
            ok: false, error: 'REPAIR_APPLIED_MISSION_EVIDENCE_PENDING',
            permit, application, reconciliation: {
              status: 'required', actionDigest: body.actionDigest,
              next: 'retry_same_approval_to_reconcile_mission_evidence'
            }
          });
        }
        return response(200, {
          ok: true, permit, application,
          verification: {
            status: 'awaiting_verification',
            missionId, sourceRevision: application.revision,
            next: 'project_build_same_mission'
          }
        });
      } catch (error) {
        const code = String(error?.code ?? error?.message ?? 'REPAIR_CANDIDATE_APPLY_FAILED')
          .replace(/[^A-Z0-9_:-]/g, '_').slice(0, 120);
        const status = code === 'PROJECT_WORKSPACE_CONCURRENT_MODIFICATION' ? 409 : 503;
        return response(status, { ok: false, error: code, permit });
      }
    }

    // The owner's reply to a browser handoff ("klar", or new instructions). Appended to the same
    // mission stream that the frozen browser_handoff call is watching; the run continues by itself.
    const handoffReleaseRoute = /^\/v1\/projects\/[^/]+\/missions\/([^/]+)\/handoff\/release$/.exec(url.pathname);
    if (handoffReleaseRoute && request.method === 'POST') {
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      let missionId;
      try { missionId = decodeURIComponent(handoffReleaseRoute[1]); } catch { return response(400, { ok: false, error: 'CHAT_MISSION_ID_INVALID' }); }
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(missionId)) return response(400, { ok: false, error: 'CHAT_MISSION_ID_INVALID' });
      let body;
      try { body = await readJson(request, 8 * 1024); } catch (error) { return errorResponse(error); }
      const message = typeof body?.message === 'string' ? body.message.replace(/\s+/g, ' ').trim() : '';
      const handoffId = body?.handoffId === undefined ? null : body.handoffId;
      const action = body?.action === 'declined' ? 'declined' : (body?.action === 'released' || body?.action === undefined ? null : 'invalid');
      if (action === 'invalid') return response(400, { ok: false, error: 'HANDOFF_ACTION_INVALID' });
      if (!message || message.length > 2000) return response(400, { ok: false, error: 'HANDOFF_MESSAGE_INVALID' });
      if (handoffId !== null && (typeof handoffId !== 'string' || !/^handoff_[a-f0-9]{32}$/.test(handoffId))) {
        return response(400, { ok: false, error: 'HANDOFF_ID_INVALID' });
      }
      try {
        const mission = await access.project.getMission({ projectId, missionId });
        if (!mission) return response(404, { ok: false, error: 'MISSION_NOT_FOUND' });
        if (['completed', 'cancelled', 'failed'].includes(mission.state)) return response(409, { ok: false, error: 'MISSION_NOT_ACTIVE' });
        const result = await access.project.appendMissionEvent({
          projectId, missionId, type: 'mission.message_received',
          actor: { kind: 'owner', id: 'studio-handoff' },
          correlationId: missionId, causationId: null,
          idempotencyKey: 'handoff-release:' + (handoffId ?? randomUUID()),
          payload: { message, ...(handoffId ? { handoffId } : {}), ...(action ? { action } : {}) }
        });
        return response(202, { ok: true, missionId, seq: result?.event?.seq ?? null });
      } catch {
        return response(503, { ok: false, error: 'HANDOFF_RELEASE_UNAVAILABLE' });
      }
    }
    // Follow (or stop) the mission's live run from where this browser left it.
    const liveRunRoute = /^\/v1\/projects\/[^/]+\/missions\/([^/]+)\/live(\/stop)?$/.exec(url.pathname);
    if (liveRunRoute && ((liveRunRoute[2] && request.method === 'POST') || (!liveRunRoute[2] && request.method === 'GET'))) {
      const access = liveRunRoute[2]
        ? await authorizeProjectPreview(request, projectId, env)
        : await authorizeProjectOrGrant(request, projectId, env, 'mission.read');
      if (access.response) return access.response;
      let missionId;
      try { missionId = decodeURIComponent(liveRunRoute[1]); } catch { return response(400, { ok: false, error: 'CHAT_MISSION_ID_INVALID' }); }
      if (!LIVE_MISSION_ID.test(missionId)) return response(400, { ok: false, error: 'CHAT_MISSION_ID_INVALID' });
      const host = liveRunHost(env, projectId, missionId);
      if (!host) return response(404, { ok: false, error: 'LIVE_RUN_NOT_FOUND' });
      if (liveRunRoute[2]) return host.fetch('https://live-run/stop', { method: 'POST' });
      const after = Number(url.searchParams.get('after') ?? 0);
      const epoch = url.searchParams.get('epoch') ?? '';
      if (!Number.isSafeInteger(after) || after < 0 || !/^[A-Za-z0-9-]{0,64}$/.test(epoch)) return response(400, { ok: false, error: 'LIVE_RUN_CURSOR_INVALID' });
      return host.fetch('https://live-run/live?after=' + after + '&epoch=' + encodeURIComponent(epoch));
    }
    // Project memory, owned and curated by the project owner (see src/core/project-memory.mjs).
    if (parts.length === 5 && parts[3] === 'import' && (parts[4] === 'file' || parts[4] === 'asset') && request.method === 'PUT') {
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      return await handleProjectImport(request, { projectId, project: access.project, kind: parts[4] });
    }
    if (parts[3] === 'memory' && (parts.length === 4 || parts.length === 5 || (parts.length === 6 && parts[5] === 'pin'))) {
      return await handleProjectMemoryRoutes(request, env, url, parts, projectId);
    }
    if (parts[3] === 'continuity' && parts.length === 4) {
      return await handleProjectContinuityRoutes(request, env, url, parts, projectId);
    }
    // The owner deletes one conversation for real (see RepairCoordinator.eraseMission for what that covers).
    if (parts.length === 5 && parts[3] === 'missions' && request.method === 'DELETE') {
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      let missionId;
      try { missionId = decodeURIComponent(parts[4]); } catch { return response(400, { ok: false, error: 'CHAT_MISSION_ID_INVALID' }); }
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(missionId)) return response(400, { ok: false, error: 'CHAT_MISSION_ID_INVALID' });
      if (typeof access.project.eraseMission !== 'function') return response(503, { ok: false, error: 'MISSION_ERASE_UNAVAILABLE' });
      const host = LIVE_MISSION_ID.test(missionId) ? liveRunHost(env, projectId, missionId) : null;
      if (host) {
        const forgot = await host.fetch('https://live-run/forget', { method: 'POST' });
        if (forgot.status === 409) return response(409, { ok: false, error: 'MISSION_RUN_ALREADY_ACTIVE' });
      }
      try {
        const result = await access.project.eraseMission({ projectId, missionId });
        if (result?.ok === true) return response(200, { ok: true, missionId, erased: result.erased });
        const error = typeof result?.error === 'string' ? result.error : 'MISSION_ERASE_FAILED';
        return response(error === 'MISSION_NOT_FOUND' ? 404 : error === 'MISSION_RUN_ALREADY_ACTIVE' ? 409 : 503, { ok: false, error });
      } catch {
        return response(503, { ok: false, error: 'MISSION_ERASE_FAILED' });
      }
    }
    const missionReplayRoute = parts.length === 6 && parts[3] === 'missions' && parts[5] === 'replay'
      ? parts[4] : null;
    if (missionReplayRoute && request.method === 'GET') {
      const access = await authorizeProjectOrGrant(request, projectId, env, 'mission.read');
      if (access.response) return access.response;
      let missionId;
      try { missionId = decodeURIComponent(missionReplayRoute); }
      catch { return response(400, { ok: false, error: 'CHAT_MISSION_ID_INVALID' }); }
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(missionId)) {
        return response(400, { ok: false, error: 'CHAT_MISSION_ID_INVALID' });
      }
      const limit = Number(url.searchParams.get('limit') ?? 180);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 600) {
        return response(400, { ok: false, error: 'MISSION_REPLAY_LIMIT_INVALID' });
      }
      if (typeof access.project.getMission !== 'function' ||
          typeof access.project.listMissionEvents !== 'function' ||
          typeof access.project.listJournalEntries !== 'function') {
        return response(503, { ok: false, error: 'MISSION_REPLAY_JOURNAL_UNAVAILABLE' });
      }
      try {
        const query = { projectId, missionId };
        const mission = await access.project.getMission(query);
        if (!mission) return response(404, { ok: false, error: 'MISSION_NOT_FOUND' });
        const events = await access.project.listMissionEvents(query);
        if (!Array.isArray(events)) throw new Error('MISSION_REPLAY_EVENT_HISTORY_INVALID');
        const runIds = [...new Set(events
          .filter(event => event?.type === 'mission.agent_run_started')
          .map(event => event?.payload?.runId)
          .filter(runId => typeof runId === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(runId)))];
        if (runIds.length > 32) return response(413, { ok: false, error: 'MISSION_REPLAY_RUN_LIMIT_EXCEEDED' });
        const goal = typeof mission.goal === 'string' && mission.goal.trim()
          ? mission.goal
          : events.find(event => event?.type === 'mission.accepted' && typeof event.payload?.goal === 'string')?.payload.goal ?? null;
        const lastRun = [...events].reverse().find(event => event?.type === 'mission.agent_run_completed');
        const executionStatus = typeof lastRun?.payload?.status === 'string' ? lastRun.payload.status : null;
        const store = { list: prefix => access.project.listJournalEntries({ prefix }) };
        const runSnapshots = [];
        for (const runId of runIds) {
          const journal = new RunJournal({ runId, store, projectId, missionId });
          await journal.hydrate();
          runSnapshots.push(await createMissionReplaySnapshot({
            journal, missionId, limit: 600, goal, executionStatus
          }));
          if (runSnapshots.reduce((sum, snapshot) => sum + snapshot.journalEntryCount, 0) > 12_000) {
            return response(413, { ok: false, error: 'MISSION_REPLAY_ENTRY_LIMIT_EXCEEDED' });
          }
        }
        const allItems = runSnapshots.flatMap(snapshot => snapshot.items)
          .sort((left, right) => {
            const leftTime = Date.parse(left.occurredAt ?? '');
            const rightTime = Date.parse(right.occurredAt ?? '');
            if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) return leftTime - rightTime;
            return left.runId.localeCompare(right.runId) || left.seq - right.seq;
          });
        const items = allItems.slice(-limit);
        const chainIntegrity = runSnapshots.length === 0 ? 'not_available'
          : runSnapshots.every(snapshot => snapshot.journalEntryCount > 0) ? 'verified' : 'incomplete';
        return response(200, {
          ok: true, schema: 'nyaninja/mission-replay/v1', missionId,
          source: 'durable_run_journal',
          chainIntegrity,
          outcomeVerification: runSnapshots.some(snapshot => snapshot.outcomeVerification === 'failed') ? 'failed'
            : runSnapshots.length > 0 && runSnapshots.every(snapshot => snapshot.outcomeVerification === 'passed') ? 'passed'
            : 'not_run',
          outcome: runSnapshots.length === 1 ? runSnapshots[0].outcome : {
            schema: 'nyaninja/mission-outcome-verification/v1',
            outcomeVerification: runSnapshots.some(snapshot => snapshot.outcomeVerification === 'failed') ? 'failed'
              : runSnapshots.length > 0 && runSnapshots.every(snapshot => snapshot.outcomeVerification === 'passed') ? 'passed'
              : 'not_run',
            replayIntegrityIsNotOutcomeVerification: true,
            modelCompletionIsNotOutcomeVerification: true
          },
          runCount: runSnapshots.length,
          journalEntryCount: runSnapshots.reduce((sum, snapshot) => sum + snapshot.journalEntryCount, 0),
          returnedEntryCount: items.length,
          truncated: runSnapshots.some(snapshot => snapshot.truncated) || allItems.length > items.length,
          runs: runSnapshots.map((snapshot, index) => ({
            runId: runIds[index],
            headHash: snapshot.headHash,
            journalEntryCount: snapshot.journalEntryCount,
            chainIntegrity: snapshot.journalEntryCount > 0 ? snapshot.chainIntegrity : 'incomplete'
          })),
          items
        });
      } catch (error) {
        const code = String(error?.message ?? '');
        if (code === 'MISSION_REPLAY_JOURNAL_INTEGRITY_FAILED' || code === 'JOURNAL_CORRUPT') {
          return response(409, { ok: false, error: 'MISSION_REPLAY_JOURNAL_CORRUPT' });
        }
        return response(503, { ok: false, error: 'MISSION_REPLAY_UNAVAILABLE' });
      }
    }
    const missionMirrorRoute = parts.length === 6 && parts[3] === 'missions' && parts[5] === 'mirror'
      ? parts[4] : null;
    const missionFrictionRoute = parts.length === 6 && parts[3] === 'missions' && parts[5] === 'friction'
      ? parts[4] : null;
    if ((missionMirrorRoute && request.method === 'GET') ||
        (missionFrictionRoute && (request.method === 'GET' || request.method === 'POST'))) {
      const write = Boolean(missionFrictionRoute && request.method === 'POST');
      const access = await authorizeProjectOrGrant(request, projectId, env, write ? 'chat' : 'mission.read');
      if (access.response) return access.response;
      let missionId;
      try { missionId = decodeURIComponent(missionMirrorRoute ?? missionFrictionRoute); }
      catch { return response(400, { ok: false, error: 'CHAT_MISSION_ID_INVALID' }); }
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(missionId)) {
        return response(400, { ok: false, error: 'CHAT_MISSION_ID_INVALID' });
      }
      if (typeof access.project.getMission !== 'function' ||
          typeof access.project.listMissionEvents !== 'function' ||
          typeof access.project.listJournalEntries !== 'function' ||
          (write && typeof access.project.appendJournalEntry !== 'function')) {
        return response(503, { ok: false, error: 'MISSION_FRICTION_JOURNAL_UNAVAILABLE' });
      }
      try {
        const mission = await access.project.getMission({ projectId, missionId });
        if (!mission) return response(404, { ok: false, error: 'MISSION_NOT_FOUND' });
        const events = await access.project.listMissionEvents({ projectId, missionId });
        const runIds = [...new Set((Array.isArray(events) ? events : [])
          .filter(event => event?.type === 'mission.agent_run_started')
          .map(event => event?.payload?.runId)
          .filter(runId => typeof runId === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(runId)))];
        const runId = runIds.at(-1);
        if (!runId) return response(409, { ok: false, error: 'MISSION_JOURNAL_NOT_STARTED' });
        const store = {
          list: prefix => access.project.listJournalEntries({ prefix }),
          append: (key, value) => access.project.appendJournalEntry({ key, value })
        };
        const journal = new RunJournal({ runId, store, projectId, missionId });
        await journal.hydrate();
        if (missionMirrorRoute) {
          return response(200, {
            ok: true,
            packet: createMirrorPacket({ missionId, journal, sourceSha: env.CF_VERSION_METADATA?.tag ?? null })
          });
        }
        if (request.method === 'GET') {
          const observations = journal.entries.filter(entry =>
            entry?.kind === 'cognition' && entry?.name === 'friction.observation').slice(-20);
          return response(200, { ok: true, missionId, observations });
        }
        const body = await readJson(request, 8 * 1024);
        const recorded = await recordFrictionObservation({
          journal,
          observerId: access.grant?.grantId ?? 'owner',
          observation: {
            schema: FRICTION_OBSERVATION_SCHEMA,
            missionId,
            kind: body.kind,
            claim: body.claim,
            citedReceipts: body.citedReceipts,
            observedCostUsd: body.observedCostUsd,
            observedLatencyMs: body.observedLatencyMs
          }
        });
        // A late signal may arrive after the run's ordinary consolidation.
        // Bound extra work to one zero-model pulse per settled journal. Never
        // run a new chat, persist a lesson or retry the accepted signal on error.
        let feedback = null;
        if (typeof journal.hydrate === 'function') await journal.hydrate();
        const prior = journal.entries.filter(row => row.kind === 'cognition');
        if (recorded.status === 'verified_against_journal' && journal.entries.length < 1950 &&
            prior.some(row => row.name === 'cognition.experience_consolidated') &&
            !prior.some(row => row.name === 'intelligence.pulse' && row.output?.pulseId === 'external-friction')) {
          try {
            await consolidateMissionExperience({ journal });
            const pulse = await runMissionIntelligencePulse({
              journal, missionId, projectId, pulseId: 'external-friction'
            });
            if (typeof journal.hydrate === 'function') await journal.hydrate();
            const completed = journal.entries.filter(row =>
              row.kind === 'cognition' && row.name === 'intelligence.pulse' &&
              row.output?.pulseId === 'external-friction' && row.output?.status === 'completed');
            feedback = {
              status: completed.length ? 'completed' : pulse.status,
              nextQuestionId: pulse.nextQuestionId ?? null,
              modelCalls: 0,
              duplicateDelivery: completed.length > 1 || pulse.duplicateDelivery === true
            };
          } catch {
            feedback = { status: 'not_run', nextQuestionId: null, modelCalls: 0 };
          }
        }
        return response(200, { ok: true, observation: recorded, feedback });
      } catch (error) {
        const code = String(error?.message ?? 'MISSION_FRICTION_FAILED');
        const status = /INVALID|REQUIRED/.test(code) ? 400 : /CORRUPT|INTEGRITY/.test(code) ? 409 : 503;
        return response(status, { ok: false, error: code.slice(0, 80) });
      }
    }
    const missionContinuationRunRoute = /^\/v1\/projects\/[^/]+\/missions\/([^/]+)\/continuation\/run$/.exec(url.pathname);
    if (missionContinuationRunRoute) {
      if (request.method !== 'POST') return response(405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      let missionId;
      try { missionId = decodeURIComponent(missionContinuationRunRoute[1]); }
      catch { return response(400, { ok: false, error: 'MISSION_ID_INVALID' }); }
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(missionId)) {
        return response(400, { ok: false, error: 'MISSION_ID_INVALID' });
      }
      const project = access.project;
      const now = Date.now();
      let pendingClaim = null;
      try {
        const mission = await project.getMission({ projectId, missionId });
        if (!mission) return response(404, { ok: false, error: 'MISSION_NOT_FOUND' });
        const authorization = await project.getMissionContinuationAuthorization({ missionId, now });
        if (!authorization || authorization.enabled !== true || authorization.revokedAt != null ||
            authorization.effectiveStatus !== 'enabled' || authorization.expiresAt <= now ||
            authorization.planDigest !== mission.planDigest) {
          return response(409, { ok: false, error: 'MISSION_CONTINUATION_NOT_AUTHORIZED' });
        }
        let previous = await project.getMissionRunLease({ missionId });
        if (previous?.status === 'running') {
          const host = liveRunHost(env, projectId, missionId);
          if (!host) return response(409, { ok: false, error: 'MISSION_RUN_TERMINATION_UNPROVEN' });
          const idleResponse = await host.fetch('https://live-run/idle-proof');
          const idle = await idleResponse.json().catch(() => null);
          if (!idleResponse.ok || idle?.idle !== true || !idle.proof) {
            return response(409, { ok: false, error: 'MISSION_RUN_TERMINATION_UNPROVEN' });
          }
          const abandoned = await project.abandonInterruptedMissionRun({
            missionId, runId: previous.runId, attemptId: previous.attemptId,
            generation: previous.generation, now,
            terminationProof: {
              ...idle.proof,
              previousRunId: previous.runId,
              previousAttemptId: previous.attemptId
            }
          });
          if (!abandoned?.abandoned) {
            return response(409, { ok: false, error: abandoned?.reason || 'MISSION_RUN_TERMINATION_UNPROVEN' });
          }
          previous = await project.getMissionRunLease({ missionId });
        }
        if (!previous || !(previous.status === 'completed' || (previous.status === 'unknown' && previous.interrupted === true)) ||
            !previous.runId || !previous.attemptId || !Number.isSafeInteger(previous.generation)) {
          return response(409, { ok: false, error: 'MISSION_CONTINUATION_PREVIOUS_RUN_NOT_SETTLED' });
        }
        const budgetSnapshot = await project.getMissionModelCostBudget({ missionId });
        const budget = {
          remainingRunMs: authorization.maxRunMs,
          remainingToolCalls: authorization.maxToolCalls,
          remainingModelCostMicroUsd: Math.min(
            authorization.maxModelCostMicroUsd,
            Number.isSafeInteger(budgetSnapshot?.remainingMicroUsd) ? budgetSnapshot.remainingMicroUsd : 0
          ),
          requiresPaidModel: false
        };
        const claimId = randomUUID();
        const runId = 'mission-' + randomUUID();
        const attemptId = randomUUID();
        const claim = await project.claimMissionContinuation({
          projectId, missionId, authorizationId: authorization.authorizationId,
          planDigest: mission.planDigest, claimId,
          previousRunId: previous.runId, previousAttemptId: previous.attemptId,
          previousGeneration: previous.generation, runId, attemptId, budget, now
        });
        if (!claim?.claimed) return response(409, {
          ok: false, error: claim?.reason || 'MISSION_CONTINUATION_CLAIM_REJECTED',
          decision: claim?.decision ?? null
        });
        pendingClaim = { missionId, claimId, runId, attemptId, generation: claim.generation };
        if (!mission.compiledPlan || mission.compiledPlan.planDigest !== mission.planDigest) {
          await project.settleMissionRun({
            missionId, runId, attemptId, generation: claim.generation,
            status: 'unknown', now: Date.now()
          });
          pendingClaim = null;
          return response(409, { ok: false, error: 'MISSION_CONTINUATION_PLAN_NOT_CURRENT' });
        }
        try {
          const executed = await executeCommittedMissionWithoutChat({
            env, coordinator: project, projectId, missionId, runId, attemptId,
            generation: claim.generation, autonomyLevel: 2,
            maxRunMs: authorization.maxRunMs
          });
          const settleStatus = executed?.status === 'completed' ? 'completed' : 'unknown';
          await settleContinuationLease(project, {
            missionId, runId, attemptId, generation: claim.generation, status: settleStatus
          });
          pendingClaim = null;
          return response(200, {
            ok: true,
            continued: true,
            chatReplayed: false,
            missionId,
            planDigest: mission.planDigest,
            runId, attemptId, generation: claim.generation,
            status: executed?.status ?? 'unknown',
            reason: executed?.reason ?? null
          });
        } catch (error) {
          await settleContinuationLease(project, {
            missionId, runId, attemptId, generation: claim.generation, status: 'unknown'
          });
          pendingClaim = null;
          return response(503, {
            ok: false, error: String(error?.message ?? 'MISSION_CONTINUATION_DISPATCH_FAILED').slice(0, 120)
          });
        }
      } catch (error) {
        if (pendingClaim) {
          try { await project.revokeMissionContinuationHandoff({ projectId, claimId: pendingClaim.claimId }); } catch {}
          try {
            await project.settleMissionRun({
              missionId: pendingClaim.missionId, runId: pendingClaim.runId,
              attemptId: pendingClaim.attemptId, generation: pendingClaim.generation,
              status: 'unknown', now: Date.now()
            });
          } catch {}
        }
        return response(503, {
          ok: false, error: String(error?.message ?? 'MISSION_CONTINUATION_DISPATCH_FAILED').slice(0, 120)
        });
      }
    }

    const missionContinuationRoute = /^\/v1\/projects\/[^/]+\/missions\/([^/]+)\/continuation$/.exec(url.pathname);
    if (missionContinuationRoute && ['GET', 'POST', 'DELETE'].includes(request.method)) {
      const access = await authorizeProjectPreview(request, projectId, env);
      if (access.response) return access.response;
      let missionId;
      try { missionId = decodeURIComponent(missionContinuationRoute[1]); }
      catch { return response(400, { ok: false, error: 'MISSION_ID_INVALID' }); }
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(missionId)) {
        return response(400, { ok: false, error: 'MISSION_ID_INVALID' });
      }
      const project = access.project;
      const mission = await project.getMission({ projectId, missionId });
      if (!mission) return response(404, { ok: false, error: 'MISSION_NOT_FOUND' });
      if (request.method === 'GET') {
        const authorization = await project.getMissionContinuationAuthorization({ missionId, now: Date.now() });
        return response(200, {
          ok: true,
          planDigest: mission.planDigest ?? null,
          missionState: mission.state ?? null,
          continuation: authorization ? {
            enabled: authorization.enabled === true && authorization.effectiveStatus === 'enabled',
            status: authorization.effectiveStatus,
            expiresAt: authorization.expiresAt,
            maxWakeups: authorization.maxWakeups,
            usedWakeups: authorization.usedWakeups,
            maxRunMs: authorization.maxRunMs,
            maxToolCalls: authorization.maxToolCalls,
            maxModelCostMicroUsd: authorization.maxModelCostMicroUsd
          } : null
        });
      }
      if (request.method === 'DELETE') {
        const authorization = await project.getMissionContinuationAuthorization({ missionId, now: Date.now() });
        if (!authorization) return response(404, { ok: false, error: 'MISSION_CONTINUATION_NOT_AUTHORIZED' });
        const revoked = await project.revokeMissionContinuation({
          missionId, authorizationId: authorization.authorizationId, ownerId: projectId, now: Date.now()
        });
        return response(200, { ok: true, ...revoked });
      }
      const body = await readJson(request);
      if (body.enabled !== true || body.planDigest !== mission.planDigest ||
          !mission.compiledPlan || mission.compiledPlan.planDigest !== mission.planDigest ||
          !['planned', 'executing', 'verifying', 'paused'].includes(mission.state)) {
        return response(409, { ok: false, error: 'MISSION_CONTINUATION_PLAN_OR_STATE_INVALID' });
      }
      const now = Date.now();
      const authorizationId = randomUUID();
      try {
        const result = await project.authorizeMissionContinuation({
          missionId, projectId, ownerId: projectId, authorizationId,
          planDigest: mission.planDigest, enabled: true,
          expiresAt: body.expiresAt,
          maxWakeups: body.maxWakeups,
          maxRunMs: body.maxRunMs,
          maxToolCalls: body.maxToolCalls,
          maxModelCostMicroUsd: body.maxModelCostMicroUsd,
          now
        });
        if (!result.authorized) return response(409, { ok: false, error: result.reason });
        return response(result.reused ? 200 : 201, {
          ok: true,
          continuation: {
            enabled: true, authorizationId,
            planDigest: mission.planDigest,
            expiresAt: result.authorization.expiresAt,
            maxWakeups: result.authorization.maxWakeups,
            usedWakeups: result.authorization.usedWakeups,
            maxRunMs: result.authorization.maxRunMs,
            maxToolCalls: result.authorization.maxToolCalls,
            maxModelCostMicroUsd: result.authorization.maxModelCostMicroUsd
          }
        });
      } catch (error) {
        const code = String(error?.message ?? 'MISSION_CONTINUATION_AUTHORIZATION_FAILED');
        return response(400, { ok: false, error: code });
      }
    }

    const chatHistoryRoute = /^\/v1\/projects\/[^/]+\/missions\/([^/]+)\/chat$/.exec(url.pathname);
    if (chatHistoryRoute && request.method === 'GET') {
      const access = await authorizeProjectOrGrant(request, projectId, env, 'mission.read');
      if (access.response) return access.response;
      let missionId;
      try { missionId = decodeURIComponent(chatHistoryRoute[1]); }
      catch { return response(400, { ok: false, error: 'CHAT_MISSION_ID_INVALID' }); }
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(missionId)) return response(400, { ok: false, error: 'CHAT_MISSION_ID_INVALID' });
      const query = { projectId, missionId };
      let mission, events;
      try {
        mission = await access.project.getMission(query);
        if (!mission) return response(404, { ok: false, error: 'MISSION_NOT_FOUND' });
        events = await access.project.listMissionEvents(query);
      } catch {
        return response(503, { ok: false, error: 'CHAT_HISTORY_UNAVAILABLE' });
      }
      const messages = projectChatMessagesFromEvents(events);
      if (mission.compiledPlan && mission.planDigest && typeof access.project.getMissionTaskStates === 'function') {
        try {
          const taskStates = await access.project.getMissionTaskStates({
            projectId, missionId, planDigest: mission.planDigest
          });
          if (!(await workspaceTaskEvidenceCurrent(access.project, taskStates))) {
            const lastAssistant = [...messages].reverse().find(item => item.role === 'assistant');
            if (lastAssistant) {
              lastAssistant.outcomeVerification = 'failed';
              lastAssistant.deliveryStatus = 'verification_failed';
            }
          }
        } catch {
          const lastAssistant = [...messages].reverse().find(item => item.role === 'assistant');
          if (lastAssistant?.outcomeVerification === 'passed') {
            lastAssistant.outcomeVerification = 'failed';
            lastAssistant.deliveryStatus = 'verification_failed';
          }
        }
      }
      const latestUser = [...messages].reverse().find(item => item.role === 'user' && item.handoff !== true) ?? null;
      const recovery = latestUser ? resolveChatMissionRecovery(events, latestUser.content) : { status: 'fresh' };
      const liveSnapshot = recovery.status === 'resume' ? await readLiveRunSnapshot(env, projectId, missionId) : null;
      const pauseReason = livePauseReason(liveSnapshot);
      const pendingRun = recovery.status === 'resume'
        ? {
            status: 'resume', runId: recovery.runId, message: latestUser.content, imageAttached: latestUser.imageAttached === true,
            ...(latestUser.imageAttached === true ? { imageAvailable: latestUser.attachmentAvailable === true } : {}),
            ...(liveSnapshot ? { live: liveSnapshot.live === true, liveStatus: liveSnapshot.status } : {}),
            ...(pauseReason ? { reason: pauseReason } : {})
          }
        : recovery.status === 'blocked' ? { status: 'blocked', reason: recovery.reason } : null;
      const activityFilter = selectChatHistoryActivityFilter(events, { pendingRun, messages });
      const paging = url.searchParams.has('afterSeq') || url.searchParams.has('afterIndex') ||
        url.searchParams.has('afterId') || url.searchParams.has('limit');
      let activity = [];
      let activityCursor = null;
      if (activityFilter) {
        if (paging) {
          const afterSeq = url.searchParams.has('afterSeq') ? Number(url.searchParams.get('afterSeq')) : 0;
          const afterIndex = url.searchParams.has('afterIndex') ? Number(url.searchParams.get('afterIndex')) : 0;
          const afterId = url.searchParams.get('afterId');
          const limit = url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : 120;
          if (!Number.isSafeInteger(afterSeq) || afterSeq < 0 ||
              !Number.isSafeInteger(afterIndex) || afterIndex < 0 ||
              !Number.isSafeInteger(limit) || limit < 1 || limit > 160 ||
              (afterId !== null && (typeof afterId !== 'string' || afterId.length > 240))) {
            return response(400, { ok: false, error: 'CHAT_ACTIVITY_CURSOR_INVALID' });
          }
          const page = pageChatActivityFromEvents(events, {
            ...activityFilter, limit, afterSeq, afterIndex, afterId
          });
          activity = page.items;
          activityCursor = {
            afterSeq, afterIndex, afterId: afterId || null,
            nextAfterSeq: page.nextAfterSeq, nextAfterIndex: page.nextAfterIndex, nextAfterId: page.nextAfterId,
            hasMore: page.hasMore, total: page.total
          };
        } else {
          activity = projectChatActivityFromEvents(events, 120, activityFilter);
          const last = activity.at(-1) ?? null;
          const total = pageChatActivityFromEvents(events, { ...activityFilter, limit: 1, afterSeq: 0, afterIndex: 0 }).total;
          activityCursor = {
            afterSeq: 0, afterIndex: 0, afterId: null,
            nextAfterSeq: last && Number.isSafeInteger(last.seq) ? last.seq : 0,
            nextAfterIndex: last && Number.isSafeInteger(last.index) ? last.index : 0,
            nextAfterId: last && typeof last.id === 'string' ? last.id : null,
            hasMore: total > activity.length, total
          };
        }
      }
      let budget = null;
      if (typeof access.project.getMissionModelCostBudget === 'function') {
        try { budget = await access.project.getMissionModelCostBudget({ missionId }); } catch { budget = null; }
      }
      return response(200, {
        ok: true,
        mission: { missionId: mission.missionId, state: mission.state, updatedAt: mission.updatedAt ?? null },
        messages,
        activity,
        activityCursor,
        pendingRun,
        budget
      });
    }

    if (parts.length === 5 && parts[3] === 'runner' && parts[4] === 'pairings' && request.method === 'POST') {
      requireSingleCredential(request, env.OPERATOR_API_TOKEN);
      const project = coordinator(env, projectId);
      const pairing = await project.createRunnerPairing({ projectId });
      return response(201, { ok: true, ...pairing, capabilities: ['source-repair'] });
    }

    if (parts.length === 5 && parts[3] === 'runner' && parts[4] === 'pair' && request.method === 'POST') {
      const body = await readJson(request);
      const paired = await coordinator(env, projectId).completeRunnerPairing({
        projectId, pairingCode: body.pairingCode, deviceName: body.deviceName,
        platform: body.platform ?? 'linux', capabilities: body.capabilities ?? ['source-repair']
      });
      return response(201, { ok: true, ...paired });
    }

    if (parts.length === 5 && parts[3] === 'runner' && parts[4] === 'devices' && request.method === 'GET') {
      requireSingleCredential(request, env.OPERATOR_API_TOKEN);
      const devices = await coordinator(env, projectId).listRunnerDevices();
      return response(200, { ok: true, devices });
    }

    const runnerDeviceAction = /^\/v1\/projects\/[^/]+\/runner\/devices\/([A-Za-z0-9._:-]{1,120})\/(rotate|revoke)$/.exec(url.pathname);
    if (runnerDeviceAction && request.method === 'POST') {
      requireSingleCredential(request, env.OPERATOR_API_TOKEN);
      const project = coordinator(env, projectId);
      const runnerId = runnerDeviceAction[1];
      if (runnerDeviceAction[2] === 'revoke') {
        const device = await project.revokeRunnerDevice({ runnerId });
        return response(200, { ok: true, device });
      }
      const rotated = await project.rotateRunnerDeviceCredential({ runnerId });
      return response(200, { ok: true, ...rotated });
    }

    if (parts.length === 4 && parts[3] === 'jobs' && request.method === 'POST') {
      assertRoleCredentialSeparation(env);
      requireSingleCredential(request, env.OPERATOR_API_TOKEN);
      const body = await readJson(request);
      const project = coordinator(env, projectId);
      const workspaceSnapshot = body.captureWorkspaceSnapshot === true ? await project.createWorkspaceExecutionSnapshot() : null;
      const { captureWorkspaceSnapshot: _capture, ...jobInput } = body;
      const result = await project.enqueue({ ...jobInput, workspaceSnapshot, projectId });
      return response(202, { ok: true, workspaceSnapshot, ...result });
    }

    if (parts.length === 5 && parts[3] === 'runner' && parts[4] === 'claim' && request.method === 'POST') {
      const credentialMaps = assertRoleCredentialSeparation(env);
      rejectMismatchedStaticRunnerIdentity(request, credentialMaps);
      const project = coordinator(env, projectId);
      const runnerId = await requireRunnerCredential(request, project, credentialMaps, env);
      const body = await readJson(request);
      const claim = await project.claimNext({
        runnerId, supportedKinds: body.supportedKinds ?? []
      });
      return response(200, claim ? { ok: true, ...claim } : { ok: true, claim: null });
    }

    if (parts.length === 4 && parts[3] === 'missions' && request.method === 'POST') {
      assertRoleCredentialSeparation(env);
      requireSingleCredential(request, env.OPERATOR_API_TOKEN);
      const body = await readJson(request);
      const result = await coordinator(env, projectId).appendMissionEvent({
        projectId,
        missionId: body.missionId,
        type: 'mission.accepted',
        actor: { kind: 'operator', id: 'commander' },
        correlationId: body.correlationId ?? body.missionId,
        causationId: null,
        idempotencyKey: body.idempotencyKey,
        payload: { goal: body.goal }
      });
      return response(result.created ? 201 : 200, { ok: true, ...result });
    }

    if (parts.length === 6 && parts[3] === 'missions' && parts[5] === 'messages' && request.method === 'POST') {
      assertRoleCredentialSeparation(env);
      requireSingleCredential(request, env.OPERATOR_API_TOKEN);
      const body = await readJson(request);
      const missionId = projectFromPath(parts[4]);
      const result = await coordinator(env, projectId).appendMissionEvent({
        projectId,
        missionId,
        type: 'mission.message_received',
        actor: { kind: 'operator', id: 'commander' },
        correlationId: body.correlationId ?? missionId,
        causationId: body.causationId ?? null,
        idempotencyKey: body.idempotencyKey,
        payload: { message: body.message }
      });
      return response(result.created ? 201 : 200, { ok: true, ...result });
    }

    if (parts.length === 6 && parts[3] === 'missions' && parts[5] === 'understanding' && request.method === 'POST') {
      assertRoleCredentialSeparation(env);
      requireSingleCredential(request, env.OPERATOR_API_TOKEN);
      const body = await readJson(request);
      const missionId = projectFromPath(parts[4]);
      const result = await coordinator(env, projectId).appendMissionEvent({
        projectId,
        missionId,
        type: 'mission.understanding_started',
        actor: { kind: 'operator', id: 'commander' },
        correlationId: body.correlationId ?? missionId,
        causationId: body.causationId ?? null,
        idempotencyKey: body.idempotencyKey,
        payload: {}
      });
      return response(result.created ? 201 : 200, { ok: true, ...result });
    }

    if (parts.length === 6 && parts[3] === 'missions' && parts[5] === 'plan' && request.method === 'POST') {
      assertRoleCredentialSeparation(env);
      requireSingleCredential(request, env.OPERATOR_API_TOKEN);
      const body = await readJson(request);
      const missionId = projectFromPath(parts[4]);
      const result = await coordinator(env, projectId).appendMissionEvent({
        projectId,
        missionId,
        type: 'mission.plan_committed',
        actor: { kind: 'operator', id: 'commander' },
        correlationId: body.correlationId ?? missionId,
        causationId: body.causationId ?? null,
        idempotencyKey: body.idempotencyKey,
        payload: { plan: body.plan, planDigest: body.planDigest ?? null }
      });
      return response(result.created ? 201 : 200, { ok: true, ...result });
    }

    if (parts.length === 6 && parts[3] === 'missions' && parts[5] === 'execution' && request.method === 'POST') {
      assertRoleCredentialSeparation(env);
      requireSingleCredential(request, env.OPERATOR_API_TOKEN);
      const body = await readJson(request);
      const missionId = projectFromPath(parts[4]);
      const result = await coordinator(env, projectId).appendMissionEvent({
        projectId,
        missionId,
        type: 'mission.execution_started',
        actor: { kind: 'operator', id: 'commander' },
        correlationId: body.correlationId ?? missionId,
        causationId: body.causationId ?? null,
        idempotencyKey: body.idempotencyKey,
        payload: { planDigest: body.planDigest }
      });
      return response(result.created ? 201 : 200, { ok: true, ...result });
    }

    if (parts.length === 6 && parts[3] === 'missions' &&
        ['tasks', 'progress'].includes(parts[5]) && request.method === 'GET') {
      const ownerProgressView = parts[5] === 'progress';
      if (ownerProgressView) {
        const access = await authorizeProjectPreview(request, projectId, env);
        if (access.response) return access.response;
      } else {
        assertRoleCredentialSeparation(env);
        requireSingleCredential(request, env.OPERATOR_API_TOKEN);
      }
      const missionId = projectFromPath(parts[4]);
      const project = coordinator(env, projectId);
      const query = { projectId, missionId };
      const mission = await project.getMission(query);
      if (!mission) return response(404, { ok: false, error: 'MISSION_NOT_FOUND' });
      if (!mission.compiledPlan || !/^[a-f0-9]{64}$/.test(mission.planDigest || '') ||
          mission.compiledPlan.planDigest !== mission.planDigest) {
        if (ownerProgressView) {
          return response(200, {
            ok: true, projectId, missionId, missionState: mission.state ?? 'unknown',
            progress: { status: 'plan_not_committed', reason: 'MISSION_PLAN_NOT_COMMITTED', requirements: [], summary: { verified: 0, total: 0 } }
          });
        }
        return response(409, { ok: false, error: 'MISSION_PLAN_NOT_COMMITTED' });
      }
      const taskStates = await project.getMissionTaskStates({
        projectId, missionId, planDigest: mission.planDigest
      });
      const readiness = deriveTaskReadiness(mission.compiledPlan, taskStates);
      const tasks = mission.compiledPlan.tasks.map(task => ({
        id: task.id,
        goal: task.goal,
        requirementIds: task.requirementIds ?? [],
        capability: task.capability,
        risk: task.risk,
        requiresApproval: task.requiresApproval,
        dependsOn: task.dependsOn
      }));
      const requirementCoverage = (mission.requirementContract?.objectives ?? []).map(objective => {
        const mappedTasks = tasks.filter(task => task.requirementIds.includes(objective.id));
        const mappedStates = mappedTasks.map(task => taskStates[task.id] ?? null);
        const reasons = [];
        if (mappedTasks.length === 0) reasons.push('NO_MISSION_TASK_MAPPED');
        for (let index = 0; index < mappedTasks.length; index += 1) {
          const state = mappedStates[index];
          const taskId = mappedTasks[index].id;
          if (!state) reasons.push('TASK_NOT_STARTED:' + taskId);
          else if (['failed', 'blocked', 'unknown', 'cancelled'].includes(state.status)) {
            reasons.push((state.reason || 'TASK_' + state.status.toUpperCase()) + ':' + taskId);
          } else if (state.status !== 'completed') reasons.push('TASK_NOT_COMPLETED:' + taskId);
          else if (state.verification?.status !== 'passed') {
            reasons.push((state.verification?.reason || 'INDEPENDENT_VERIFICATION_NOT_PASSED') + ':' + taskId);
          }
        }
        const blocked = mappedStates.some(state =>
          ['failed', 'blocked', 'unknown', 'cancelled'].includes(state?.status) ||
          ['failed', 'unknown'].includes(state?.verification?.status)
        );
        const allTasksIndependentlyVerified = mappedTasks.length > 0 && mappedStates.every(state =>
          state?.status === 'completed' && state.verification?.status === 'passed'
        );
        const status = mappedTasks.length === 0 ? 'not_planned'
          : blocked ? 'blocked'
          : allTasksIndependentlyVerified ? 'awaiting_evidence'
          : mappedStates.some(state => state?.status === 'running') ? 'in_progress'
          : mappedStates.some(state => state?.status === 'completed') ? 'partial'
          : 'planned';
        if (allTasksIndependentlyVerified) reasons.push('REQUIREMENT_EVIDENCE_NOT_EVALUATED');
        return {
          id: objective.id, sourceText: objective.sourceText, outcome: objective.outcome,
          importance: objective.importance, status, proofStatus: 'not_evaluated',
          taskIds: mappedTasks.map(task => task.id), reasons
        };
      });
      let requirementProof = {
        status: mission.requirementContract ? 'unavailable' : 'not_applicable',
        reason: mission.requirementContract ? 'REQUIREMENT_PROOF_NOT_EVALUATED' : 'REQUIREMENT_CONTRACT_NOT_REGISTERED'
      };
      if (mission.requirementContract) {
        try {
          if (typeof project.listMissionEvents !== 'function' || typeof project.listJournalEntries !== 'function') {
            throw new Error('REQUIREMENT_PROOF_JOURNAL_UNAVAILABLE');
          }
          const events = await project.listMissionEvents({ ...query, limit: 500 });
          if (!Array.isArray(events) || events.length >= 500) throw new Error('REQUIREMENT_PROOF_EVENT_HISTORY_INCOMPLETE');
          const runIds = [...new Set(events
            .filter(event => event?.type === 'mission.agent_run_started')
            .map(event => event?.payload?.runId)
            .filter(value => typeof value === 'string' && value.trim()))];
          if (runIds.length > 64) throw new Error('REQUIREMENT_PROOF_RUN_LIMIT_EXCEEDED');
          const journals = [];
          const journalStore = { list: prefix => project.listJournalEntries({ prefix }) };
          for (const runId of runIds) {
            const journal = new RunJournal({ runId, store: journalStore, projectId, missionId });
            await journal.hydrate();
            journals.push(journal);
          }
          const journalView = {
            entries: collectMissionEvidenceEntries(journals),
            verify: async () => {
              const results = await Promise.all(journals.map(journal => journal.verify()));
              return results.every(Boolean);
            }
          };
          const projection = await projectRequirementCoverage({
            contract: mission.requirementContract,
            compiledPlan: mission.compiledPlan,
            taskStates,
            journal: journalView
          });
          requirementProof = { status: 'evaluated', ...projection };
        } catch (error) {
          const reason = typeof error?.message === 'string' && /^[A-Z0-9_:-]{1,120}$/.test(error.message)
            ? error.message : 'REQUIREMENT_PROOF_EVALUATION_FAILED';
          requirementProof = { status: 'unavailable', reason };
        }
      }
      const proofByRequirement = new Map((requirementProof.requirements ?? []).map(row => [row.id, row]));
      const requirements = requirementCoverage.map(row => {
        const proof = proofByRequirement.get(row.id);
        return {
          ...row,
          proofStatus: proof?.status ?? 'not_evaluated',
          evidenceRefs: proof?.evidenceRefs ?? [],
          proofReasons: proof?.reasons ?? (requirementProof.status === 'unavailable' ? [requirementProof.reason] : [])
        };
      });
      const safeStates = Object.fromEntries(Object.entries(taskStates).map(([taskId, state]) => [taskId, {
        status: state.status,
        ...(typeof state.reason === 'string' ? { reason: state.reason } : {}),
        ...(state.verification ? { verification: { status: state.verification.status,
          ...(typeof state.verification.reason === 'string' ? { reason: state.verification.reason } : {}) } } : {}),
        ...(typeof state.resultDigest === 'string' ? { resultDigest: state.resultDigest } : {}),
        ...(typeof state.completedAt === 'string' ? { completedAt: state.completedAt } : {})
      }]));
      const execution = {
        ready: readiness.some(item => item.status === 'ready'),
        active: readiness.some(item => item.status === 'running'),
        verified: readiness.filter(item => item.status === 'verified').length,
        total: readiness.length
      };
      if (ownerProgressView) {
        const evidenceCurrent = await workspaceTaskEvidenceCurrent(project, taskStates);
        const proofSummary = requirementProof.status === 'evaluated'
          ? requirementProof.summary
          : null;
        return response(200, {
          ok: true, projectId, missionId, missionState: mission.state,
          progress: {
            status: requirementProof.status,
            ...(requirementProof.reason ? { reason: requirementProof.reason } : {}),
            ...(proofSummary ? { summary: proofSummary } : {}),
            requirements: requirements.map(row => ({
              id: row.id,
              outcome: row.outcome,
              importance: row.importance,
              status: !evidenceCurrent ? 'blocked' : row.proofStatus === 'verified' ? 'verified' : row.status,
              proofStatus: !evidenceCurrent ? 'failed' : row.proofStatus,
              reasons: !evidenceCurrent
                ? ['WORKSPACE_EVIDENCE_STALE']
                : row.proofReasons.length ? row.proofReasons : row.reasons
            })),
            execution: {
              active: execution.active,
              total: execution.total,
              completed: execution.verified
            }
          }
        });
      }
      return response(200, {
        ok: true, projectId, missionId, missionState: mission.state,
        planDigest: mission.planDigest, readiness, tasks, taskStates: safeStates,
        requirementContract: mission.requirementContract ?? null,
        requirements,
        requirementProof,
        execution
      });
    }

    if (parts.length === 5 && parts[3] === 'missions' && request.method === 'GET') {
      // Studio receives a project-scoped status projection only. The operator
      // endpoint below retains its independent credentials and recovery details.
      if (!request.headers.has('authorization') && /^[a-f0-9]{32}$/.test(projectId)) {
        const access = await authorizeProjectOrGrant(request, projectId, env, 'mission.read');
        if (access.response) return access.response;
        let missionId;
        try { missionId = decodeURIComponent(parts[4]); }
        catch { return response(400, { ok: false, error: 'CHAT_MISSION_ID_INVALID' }); }
        if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(missionId)) {
          return response(400, { ok: false, error: 'CHAT_MISSION_ID_INVALID' });
        }
        try {
          const mission = await access.project.getMission({ projectId, missionId });
          if (!mission || mission.projectId !== projectId || mission.missionId !== missionId) {
            return response(404, { ok: false, error: 'MISSION_NOT_FOUND' });
          }
          return response(200, { ok: true, mission: {
            projectId, missionId,
            state: typeof mission.state === 'string' ? mission.state.slice(0, 64) : 'unknown',
            updatedAt: typeof mission.updatedAt === 'string' ? mission.updatedAt.slice(0, 64) : null
          } });
        } catch { return response(503, { ok: false, error: 'MISSION_STATUS_UNAVAILABLE' }); }
      }
      assertRoleCredentialSeparation(env);
      requireSingleCredential(request, env.OPERATOR_API_TOKEN);
      const missionId = projectFromPath(parts[4]);
      const query = { projectId, missionId };
      const mission = await coordinator(env, projectId).getMission(query);
      if (!mission) return response(404, { ok: false, error: 'MISSION_NOT_FOUND' });
      const project = coordinator(env, projectId);
      const events = await project.listMissionEvents(query);
      const runnerJobs = await project.getMissionRecoverySnapshot({ missionId });
      const runnerRecovery = {
        status: 'available',
        total: runnerJobs.length,
        queued: runnerJobs.filter(job => job.state === 'queued').length,
        running: runnerJobs.filter(job => job.state === 'running').length,
        needsReconciliation: runnerJobs.filter(job => job.state === 'needs_reconciliation').length,
        pendingEvidence: runnerJobs.reduce((sum, job) => sum + job.pendingEvidence, 0),
        jobs: runnerJobs
      };
      return response(200, { ok: true, mission, events, runnerRecovery });
    }

    const workspaceSnapshotAction = /^\/v1\/projects\/[^/]+\/runner\/jobs\/([^/]+)\/workspace-snapshot$/.exec(url.pathname);
    if (workspaceSnapshotAction && request.method === 'POST') {
      const credentialMaps = assertRoleCredentialSeparation(env);
      rejectMismatchedStaticRunnerIdentity(request, credentialMaps);
      const project = coordinator(env, projectId);
      const runnerId = await requireRunnerCredential(request, project, credentialMaps, env);
      const jobId = jobFromPath(workspaceSnapshotAction[1]);
      const body = await readJson(request);
      const snapshot = await project.readWorkspaceExecutionSnapshotForRunner({ jobId, runnerId, leaseToken: body.leaseToken });
      return response(200, { ok: true, snapshot });
    }

    const runnerArtifactAction = /^\/v1\/projects\/[^/]+\/runner\/jobs\/([^/]+)\/artifact$/.exec(url.pathname);
    if (runnerArtifactAction && request.method === 'POST') {
      const credentialMaps = assertRoleCredentialSeparation(env);
      rejectMismatchedStaticRunnerIdentity(request, credentialMaps);
      const project = coordinator(env, projectId);
      const runnerId = await requireRunnerCredential(request, project, credentialMaps, env);
      const body = await readJson(request, 6 * 1024 * 1024);
      if (!Array.isArray(body.files) || body.files.length < 1 || body.files.length > 300) {
        return response(400, { ok: false, error: 'RUNNER_ARTIFACT_FILE_COUNT_INVALID' });
      }
      let totalEncodedBytes = 0;
      const files = body.files.map(file => {
        if (!file || typeof file.path !== 'string' || typeof file.contentType !== 'string' ||
            typeof file.contentBase64 !== 'string' || file.contentBase64.length > 350_000 ||
            !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(file.contentBase64)) {
          throw new Error('RUNNER_ARTIFACT_FILE_INVALID');
        }
        totalEncodedBytes += file.contentBase64.length;
        if (totalEncodedBytes > 5_600_000) throw new Error('RUNNER_ARTIFACT_TOTAL_SIZE_INVALID');
        const bytes = Buffer.from(file.contentBase64, 'base64');
        if (bytes.toString('base64') !== file.contentBase64) throw new Error('RUNNER_ARTIFACT_BASE64_INVALID');
        return { path: file.path, contentType: file.contentType, bytes: new Uint8Array(bytes) };
      });
      const deletedPaths = body.deletedPaths ?? [];
      if (!Array.isArray(deletedPaths) || deletedPaths.length > 300 ||
          deletedPaths.some(path => typeof path !== 'string')) throw new Error('RUNNER_ARTIFACT_DELETIONS_INVALID');
      const artifact = await project.putRunnerArtifact({
        jobId: jobFromPath(runnerArtifactAction[1]), runnerId,
        leaseToken: body.leaseToken, files, deletedPaths
      });
      return response(201, { ok: true, artifact: {
        artifactDigest: artifact.artifactDigest, fileCount: artifact.fileCount,
        size: artifact.size, manifest: artifact.manifest
      } });
    }

    const runnerAction = /^\/v1\/projects\/[^/]+\/runner\/jobs\/([^/]+)\/(heartbeat|result)$/.exec(url.pathname);
    if (runnerAction && request.method === 'POST') {
      const credentialMaps = assertRoleCredentialSeparation(env);
      rejectMismatchedStaticRunnerIdentity(request, credentialMaps);
      const project = coordinator(env, projectId);
      const runnerId = await requireRunnerCredential(request, project, credentialMaps, env);
      const jobId = jobFromPath(runnerAction[1]);
      const body = await readJson(request);
      if (runnerAction[2] === 'heartbeat') {
        return response(200, { ok: true, job: await project.heartbeat({
          jobId, runnerId, leaseToken: body.leaseToken
        }) });
      }
      return response(202, { ok: true, job: await project.submitResult({
        jobId, runnerId, leaseToken: body.leaseToken, result: body.result
      }) });
    }

    const verifierArtifactAction = /^\/v1\/projects\/[^/]+\/verifier\/jobs\/([^/]+)\/artifact$/.exec(url.pathname);
    if (verifierArtifactAction && request.method === 'GET') {
      const credentialMaps = assertRoleCredentialSeparation(env);
      const verifierId = requireMappedCredential(
        request, credentialMaps.verifiers, 'x-verifier-id', 'VERIFIER'
      );
      const artifact = await coordinator(env, projectId).getRunnerArtifactForVerifier({
        jobId: jobFromPath(verifierArtifactAction[1]), verifierId
      });
      return response(200, { ok: true, artifact: {
        artifactDigest: artifact.artifactDigest, manifest: artifact.manifest,
        files: artifact.files.map(file => ({
          path: file.path, contentType: file.contentType, size: file.size,
          sha256: file.sha256, contentBase64: Buffer.from(file.bytes).toString('base64')
        }))
      } });
    }

    const verifierAction = /^\/v1\/projects\/[^/]+\/verifier\/jobs\/([^/]+)\/(start|complete)$/.exec(url.pathname);
    if (verifierAction && request.method === 'POST') {
      const credentialMaps = assertRoleCredentialSeparation(env);
      const verifierId = requireMappedCredential(
        request, credentialMaps.verifiers, 'x-verifier-id', 'VERIFIER'
      );
      const jobId = jobFromPath(verifierAction[1]);
      const body = await readJson(request);
      if (verifierAction[2] === 'start') {
        return response(200, { ok: true, job: await coordinator(env, projectId).beginVerification({
          jobId, verifierId
        }) });
      }
      return response(200, { ok: true, job: await coordinator(env, projectId).completeVerification({
        jobId, verifierId, status: body.status,
        evaluatorSha256: body.evaluatorSha256,
        evidenceDigest: body.evidenceDigest, artifactDigest: body.artifactDigest,
        attestation: body.attestation
      }) });
    }

    if (parts.length === 5 && parts[3] === 'jobs' && request.method === 'GET') {
      assertRoleCredentialSeparation(env);
      requireSingleCredential(request, env.OPERATOR_API_TOKEN);
      const jobId = jobFromPath(parts[4]);
      const job = await coordinator(env, projectId).getJob(jobId);
      return job ? response(200, { ok: true, job }) : response(404, { ok: false, error: 'RUNNER_JOB_NOT_FOUND' });
    }

    return response(404, { ok: false, error: 'NOT_FOUND' });
  } catch (error) {
    return errorResponse(error);
  }
}
