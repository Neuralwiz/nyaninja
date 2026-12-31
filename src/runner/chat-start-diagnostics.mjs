import { chatStartDiagnosticStage } from '../core/durable-object-chat-start-diagnostic-store.mjs';
import { delegatedAgentGrantFromRequest } from './delegated-agent-grant-store.mjs';
import { resolveWorkspaceProjectKey } from './owner-workspace-http.mjs';
import { coordinator, readJson } from './repair-control-http.mjs';
import { CHAT_BODY_LIMIT } from './chat-http-handler.mjs';

const PROJECT_ID = /^[a-f0-9]{32}$/;
const PROJECT_KEY = /^[a-f0-9]{64}$/;
const ERROR_CODE = /^[A-Z0-9_:-]{1,120}$/;

function versionFields(env) {
  const version = env?.CF_VERSION_METADATA;
  return {
    versionId: typeof version?.id === 'string' ? version.id : null,
    versionTag: typeof version?.tag === 'string' ? version.tag : null
  };
}

async function ownerProjectKey(request, env, projectId) {
  if (delegatedAgentGrantFromRequest(request) || request.headers.get('x-nyaninja-agent-grant')) return null;
  const headerKey = request.headers.get('x-nyaninja-project-key');
  if (typeof headerKey === 'string' && PROJECT_KEY.test(headerKey)) return headerKey;
  return resolveWorkspaceProjectKey(request, env, projectId);
}

export async function recordOwnerChatStartFailure(request, env, result, thrown = null) {
  if (!result || result.ok || typeof env?.REPAIR_COORDINATOR?.getByName !== 'function') return;
  let body = null;
  try {
    const readable = typeof request?.clone === 'function' ? request.clone() : request;
    body = await readJson(readable, CHAT_BODY_LIMIT);
  } catch { return; }
  const projectId = typeof body?.projectId === 'string' && PROJECT_ID.test(body.projectId) ? body.projectId : null;
  if (!projectId) return;
  const projectKey = await ownerProjectKey(request, env, projectId);
  if (!projectKey) return;
  let detail = null;
  try { detail = await result.clone().json(); } catch { detail = null; }
  const error = typeof detail?.error === 'string' && ERROR_CODE.test(detail.error)
    ? detail.error
    : 'CHAT_START_FAILED';
  const hosted = typeof env.CHAT_RUN_HOST?.getByName === 'function';
  try {
    const project = coordinator(env, projectId);
    if (typeof project.matchesProjectAccess !== 'function' || typeof project.recordChatStartDiagnostic !== 'function') return;
    const access = await project.matchesProjectAccess({ projectId, projectKey });
    if (!access?.authorized) return;
    await project.recordChatStartDiagnostic({
      projectId,
      missionId: typeof body.missionId === 'string' ? body.missionId : null,
      error,
      stage: chatStartDiagnosticStage(error, { hosted }),
      status: result.status,
      authorizeMissionCostUsd: body.authorizeMissionCostUsd != null,
      errorName: typeof thrown?.name === 'string' ? thrown.name : 'Response',
      ...versionFields(env)
    });
  } catch {
    // Diagnostics must never change the chat response.
  }
}
