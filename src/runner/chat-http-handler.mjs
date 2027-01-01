import { explorationStatusLabel } from '../adapters/game/artifact-exploration.mjs';
import { toolOutcomeTone, toolOutputScreenshot } from '../adapters/browser/index.mjs';
import { chatFailureMessage } from '../core/chat-experience.mjs';
import { sanitizeOwnerFacingAnswer } from '../core/construction-finish-guard.mjs';
import { MISSION_OUTCOME_VERIFICATION_SCHEMA, composeMissionOutcomeVerification, findDeliveredResultDigest } from '../core/mission-outcome-verification.mjs';
import { normalizeOwnerContinuation, publicOwnerDecision } from '../core/owner-decision.mjs';
import { buildArtifactStreamEvents, buildPlayableArtifactEvent } from './artifact-browser-contract.mjs';
import { projectChatAgentActivityFromEvent } from './chat-activity-projection.mjs';
import { chatEvent, chatSseResponse, validChatImage, validHistoryContent } from './chat-http-contract.mjs';
import { searchCandidatesFromReceipts, sourcesReadFromReceipts, swedishToolLabel } from './chat-policy.mjs';
import { delegatedAgentGrantFromRequest } from './delegated-agent-grant-store.mjs';
import { playtestStatusLabel } from './game-proof-integration.mjs';
import { resolveWorkspaceProjectKey } from './owner-workspace-http.mjs';
import { projectAccessCookieHeader } from './project-access.mjs';
import { coordinator, errorResponse, readJson, response } from './repair-control-http.mjs';

const chatRate = new Map();
let activeChatRequests = 0;
export const CHAT_BODY_LIMIT = 4 * 1024 * 1024;

let runChat = null;
let accruedRunCostUsd = null;
let assetFailureText = {};
let isUserProjectWorkspacePath = () => false;

export function chatModelConfigured(env) {
  if (env.MODEL_PROVIDER === 'ollama') return typeof env.OLLAMA_BASE_URL === 'string' && (env.OLLAMA_BASE_URL.startsWith('http://') || env.OLLAMA_BASE_URL.startsWith('https://'));
  return typeof env.XAI_API_KEY === 'string' && env.XAI_API_KEY.trim().length > 0;
}

/**
 * Owner-facing delivery text for a finished chat turn. Live SSE and the
 * persisted Mission response must use this same string so Studio restore
 * cannot invent a different outcome.
 */
export function composeChatDeliveryAnswer(result, { requestUrl = null, projectId = null } = {}) {
  if (result?.integrationBlocker?.provider === 'github') {
    return 'GitHub-anslutningen kan inte startas eftersom serverns OAuth- eller krypteringskonfiguration saknas eller är otillgänglig (' +
      String(result.integrationBlocker.reason || 'GITHUB_INTEGRATION_NOT_CONFIGURED') +
      '). Det här är ett serverkonfigurationsproblem, inte något som löses genom att du loggar in igen. Inga privata GitHub-åtgärder har utförts.';
  }
  if (result?.connectionHandoff?.provider === 'github') {
    const connectionUrl = new URL('/connections.html', requestUrl || 'https://nyaninja.internal');
    if (typeof projectId === 'string' && projectId) connectionUrl.searchParams.set('projectId', projectId);
    const action = result.connectionHandoff.action;
    const explanation = action === 'reconnect' ? 'GitHub-sessionen har gått ut eller kan inte längre verifieras.'
      : action === 'connect' ? 'NyaNinja saknar en GitHub-anslutning för det här projektet.'
      : action === 'select_account' ? 'Flera GitHub-konton är anslutna. Välj rätt konto i anslutningsvyn.'
      : action === 'grant_repository' ? 'GitHub-kontot är känt, men installationen har inte fått åtkomst till det aktuella repot.'
      : 'GitHub-identiteten saknar den behörighet som krävs för åtgärden.';
    return explanation + ' Jag har stoppat den privata GitHub-åtgärden utan att försöka kringgå behörigheten. [Öppna GitHub-anslutningar](' +
      connectionUrl.toString() + '). Anslut kontot eller justera repository-åtkomsten där. Gå sedan tillbaka hit och välj **Gör om** på ditt ursprungliga meddelande. Då startar en ny kontrollerad körning; inget osäkert kommando återanvänds.';
  }
  let answer;
  if (result?.status === 'completed' || result?.status === 'completed_with_caveat') {
    answer = typeof result.answer === 'string' ? result.answer : '';
  } else if (result?.status === 'awaiting_approval') {
    answer = typeof result.answer === 'string' ? result.answer : 'Det här verktyget kräver ägarens godkännande innan det får köras.';
  } else if (result?.status === 'awaiting_input') {
    answer = typeof result.answer === 'string' ? result.answer : 'Jag behöver ditt val innan jag fortsätter. Välj i kortet, så tar jag vid i samma uppdrag.';
  } else if (['ZERO_CREDITS', 'XAI_CREDITS_EXHAUSTED'].includes(result?.reason)) {
    answer = typeof result.answer === 'string' && result.answer.trim()
      ? result.answer
      : 'Jag pausade innan ett betalt modellanrop, eftersom xAI-krediterna är slut. Det som redan gjorts finns kvar. Fortsätt samma uppdrag när krediterna är återställda.';
  } else if (result?.reason === 'COST_CEILING_EXCEEDED') {
    answer = 'Jag pausade innan nästa modellsteg, eftersom det inte rymdes i den återstående budgeten. Det som redan gjorts finns kvar.';
    const remaining = result.budgetDetails?.remainingMicroUsd ?? result.missionBudget?.remainingMicroUsd;
    const requested = result.budgetDetails?.requestedMicroUsd;
    const spent = result.missionBudget?.spentMicroUsd;
    const reserved = result.missionBudget?.reservedMicroUsd;
    if (Number.isSafeInteger(spent) && spent >= 0) answer += '\n\nFaktiskt bokförd kostnad: ' + (spent / 1e6).toFixed(4) + ' USD.';
    if (Number.isSafeInteger(reserved) && reserved >= 0) answer += ' Aktiv reservation: ' + (reserved / 1e6).toFixed(4) + ' USD.';
    if (Number.isSafeInteger(remaining) && remaining >= 0 && Number.isSafeInteger(requested) && requested >= 0) {
      answer += '\nÅterstående tillgänglig budget: ' + (remaining / 1e6).toFixed(4) + ' USD. Nästa reservation: ' + (requested / 1e6).toFixed(4) + ' USD.';
    }
    if (Number.isSafeInteger(remaining) && remaining >= 0 && Number.isSafeInteger(requested) && requested > remaining) {
      const gap = requested - remaining;
      answer += '\nDet saknades ' + (gap / 1e6).toFixed(gap < 100 ? 6 : 4) + ' USD för just den reservationen.';
      answer += '\n\nSamma steg kan pausas igen om underlaget och budgeten är oförändrade. Fortsätt i samma uppdrag med ett mindre delmål eller när det finns mer utrymme i budgeten.';
    } else {
      answer += '\n\nFortsätt samma uppdrag om du vill återuppta arbetet.';
    }
    answer += ' En reservation är inte samma sak som redan förbrukad kostnad.';
  } else if (result?.reason === 'SOURCE_NOT_READ') {
    answer = typeof result.answer === 'string' && result.answer.trim()
      ? result.answer
      : 'Källan lästes inte. Resultatet är ofullständigt och räknas inte som klart.';
  } else if (result?.reason === 'MODEL_TIMEOUT' && result.checkpointSaved === true) {
    answer = 'Modellen hann inte svara inom tidsgränsen. Jag har sparat uppdragsplanen och arbetsläget. Skriv fortsätt i samma uppdrag för att återuppta arbetet. Inga obekräftade åtgärder rapporteras som utförda.';
  } else if (result?.reason === 'RUN_TIME_BUDGET') {
    const read = sourcesReadFromReceipts(result.receipts);
    answer = read.length
      ? 'Jag hann läsa ' + read.length + ' webbkällor innan körtiden tog slut.'
      : 'Körtiden tog slut innan jag kunde slutföra uppdraget.';
    answer += '\n\nAnalysen är inte färdig.';
  } else if (typeof result?.answer === 'string' && result.answer.trim()) {
    answer = sanitizeOwnerFacingAnswer(result.answer, {
      status: result.status,
      reason: result.reason,
      goal: result.goal ?? result.ownerGoal ?? '',
      receipts: result.receipts ?? []
    });
  } else {
    answer = 'Agentkörningen stoppades säkert (' + String(result?.reason || result?.status || 'unknown') + '). Inga obekräftade åtgärder rapporteras som utförda.';
  }
  if (['COST_CEILING_EXCEEDED', 'ZERO_CREDITS', 'XAI_CREDITS_EXHAUSTED', 'RUN_TIME_BUDGET'].includes(result?.reason)) {
    const read = sourcesReadFromReceipts(result.receipts);
    const readUrls = new Set(read.map(source => source.url));
    const candidates = searchCandidatesFromReceipts(result.receipts).filter(source => !readUrls.has(source.url));
    if (read.length) {
      answer += '\n\n**Lästa källor:**\n' + read.slice(0, 8).map(source =>
        '- ' + source.url).join('\n');
    }
    const excerpts = Array.isArray(result?.partialEvidence) ? result.partialEvidence : [];
    if (excerpts.length) {
      answer += '\n\n**Ofullständiga utdrag från redan lästa sidor:**\n' + excerpts.slice(0, 4).map(item => {
        const title = typeof item?.title === 'string' && item.title.trim() ? item.title.trim() + ' · ' : '';
        const excerpt = typeof item?.excerpt === 'string' ? item.excerpt.trim() : '';
        const url = typeof item?.url === 'string' ? item.url : '';
        if (!excerpt || !url) return null;
        return '- ' + title + url + '\n  ' + excerpt + (item.truncated === true ? ' …' : '');
      }).filter(Boolean).join('\n');
    }
    if (candidates.length) {
      answer += '\n\n**Sökkandidater som inte lästes eller verifierades:**\n' + candidates.slice(0, 8).map(source =>
        '- ' + source.url).join('\n');
    }
    if (read.length || candidates.length || excerpts.length) {
      answer += '\n\nDet här är ett ofullständigt underlag från redan utförda steg. Utdragen är citerade sidtexter, inte en färdig analys. Ingen ny betald sökning eller modellrunda kördes efter budgetstoppet.';
    }
  }
  return answer;
}

async function handleXaiChat(request, env, { hostedRun = false, hostedRunEpoch = null, hostDeadlineAt = null, hostedRunRecoveryProof = null, missionContinuation = null } = {}) {
  if (typeof runChat !== 'function' || typeof accruedRunCostUsd !== 'function') {
    throw new Error('CHAT_HTTP_HANDLER_UNBOUND');
  }
  if (request.method !== 'POST') return response(405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return response(403, { ok: false, error: 'CHAT_ORIGIN_REJECTED' });
  if (!chatModelConfigured(env)) return response(503, { ok: false, error: env.MODEL_PROVIDER === 'ollama' ? 'OLLAMA_BASE_URL_NOT_CONFIGURED' : 'XAI_API_KEY_NOT_CONFIGURED' });
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const now = Date.now(), prior = chatRate.get(ip);
  if (prior && now - prior.startedAt < 60_000 && prior.count >= 6) return response(429, { ok: false, error: 'CHAT_RATE_LIMITED' });
  if (activeChatRequests >= 2) return response(429, { ok: false, error: 'CHAT_BUSY' });
  let body;
  try { body = await readJson(request, CHAT_BODY_LIMIT); }
  catch (error) { return errorResponse(error); }
  if (body.projectId != null && (typeof body.projectId !== 'string' || !/^[a-f0-9]{32}$/.test(body.projectId))) return response(400, { ok: false, error: 'CHAT_PROJECT_ID_INVALID' });
  if (missionContinuation != null && (
    missionContinuation.schema !== 'nyaninja/mission-chat-continuation/v1' ||
    missionContinuation.projectId !== body.projectId || missionContinuation.missionId !== body.missionId ||
    typeof missionContinuation.claimId !== 'string' ||
    body.clientMessageId !== 'mission-continuation-' + missionContinuation.claimId
  )) return response(403, { ok: false, error: 'MISSION_CONTINUATION_GRANT_INVALID' });
  const headerKey = request.headers.get('x-nyaninja-project-key');
  if (headerKey != null && !/^[a-f0-9]{64}$/.test(headerKey)) return response(400, { ok: false, error: 'CHAT_PROJECT_KEY_INVALID' });
  const rawGrant = request.headers.get('x-nyaninja-agent-grant');
  if (rawGrant != null && !/^[a-f0-9]{64}$/.test(rawGrant)) return response(400, { ok: false, error: 'DELEGATED_AGENT_GRANT_INVALID' });
  const grantToken = delegatedAgentGrantFromRequest(request);
  const delegationDepth = request.headers.get('x-nyaninja-delegation-depth') ?? body.delegationDepth ?? null;
  if (delegationDepth != null && String(delegationDepth) !== '1') {
    return response(403, { ok: false, error: 'DELEGATION_DEPTH_EXCEEDED' });
  }
  let executionKey = headerKey ?? (body.projectId != null && !grantToken ? await resolveWorkspaceProjectKey(request, env, body.projectId) : null);
  let agentGrant = null;
  let providedExecutionNamespaceId = null;
  if (body.projectId != null) {
    if (env.RECEIPT_SIGNING_KEY_CONFIGURED !== true || typeof env.REPAIR_COORDINATOR?.getByName !== 'function') {
      return response(503, { ok: false, error: 'PROJECT_ACCESS_STORE_UNAVAILABLE' });
    }
    try {
      if (grantToken) {
        if (body.ownerContinuation != null) return response(403, { ok: false, error: 'DELEGATED_AGENT_OWNER_ACTION_DENIED' });
        const access = await coordinator(env, body.projectId).authorizeDelegatedAgentGrant({
          projectId: body.projectId, grantToken, scope: 'chat', depth: 1
        });
        if (!access?.authorized) return response(403, { ok: false, error: access?.reason || 'DELEGATED_AGENT_GRANT_DENIED' });
        providedExecutionNamespaceId = await coordinator(env, body.projectId).getProjectExecutionNamespaceId({ projectId: body.projectId });
        if (!providedExecutionNamespaceId) return response(403, { ok: false, error: 'PROJECT_ACCESS_DENIED' });
        agentGrant = access.grant;
        executionKey = null;
      } else if (hostedRun === true && missionContinuation != null &&
          missionContinuation.projectId === body.projectId &&
          missionContinuation.missionId === body.missionId) {
        // The host already consumed the one-time continuation grant. Reconnect to
        // the stored execution namespace without retaining or replaying the owner key.
        providedExecutionNamespaceId = await coordinator(env, body.projectId).getProjectExecutionNamespaceId({
          projectId: body.projectId
        });
        if (!providedExecutionNamespaceId) return response(403, { ok: false, error: 'PROJECT_ACCESS_DENIED' });
        executionKey = null;
      } else {
        if (!executionKey) return response(401, { ok: false, error: 'PROJECT_ACCESS_KEY_REQUIRED' });
        const access = await coordinator(env, body.projectId).authorizeProjectAccess({ projectId: body.projectId, projectKey: executionKey });
        if (!access?.authorized) return response(403, { ok: false, error: 'PROJECT_ACCESS_DENIED' });
      }
    } catch {
      return response(503, { ok: false, error: 'PROJECT_ACCESS_STORE_UNAVAILABLE' });
    }
  }
  if (body.missionId != null && (typeof body.missionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(body.missionId))) return response(400, { ok: false, error: 'CHAT_MISSION_ID_INVALID' });
  if (body.clientMessageId != null && (typeof body.clientMessageId !== 'string' || !/^[A-Za-z0-9_-]{16,80}$/.test(body.clientMessageId))) return response(400, { ok: false, error: 'CHAT_CLIENT_MESSAGE_ID_INVALID' });
  if (body.maxMissionCostUsd != null && (!Number.isFinite(body.maxMissionCostUsd) || body.maxMissionCostUsd < 0.01 || body.maxMissionCostUsd > 1000)) {
    return response(400, { ok: false, error: 'CHAT_MISSION_COST_CAP_INVALID' });
  }
  if (body.authorizeMissionCostUsd != null && (!Number.isFinite(body.authorizeMissionCostUsd) || body.authorizeMissionCostUsd < 0.01 || body.authorizeMissionCostUsd > 5)) {
    return response(400, { ok: false, error: 'CHAT_MISSION_COST_AUTHORIZE_INVALID' });
  }
  if (typeof body.message !== 'string' || body.message.length > 4000 || (!body.message.trim() && (!Array.isArray(body.images) || body.images.length === 0))) {
    return response(400, { ok: false, error: 'CHAT_MESSAGE_INVALID' });
  }
  const history = Array.isArray(body.history) ? body.history.slice(-8) : [];
  if (history.length > 8 || history.some(item =>
    !item || !['user', 'assistant'].includes(item.role) || !validHistoryContent(item.content)
  )) return response(400, { ok: false, error: 'CHAT_HISTORY_INVALID' });
  const images = Array.isArray(body.images) ? body.images : [];
  if (images.length > 1 || images.some(image => !validChatImage(image))) return response(400, { ok: false, error: 'CHAT_IMAGES_INVALID' });
  if (body.webSearch != null && typeof body.webSearch !== 'boolean') return response(400, { ok: false, error: 'CHAT_WEB_SEARCH_INVALID' });
  if (body.ownerContinuation != null) {
    try { body.ownerContinuation = normalizeOwnerContinuation(body.ownerContinuation); }
    catch { return response(400, { ok: false, error: 'OWNER_CONTINUATION_INVALID' }); }
    if (!body.ownerContinuation) return response(400, { ok: false, error: 'OWNER_CONTINUATION_INVALID' });
  }
  // Every model call (chat, tools, search, image generation) runs inside this handler.
  // It requires either a new owner-authored Mission message or a consumed, exact-bound
  // continuation capability. Loading, viewing, reconnecting or arbitrary client data cannot qualify.
  if (body.projectId == null || body.missionId == null || (body.clientMessageId == null && !missionContinuation)) {
    return response(400, { ok: false, error: 'MODEL_CALL_REQUIRES_USER_MISSION', message: 'Modellanrop kräver ett meddelande du själv skickat i ett uppdrag.' });
  }
  if (body.maxMissionCostUsd != null) {
    // Lowering a Mission budget is durable, so only the owner's project key may do it.
    if (agentGrant || grantToken || missionContinuation != null || !executionKey) return response(403, { ok: false, error: 'CHAT_MISSION_COST_CAP_OWNER_REQUIRED' });
    const capMicroUsd = Math.floor(body.maxMissionCostUsd * 1_000_000);
    try {
      const capped = await coordinator(env, body.projectId).capMissionModelCostBudget({ missionId: body.missionId, capMicroUsd });
      if (!Number.isSafeInteger(capped?.budgetMicroUsd) || capped.budgetMicroUsd > capMicroUsd) throw new Error('CHAT_MISSION_COST_CAP_UNENFORCED');
    } catch {
      return response(503, { ok: false, error: 'CHAT_MISSION_COST_CAP_UNAVAILABLE' });
    }
  }
  if (body.authorizeMissionCostUsd != null) {
    // Raising a new Mission ceiling is durable and owner-only. Continuation, grants and workers cannot do it.
    if (agentGrant || grantToken || missionContinuation != null || body.ownerContinuation != null || !executionKey) {
      return response(403, { ok: false, error: 'CHAT_MISSION_COST_AUTHORIZE_OWNER_REQUIRED' });
    }
    const authorizedMicroUsd = Math.round(body.authorizeMissionCostUsd * 1_000_000);
    if (!Number.isSafeInteger(authorizedMicroUsd) || authorizedMicroUsd < 10_000 || authorizedMicroUsd > 5_000_000) {
      return response(400, { ok: false, error: 'CHAT_MISSION_COST_AUTHORIZE_INVALID' });
    }
    try {
      const authorized = await coordinator(env, body.projectId).authorizeMissionModelCostBudget({
        missionId: body.missionId, projectId: body.projectId, authorizedMicroUsd, actor: 'owner'
      });
      if (authorized?.authorized !== true) {
        const reason = typeof authorized?.reason === 'string' ? authorized.reason : 'CHAT_MISSION_COST_AUTHORIZE_UNAVAILABLE';
        const conflict = [
          'MISSION_COST_AUTHORIZE_AFTER_SPEND', 'MISSION_COST_AUTHORIZE_CAPPED',
          'MISSION_COST_AUTHORIZE_LOCKED', 'MISSION_COST_AUTHORIZE_PROJECT_MISMATCH',
          'MISSION_COST_AUTHORIZE_BELOW_CURRENT', 'MISSION_COST_AUTHORIZE_MAX_EXCEEDED'
        ].includes(reason);
        return response(conflict ? 409 : 503, { ok: false, error: reason });
      }
      let budget = authorized.budget;
      if (budget?.authorizedBudgetMicroUsd !== authorizedMicroUsd ||
          !Number.isSafeInteger(budget?.budgetMicroUsd) ||
          budget.budgetMicroUsd > authorizedMicroUsd) {
        budget = await coordinator(env, body.projectId).getMissionModelCostBudget({ missionId: body.missionId });
      }
      if (budget?.authorizedBudgetMicroUsd !== authorizedMicroUsd ||
          !Number.isSafeInteger(budget?.budgetMicroUsd) ||
          budget.budgetMicroUsd > authorizedMicroUsd) {
        throw new Error('CHAT_MISSION_COST_AUTHORIZE_UNENFORCED');
      }
    } catch (error) {
      const message = String(error?.message ?? '');
      if (message === 'MISSION_COST_AUTHORIZE_INVALID' || message === 'MISSION_COST_MISSION_ID_INVALID') {
        return response(400, { ok: false, error: 'CHAT_MISSION_COST_AUTHORIZE_INVALID' });
      }
      if ([
        'MISSION_COST_AUTHORIZE_AFTER_SPEND', 'MISSION_COST_AUTHORIZE_CAPPED',
        'MISSION_COST_AUTHORIZE_LOCKED', 'MISSION_COST_AUTHORIZE_PROJECT_MISMATCH',
        'MISSION_COST_AUTHORIZE_BELOW_CURRENT', 'MISSION_COST_AUTHORIZE_MAX_EXCEEDED'
      ].includes(message)) {
        return response(409, { ok: false, error: message });
      }
      return response(503, { ok: false, error: 'CHAT_MISSION_COST_AUTHORIZE_UNAVAILABLE' });
    }
  }
  chatRate.set(ip, prior && now - prior.startedAt < 60_000
    ? { startedAt: prior.startedAt, count: prior.count + 1 } : { startedAt: now, count: 1 });
  if (chatRate.size > 1000) for (const [key, value] of chatRate) if (now - value.startedAt > 60_000) chatRate.delete(key);
  activeChatRequests++;
  const runController = new AbortController();
  const abortRun = () => runController.abort();
  if (request.signal.aborted) abortRun();
  else request.signal.addEventListener('abort', abortRun, { once: true });
  const stream = new ReadableStream({
    async start(controllerStream) {
      const sources = [];
      let closed = false;
      let eventSequence = 0;
      const deliver = (type, data) => {
        if (closed) return;
        const seq = ++eventSequence;
        chatEvent(controllerStream, type, {
          ...data,
          seq,
          occurredAt: new Date().toISOString()
        }, seq);
      };
      const send = (type, data) => {
        if (closed) return;
        try {
          deliver(type, data);
          if (type === 'status' && typeof data?.label === 'string') {
            const details = {};
            for (const key of ['phase','step','attempt','maxRetries','nextAttempt','fileCount','missionCount','messageCount','memoryBackfill','revision','path','version','exitCode','toolName','subject','toolPurpose','provider','model','errorCode','diagnostic','candidateId','candidateCount','selectedCandidateId','status','rtpBp','hitRateBp','featureEvery','volatility','maxWinX','buyCost','title','kind']) {
              const value = data[key];
              if (typeof value === 'string') details[key] = value.slice(0, key === 'diagnostic' ? 320 : 240);
              else if (Number.isSafeInteger(value)) details[key] = value;
            }
            deliver('activity', {
              kind: String(data.phase || 'status').slice(0, 80),
              tone: ['success','warning','error'].includes(data.tone) ? data.tone : 'working',
              label: data.label.slice(0, 220),
              details
            });
          }
        } catch { closed = true; }
      };
      const heartbeat = setInterval(() => send('heartbeat', { alive: true }), 15_000);
      let deltaChars = 0, lastDeltaStep = null;
      const streamedOwnerDecisions = new Set();
      try {
        send('status', { phase: 'agent_start', label: 'NyaNinja startar agentkörningen' });
        const result = await runChat({
          body, images, webSearch: body.webSearch === true, env, ip, hostedRun, hostedRunEpoch, hostDeadlineAt, hostedRunRecoveryProof, missionContinuation,
          signal: runController.signal,
          executionKey,
          executionNamespaceId: providedExecutionNamespaceId,
          agentGrant,
          requestUrl: request.url,
          emit: event => {
            if (event.type === 'project.memory_loaded') send('status', {
              phase: 'project_memory', tone: event.backfillComplete === false ? 'warning' : 'success',
              label: 'Projektminne laddat · ' + (event.missionCount || 0) + ' tidigare sessioner · ' +
                (event.messageCount || 0) + ' meddelanden' +
                (event.backfillComplete === false ? ' · historikindex fylls fortfarande på' : ''),
              missionCount: event.missionCount, messageCount: event.messageCount,
              memoryBackfill: event.backfillComplete === false ? 'incomplete' : 'complete',
              revision: event.revision, fileCount: event.fileCount
            });
            else if (event.type === 'project.memory_updated') send('status', {
              phase: 'memory_updated', tone: 'success', action: event.action, kind: event.kind,
              label: event.action === 'forget' ? 'Glömde en minnesanteckning' : event.action === 'resolve' ? 'Markerade en öppen fråga som löst' : 'Sparade i projektminnet'
            });
            else if (event.type === 'project.memory_unavailable') send('status', {
              phase: 'project_memory', tone: 'warning',
              label: 'Tidigare projektminne kunde inte hämtas · fortsätter med det som finns sparat'
            });
            else if (event.type === 'agent.model_started') send('status', {
              phase: 'model_started', tone: 'working',
              label: 'Förbereder relevant kontext',
              step: event.step, provider: event.provider, model: event.model
            });
            else if (event.type === 'agent.model_progress') send('status', {
              phase: 'model_progress', tone: 'working',
              contextPreparationMs: event.contextPreparationMs ?? null, requestFootprint: event.requestFootprint ?? null,
              label: event.phase === 'context_ready' ? 'Kontext klar · förbereder modellanslutning' : event.phase === 'provider_dispatched' ? 'Modellanrop skickat · väntar på respons' : event.phase === 'provider_headers' ? 'Modellanslutning etablerad' : event.phase === 'context_pressure_reduction' ? 'Minskar kontexten för nästa anrop' : event.phase === 'budget_economy_fallback' ? 'Anpassar modellvalet till återstående budget' : event.phase === 'web_search' ? 'Söker och bearbetar webbkällor' : event.phase === 'reasoning' ? 'Analyserar och väger information' : 'Bearbetar nästa steg'
            });
            else if (event.type === 'agent.model_output_progress') send('status', {
              phase: 'model_output_progress', tone: 'working',
              label: 'Formulerar ett svar'
            });
            else if (event.type === 'agent.model_completed') send('status', {
              phase: 'model_completed', tone: 'working',
              label: event.responseKind === 'tool_calls'
                ? 'Nästa steg: ' + (Array.isArray(event.toolNames) && event.toolNames.length ? [...new Set(event.toolNames.map(swedishToolLabel))].join(' · ') : 'verktygssteg')
                : 'Kontrollerar resultatet',
              step: event.step, toolName: Array.isArray(event.toolNames) ? event.toolNames.join(', ') : null,
              telemetry: event.telemetry ?? null, runCostUsd: Number.isFinite(event.runCostUsd) ? event.runCostUsd : null
            });
            else if (event.type === 'agent.answer_repair_started') send('status', {
              phase: 'answer_repair_started', tone: 'warning',
              label: 'Kontrollerar att svaret stämmer med utförda åtgärder',
              violations: (Array.isArray(event.violations) ? event.violations : []).map(String).filter(value => /^[A-Z0-9_]{1,60}(?::[A-Za-zÅÄÖåäö]{1,20})?$/.test(value)).slice(0, 8)
            });
            else if (event.type === 'agent.answer_repair_completed') send('status', {
              phase: 'answer_repair_completed', tone: 'success',
              label: 'Svarskontrollen är klar',
              telemetry: event.telemetry ?? null
            });
            else if (event.type === 'agent.answer_repair_unavailable') send('status', {
              phase: 'answer_repair_unavailable', tone: 'warning',
              label: 'Svarskontrollen kunde inte slutföras · använder säker återkoppling',
              errorCode: event.reason, costStatus: event.costStatus ?? 'unknown'
            });
            else if (event.type === 'agent.model_retry') {
              send('reset', { reason: event.reason });
              const retryLabel = event.reason === 'MODEL_TIMEOUT' ? 'Grok tog för lång tid · försöker igen'
                : event.reason === 'XAI_RATE_LIMITED' ? 'Grok är tillfälligt belastad · försöker igen'
                : 'Tillfälligt avbrott i modellanslutningen · försöker igen';
              send('status', { phase: 'model_retry', tone: 'warning', label: retryLabel + ' · tidigare anrop kan ha debiterats · försök ' + event.attempt + '/' + event.maxRetries, attempt: event.attempt, maxRetries: event.maxRetries, priorAttemptCost: 'unknown' });
            }
            else if (event.type === 'agent.run_budget_exhausted') send('status', {
              phase: 'run_budget_exhausted', tone: 'warning',
              reason: event.reason ?? 'RUN_TIME_BUDGET',
              label: event.reason === 'COST_CEILING_EXCEEDED'
                ? 'Pausad · kostnadsgränsen nådd'
                : ['ZERO_CREDITS', 'XAI_CREDITS_EXHAUSTED'].includes(event.reason)
                  ? 'Pausad · xAI-krediterna är slut'
                  : 'Körningens tidsbudget är slut · återstående arbete är inte verifierat'
            });
            else if (event.type === 'agent.model_failed') send('status', {
              phase: 'model_failed', tone: 'error',
              label: event.reason === 'MODEL_TIMEOUT' ? 'Grok hann inte svara inom tidsgränsen'
                : event.reason === 'XAI_RATE_LIMITED' ? 'Grok är tillfälligt överbelastad'
                : event.reason === 'XAI_CREDITS_EXHAUSTED' ? 'xAI-krediterna är slut eller utgiftsgränsen är nådd'
                : 'AI-motorn kunde inte slutföra förfrågan',
              reason: event.reason ?? null, providerStatus: event.providerStatus ?? null, providerMessage: event.providerMessage ?? null
            });
            else if (event.type === 'agent.cancelled') send('status', { phase: 'cancelled', tone: 'error', label: 'Körningen avbröts' });
            else if (event.type === 'agent.persistence') send('status', { phase: 'persistence', label: event.mode === 'durable' ? 'Projektet sparas säkert' : 'Tillfällig session · sparad historik saknas' });
            else if (event.type === 'agent.checkpoint_untrusted') send('status', {
              phase: 'checkpoint_untrusted', tone: 'warning',
              label: 'Äldre återupptagningsdata saknade integritetsstämpel · tidigare resonemang kasserades och säkra kvitton kontrolleras'
            });
            else if (event.type === 'agent.checkpoint_stale') send('status', {
              phase: 'checkpoint_stale', tone: 'warning',
              label: 'Projektet har ändrats sedan senaste sparpunkten · börjar om från aktuell projektstatus'
            });
            else if (event.type === 'agent.checkpoint_cleanup_deferred') send('status', {
              phase: 'checkpoint_cleanup_deferred', tone: 'warning',
              label: 'En gammal sparpunkt kunde inte rensas · återupptagning kräver kontroll'
            });
            else if (event.type === 'mission.approval_required') send('approval_required', { missionId: event.missionId, taskId: event.taskId, permitId: event.permitId, actionDigest: event.actionDigest, toolName: event.toolName, expiresAt: event.expiresAt, status: event.status, summary: typeof event.summary === 'string' ? event.summary.slice(0, 200) : null });
            else if (event.type === 'mission.owner_decision_required') {
              const decision = publicOwnerDecision(event);
              // The tool publishes the authoritative Mission id; the core may also emit a duplicate without it.
              if (decision && typeof event.missionId === 'string' && !streamedOwnerDecisions.has(decision.decisionId)) {
                streamedOwnerDecisions.add(decision.decisionId);
                send('owner_decision_required', { missionId: event.missionId, ...decision });
              }
            }
            else if (event.type === 'mission.session_ready') send('session', { missionId: event.missionId, runId: event.runId, resumed: event.resumed === true });
            else if (event.type === 'mission.agent_run_started') send('status', {
              phase: 'mission_run_started', tone: 'working', label: 'Körningen är igång',
              missionId: event.missionId, runId: event.runId
            });
            else if (event.type === 'mission.agent_run_resumed') send('status', { phase: 'mission_run_resumed', tone: 'warning', label: 'Fortsätter där arbetet avbröts · utan att göra samma sak två gånger' });
            else if (event.type === 'mission.agent_run_completed') {
              const tone = ['failed', 'cancelled'].includes(event.status) ? 'error'
                : ['blocked', 'awaiting_approval', 'awaiting_input'].includes(event.status) ? 'warning' : 'working';
              send('status', { phase: 'mission_run_completed', tone, label: event.status === 'failed' ? 'Körningen misslyckades · det som gjordes finns kvar'
                : event.status === 'cancelled' ? 'Körningen avbröts · det som gjordes finns kvar'
                : event.status === 'blocked' ? 'Körningen stoppades · det som gjordes finns kvar'
                : 'Körningen är sparad' });
            }
            else if (event.type === 'repair.model_completed') send('status', {
              phase: 'repair_model_completed', tone: 'working',
              label: 'Reparationsförslag klara · ' + event.candidateCount,
              telemetry: event.telemetry ?? null
            });
            else if (event.type?.startsWith('repair.')) {
              const labels = {
                'repair.snapshot_started': 'Läser projektets utgångsläge',
                'repair.snapshot_ready': 'Projektunderlag klart · ' + event.fileCount + ' filer',
                'repair.agent_started': 'Startar integrerad RepairAgent mot fryst projektversion',
                'repair.agent_completed': event.reviewStatus === 'pending_review'
                  ? 'Change Capsule journalförd · kandidat väntar på ägargranskning'
                  : 'RepairAgent avslutade utan granskningsbar kandidat',
                'repair.agent_skipped': 'RepairAgent avstod · ' + event.reason,
                'repair.agent_failed': 'RepairAgent stoppad · ' + event.reason,
                'repair.model_started': 'Kodmotorn tar fram reparationsförslag',
                'repair.model_completed': 'Kodförslag klara · ' + event.candidateCount,
                'repair.attempt_started': 'Reparationsförsök ' + event.attempt + '/' + event.maxAttempts,
                'repair.candidate_started': 'Kontrollerar kandidat ' + event.index + '/' + event.total,
                'repair.candidate_rejected': 'Kandidat stoppad · ' + event.reason,
                'repair.candidate_skipped': 'Identisk kandidat hoppas över',
                'repair.evaluation_started': 'Bygger och testar kandidat i isolerad miljö',
                'repair.evaluation_completed': event.status === 'completed' && event.testsPassed === true && event.evaluatorTrusted === true
                  ? 'Kandidatens isolerade tester godkända'
                  : event.status === 'unknown' ? 'Testresultatet är oklart · återhämtning krävs' : 'Kandidatens tester godkändes inte',
                'repair.candidate_finished': event.eligible ? 'Kandidat klarade verifieringskraven' : 'Kandidat uppfyllde inte verifieringskraven',
                'repair.baseline_diagnostic_started': 'Kontrollerar originalversionen för jämförelse',
                'repair.baseline_diagnostic_completed': event.status === 'completed' && event.testsPassed ? 'Originalversionens kontroll klar' : 'Originalversionens kontroll gav inget godkänt resultat',
                'repair.selection_completed': event.selectedCandidateId ? 'Bästa verifierade kandidat vald' : 'Ingen kandidat klarade urvalet',
                'repair.capsule_started': 'Binder ändringar och bevis i Change Capsule',
                'repair.completed': event.status === 'candidate_selected_pending_review' ? 'Kandidat redo för granskning · inte publicerad' : 'Reparationsförsöket avslutades utan godkänd kandidat',
                'repair.retry_scheduled': 'Nytt reparationsförsök planerat · ' + event.nextAttempt,
                'repair.retry_stopped': 'Fler försök stoppade · ' + event.reason,
                'repair.cancelled': 'Körningen avbröts · ' + event.reason,
                'repair.loop_completed': event.status === 'repair_loop_cancelled' ? 'Reparation avbruten'
                  : event.status === 'repair_loop_stalled' ? 'Reparation pausad · ingen förbättring'
                  : event.status === 'repair_loop_exhausted' ? 'Försöken tog slut · ingen godkänd kandidat'
                  : 'Reparationskedjan avslutad · ' + event.status,
                'repair.verification_started': 'Verifierar den applicerade reparationen · revision ' + event.revision,
                'repair.verification_check': 'Verifiering · ' + event.checkId + ' · ' + event.status,
                'repair.verification_completed': event.status === 'passed'
                  ? 'Reparationen verifierades i samma uppdrag'
                  : event.status === 'failed' ? 'Reparationen klarade inte verifieringen'
                  : event.status === 'not_run' ? 'Verifieringen kördes inte'
                  : 'Verifieringen kunde inte slutföras · resultatet är oklart'
              };
              const tone = event.type === 'repair.agent_failed' ? 'error'
                : event.type === 'repair.verification_completed' ? (event.status === 'passed' ? 'success' : 'warning')
                : event.type === 'repair.verification_check' && event.status === 'failed' ? 'error'
                : event.type === 'repair.agent_skipped' ? 'warning'
                : event.type === 'repair.agent_completed' && event.reviewStatus === 'pending_review' ? 'warning'
                : event.type === 'repair.evaluation_completed' && event.status === 'completed' && event.testsPassed === true && event.evaluatorTrusted === true
                ? 'success'
                : event.type === 'repair.completed' && event.status === 'candidate_selected_pending_review' ? 'warning'
                : event.type === 'repair.loop_completed' && event.status === 'repair_loop_cancelled' ? 'error'
                : event.type === 'repair.loop_completed' && event.status === 'repair_loop_stalled' ? 'error'
                : event.type === 'repair.loop_completed' && event.status === 'repair_loop_exhausted' ? 'error'
                : event.type === 'repair.cancelled' || event.type === 'repair.retry_stopped' ? 'error'
                : ['repair.retry_scheduled','repair.candidate_rejected','repair.candidate_skipped'].includes(event.type) ? 'warning'
                : 'working';
              send('status', { phase: event.type, tone, label: labels[event.type] || 'Reparationsstatus uppdaterad' });
            }
            else if (event.type === 'workspace.write_started' || event.type === 'workspace.append_started' || event.type === 'workspace.restore_started') send('status', { phase: 'workspace_write', tone: 'working', label: 'Sparar kod · ' + event.path });
            else if (event.type === 'workspace.edits_completed') send('status', { phase: 'workspace_saved', tone: 'success', label: 'Ändringar sparade · ' + event.files.map(file => file.path).slice(0, 3).join(', ') + (event.files.length > 3 ? ' +' + (event.files.length - 3) : '') + ' · revision ' + event.revision });
            else if (event.type === 'workspace.write_completed') send('status', { phase: 'workspace_saved', tone: 'success', label: 'Källkod sparad · ' + event.path + ' · v' + event.version });
            else if (event.type?.startsWith('workspace.asset_set_item_') || event.type?.startsWith('workspace.art_bible_')) {
              // Each picture and the style decision are their own steps in the chat, live as they happen.
              const item = projectChatAgentActivityFromEvent(event, {
                assetFailureText, isUserProjectWorkspacePath, swedishToolLabel,
                explorationStatusLabel, playtestStatusLabel, toolOutcomeTone
              });
              const phase = event.type.startsWith('workspace.art_bible_') ? event.type.slice('workspace.'.length)
                : 'asset_item_' + event.type.slice('workspace.asset_set_item_'.length);
              if (item) send('status', { phase, tone: item.tone, label: item.label, subject: typeof event.assetId === 'string' ? event.assetId.slice(0, 64) : null,
                ...(typeof event.path === 'string' && /^(?:public\/)?assets\/[A-Za-z0-9_./-]{1,200}\.(?:png|webp|avif|jpe?g)$/i.test(event.path) && !event.path.includes('..') ? { path: event.path } : {}) });
            }
            else if (event.type === 'slot.math_completed') send('status', { phase: 'slot_math', tone: event.ok ? 'success' : 'warning',
              label: 'Matematiken klar' + (Number.isFinite(event.rtp) ? ' · RTP ' + (Math.round(event.rtp * 1000) / 10) + ' %' : ''),
              ...(Number.isFinite(event.rtp) ? { rtpBp: Math.round(event.rtp * 10000) } : {}), ...(Number.isFinite(event.hitRate) ? { hitRateBp: Math.round(event.hitRate * 10000) } : {}),
              ...(Number.isSafeInteger(event.featureEvery) ? { featureEvery: event.featureEvery } : {}), ...(typeof event.volatility === 'string' ? { volatility: event.volatility.slice(0, 20) } : {}),
              ...(Number.isFinite(event.maxWinMultiple) ? { maxWinX: Math.round(event.maxWinMultiple) } : {}), ...(Number.isFinite(event.buyCost) ? { buyCost: Math.round(event.buyCost) } : {}) });
            else if (event.type === 'asset_pack.started') send('status', { phase: 'asset_pack_started', tone: 'working', label: 'Färdigställer asset-paketet · ' + (Number.isSafeInteger(event.count) ? event.count + ' bilder' : '') });
            else if (event.type === 'asset_pack.ready') {
              send('status', { phase: 'asset_pack', tone: 'success', label: 'Asset-paketet är klart · ' + event.count + ' bilder' });
              send('asset_pack', { packId: event.packId, title: event.title, count: event.count, size: event.size, downloadUrl: event.downloadUrl, zipBytes: event.zipBytes, contactSheetUrl: event.contactSheetUrl,
                items: (event.items ?? []).slice(0, 48).map(item => ({ assetId: item.assetId, role: item.role, url: item.url, width: item.width, height: item.height, transparent: item.transparent })) });
            }
            else if (event.type === 'slot.math_started') send('status', { phase: 'slot_math_started', tone: 'working', label: 'Räknar slotmatematiken' });
            else if (event.type === 'game.saved') send('status', { phase: 'game_saved', tone: 'success', label: (event.kind === 'slot' ? 'Slotspelet' : 'Spelet') + ' sparat i Mina spel', title: typeof event.title === 'string' ? event.title.slice(0, 100) : null, kind: event.kind === 'slot' ? 'slot' : 'game' });
            else if (event.type === 'web_search_progress') send('status', { phase: 'web_search', tone: 'working', label: event.phase === 'response.web_search_call.in_progress' ? 'Söker på webben · live' : 'Webbsökningen bearbetas' });
            else if (event.type === 'agent.step_started') send('status', { phase: 'thinking', tone: 'working', label: 'Tänker igenom nästa steg' });
            else if (event.type === 'gameplay.ledger') send('ledger', { ledger: event.ledger, frames: Array.isArray(event.frames) ? event.frames.slice(0, 14) : [] });
            else if (event.type === 'gameplay.exploration_started' || event.type === 'gameplay.exploration_completed') {
              const label = explorationStatusLabel(event);
              if (label) send('status', { phase: 'exploration', tone: event.type === 'gameplay.exploration_completed' ? 'warning' : 'working', label });
            }
            else if (typeof event.type === 'string' && event.type.startsWith('gameplay.playtest_')) {
              const label = playtestStatusLabel(event);
              if (label) send('status', { phase: 'playtest', tone: event.type === 'gameplay.playtest_completed' ? (event.verdict === 'proven' ? 'success' : 'warning') : 'working', label,
                ...(event.type === 'gameplay.playtest_scenario_started' ? { progress: { index: event.index, count: event.count } } : {}) });
            }
            else if (event.type === 'agent.finish_guard') send('status', { phase: 'finish_guard', tone: 'working',
              label: event.reason === 'GAME_CHANGED_AFTER_BUILD' ? 'Sista ändringen är inte byggd än · bygger och speltestar den'
                : event.reason === 'GAME_NEVER_BUILT' ? 'Spelet är inte byggt än · bygger och speltestar'
                : typeof event.reason === 'string' && event.reason.startsWith('GAME_') ? 'Spelkontrollen kräver fortsatt arbete' : 'Slutkontrollen kräver fortsatt arbete' });
            else if (event.type === 'build.closing_build_started') send('status', { phase: 'closing_build', tone: 'working', label: 'Sista bygget · provar den slutliga versionen' });
            else if (event.type === 'build.closing_retest_started') send('status', { phase: 'closing_retest', tone: 'working', label: 'Slutkontroll · bygger och speltestar den sista versionen' });
            else if (event.type === 'build.closing_retest_completed') send('status', { phase: 'closing_retest', tone: event.verdict === 'proven' ? 'success' : 'warning',
              label: 'Slutkontroll klar' + (Number.isSafeInteger(event.total) ? ' · ' + event.proven + ' av ' + event.total + ' funktioner bevisade' : '') });
            else if (event.type === 'build.closing_retest_failed') send('status', { phase: 'closing_retest', tone: 'error', label: 'Slutkontrollen kunde inte köras · ' + event.reason });
            else if (event.type === 'agent.plan_updated') {
              const plan = (Array.isArray(event.plan) ? event.plan : []).slice(0, 30).map(item => ({
                id: item.id, title: String(item.title ?? '').slice(0, 160), status: item.status, ...(item.note ? { note: String(item.note).slice(0, 240) } : {})
              }));
              send('plan', { step: event.step, goal: String(event.goal ?? '').slice(0, 600), plan, findings: event.findings ?? 0, nextStep: String(event.nextStep ?? '').slice(0, 300), openSteps: event.openSteps ?? 0 });
              send('status', { phase: 'plan_updated', tone: 'working', label: 'Plan uppdaterad · ' + plan.filter(item => item.status === 'done').length + ' av ' + plan.length + ' steg klara' });
            }
            else if (event.type === 'agent.plan_continuation') send('status', { phase: 'plan_continuation', tone: 'working', label: 'Planen har ' + event.openSteps + ' öppna steg · fortsätter arbetet' });
            else if (event.type === 'agent.stall_detected') send('status', { phase: 'stall_detected', tone: 'warning', label: 'Inga framsteg på ' + event.stalledSteps + ' steg · byter angreppssätt' });
            else if (event.type === 'agent.stall_stop') send('status', { phase: 'stall_stop', tone: 'warning', label: 'Fastnat · sammanfattar läget och vad som blockerar' });
            else if (event.type === 'agent.context_rebased') send('status', { phase: 'context_rebased', tone: 'working', label: 'Samlar ihop tidigare fynd för nästa steg' });
            else if (event.type === 'browser.handoff') {
              send('handoff', { handoffId: event.handoffId ?? null, url: event.url, pageUrl: event.pageUrl, title: event.title, reason: event.reason, waiting: event.waiting === true, missionId: event.missionId ?? null, ...(event.takeover ? { takeover: event.takeover } : {}) });
              if (event.waiting === true) send('status', { phase: 'handoff_waiting', tone: 'warning', label: 'Väntar på dig i webbläsaren · skriv "klar" när du är färdig' });
            }
            else if (event.type === 'browser.handoff_waiting') send('status', { phase: 'handoff_waiting', tone: 'warning', label: 'Väntar på dig i webbläsaren · ' + Math.max(1, Math.round((event.waitedMs ?? 0) / 60000)) + ' min' });
            else if (event.type === 'browser.handoff_released') {
              send('handoff_released', {
                missionId: event.missionId, handoffId: event.handoffId, message: String(event.ownerMessage ?? '').slice(0, 200),
                ...(event.verification && typeof event.verification === 'object' ? { verification: {
                  status: event.verification.status ?? null, cleared: event.verification.cleared === true,
                  reason: event.verification.reason ?? null, afterState: event.verification.afterState ?? null,
                  afterUrl: event.verification.afterUrl ?? null, summary: event.verification.summary ?? null
                } } : {})
              });
              send('status', { phase: 'handoff_released', tone: 'success', label: 'Du är klar · NyaNinja tar över igen' });
            }
            else if (event.type === 'workspace.snapshot_started') send('status', { phase: 'workspace_snapshot', tone: 'working', label: 'Läser projektets gemensamma arbetsyta' });
            else if (event.type === 'workspace.snapshot_ready') send('status', { phase: 'workspace_snapshot_ready', tone: 'working', label: 'Arbetsyta redo · ' + event.fileCount + ' filer · revision ' + event.revision });
            else if (event.type === 'execution.computer_observe_started') send('status', { phase: 'computer_observe', tone: 'working', label: 'Läser av Linux-datorn' });
            else if (event.type === 'execution.computer_observe_completed') send('status', { phase: 'computer_observe_completed', tone: 'success', label: event.toolchainReused === true ? 'Linux-datorn är redan känd · återanvänder verifierad verktygskedja' : 'Linux-datorn är avläst' });
            else if (event.type === 'execution.terminal_started') send('status', { phase: 'terminal_started', tone: 'working', label: 'Startar Linux-terminalen' });
            else if (event.type === 'execution.terminal_output') send('terminal_output', {
              command: String(event.command ?? '').slice(0, 2000),
              stdout: String(event.stdout ?? '').slice(-10_000),
              stderr: String(event.stderr ?? '').slice(-10_000),
              exitCode: Number.isInteger(event.exitCode) ? event.exitCode : null,
              cwd: String(event.cwd ?? '/workspace').slice(0, 240),
              outputTruncated: event.outputTruncated === true
            });
            else if (event.type === 'workspace.sync_started') send('status', { phase: 'workspace_sync', tone: 'working', label: 'Synkroniserar Linux-ändringar tillbaka till projektet' });
            else if (event.type === 'execution.terminal_completed') send('status', {
              phase: 'terminal_completed',
              tone: !event.success ? 'error' : event.workspaceSyncComplete && (event.workspacePersistence === 'durable' || event.workspacePersistence === 'deferred') ? 'success' : 'warning',
              label: !event.success ? 'Linux-kommandot avslutades med felkod ' + event.exitCode
                : event.workspaceSyncComplete ? event.workspacePersistence === 'durable' ? 'Linux klart · projektfiler synkade · datorns snapshot sparat' : event.workspacePersistence === 'deferred' ? 'Linux klart · projektfiler synkade · datorns snapshot schemalagt' : 'Linux klart · projektfiler synkade · datorns snapshot behöver återställas'
                : 'Linux-kommandot klart · projektets filsynkronisering är ofullständig'
            });
            else if (event.type === 'workspace.sync_completed') send('status', {
              phase: 'workspace_synced',
              tone: event.complete ? 'success' : 'warning',
              label: 'Projektfilsynkronisering · ' + event.saved + ' sparade · ' + event.deleted + ' borttagna' +
                (event.rejected ? ' · ' + event.rejected + ' avvisade' : '') +
                (event.exportComplete ? '' : ' · exporten är ofullständig')
            });
            else if (event.type === 'execution.browser_started') send('status', { phase: 'browser_started', tone: 'working', label: 'Arbetar i Cloudflare-webbläsaren' });
            else if (event.type === 'execution.browser_completed') send('status', {
              phase: 'browser_completed',
              tone: event.success ? 'success' : toolOutcomeTone({ status: event.status ?? 'failed' }),
              label: event.success ? 'Webbsteget klart' : toolOutcomeTone({ status: event.status ?? 'failed' }) === 'warning' ? 'Webbsteget gav inte avsett resultat' : 'Webbsteget misslyckades'
            });
            else if (event.type.startsWith('build.')) {
              for (const streamEvent of buildArtifactStreamEvents(event)) send(streamEvent.name, streamEvent.data);
            }
            else if (event.type === 'text_delta') {
              // Text from a new model step is its own paragraph instead of running into the previous step.
              const text = String(event.text ?? '');
              const separator = deltaChars > 0 && Number.isInteger(event.step) && event.step !== lastDeltaStep ? '\n\n' : '';
              if (Number.isInteger(event.step)) lastDeltaStep = event.step;
              deltaChars += text.length;
              send('delta', { text: separator + text });
            }
            else if (event.type === 'agent.tool_parallel' && event.inFlight > 1 && ['web_read', 'search_web'].includes(event.name)) send('status', {
              phase: 'tool', tone: 'working', toolName: event.name, step: event.step,
              label: event.name === 'web_read' ? 'Granskar flera källor parallellt' : 'Söker från flera håll samtidigt'
            });
            else if (event.type === 'agent.tool_started') send('status', {
              phase: 'tool', tone: 'working', toolName: event.name, step: event.step,
              subject: typeof event.subject === 'string' ? event.subject.slice(0, 120) : null,
              label: swedishToolLabel(event.name)
            });
            else if (event.type === 'agent.tool_completed') {
              if (event.name === 'project_build') {
                const build = event.output ?? {};
                const playableArtifact = buildPlayableArtifactEvent(build, request.url);
                if (playableArtifact) send('artifact', playableArtifact);
                const deliveryPassed = build.status === 'commands_passed' &&
                  build.workspaceIntegrityStatus === 'verified' &&
                  build.artifactStatus === 'captured' &&
                  build.artifactPreview?.status === 'available' &&
                  build.browserStatus === 'inspected' &&
                  ['verified', 'not_applicable'].includes(build.assetAudit?.status);
                const tone = build.status === 'failed' || build.browserStatus === 'failed' || build.assetAudit?.status === 'failed'
                  ? 'error' : deliveryPassed ? 'success' : 'warning';
                send('status', {
                  phase: 'tool_complete', tone, toolName: event.name,
                  label: tone === 'error' && build.status !== 'failed' && build.browserStatus !== 'failed'
                    ? 'Bygget klart · viss grafik saknas eller används inte'
                    : tone === 'error' ? 'Bygget misslyckades · spelet är inte leveransklart'
                    : deliveryPassed ? 'Bygg, artifact och webbläsarkontroll godkända'
                    : 'Byggsteget avslutat · leveransen är inte fullständigt verifierad'
                });
              } else {
                const tone = toolOutcomeTone(event.output);
                // [subject, grammatical gender] so "klar/klart" agrees in Swedish.
                const [subject, neuter] = event.name === 'search_web' ? ['Webbsökningen', false] : event.name === 'terminal_exec' ? ['Linux-åtgärden', false]
                  : event.name.startsWith('browser_') ? ['Webbsteget', true] : event.name.startsWith('workspace_') ? ['Projektfilsåtgärden', false]
                  : event.name.startsWith('gameplay_') ? ['Speltestet', true] : ['Verktyget', true];
                const done = { error: 'misslyckades', warning: 'gav inte avsett resultat', success: neuter ? 'klart' : 'klar' }[tone];
                const reason = [event.output?.reason, event.output?.verification?.reason, event.output?.error]
                  .find(value => typeof value === 'string' && /^[A-Z0-9_:-]{2,120}$/.test(value)) ?? null;
                const screenshotIssues = Array.isArray(event.output?.screenshotIssues) ? event.output.screenshotIssues.slice(0, 2).map(String) : [];
                send('status', { phase: 'tool_complete', tone, toolName: event.name, subject: typeof event.subject === 'string' ? event.subject.slice(0, 120) : null, label: event.name === 'search_web' && tone === 'success' ? (event.output?.cached === true ? 'Återanvänder tidigare sökresultat' : Array.isArray(event.output?.sources) && event.output.sources.length ? 'Hittade ' + event.output.sources.length + ' källkandidater · ännu inte verifierade' : 'Sökningen avslutad · inga källkandidater rapporterade') : event.name === 'web_read' && event.output?.status === 'ok' ? 'Läste källan · granskar innehållet' : subject + ' ' + done, ...(reason && tone !== 'success' ? { reason } : {}), ...(screenshotIssues.length ? { screenshotIssues } : {}) });
              }
              const screenshot = toolOutputScreenshot(event.name, event.output);
              if (screenshot) {
                const page = event.output?.url ?? event.output?.snapshot?.url ?? null;
                send('screenshot', { mediaType: screenshot.mediaType, data: screenshot.data, title: event.name === 'project_build' ? 'Byggd artefakt · skärmbild' : 'Webbläsaren · ' + String(page || 'skärmbild').slice(0, 120), pageUrl: typeof page === 'string' ? String(page).slice(0, 300) : null });
              }
              for (const source of Array.isArray(event.output?.sources) ? event.output.sources : []) {
                if (typeof source?.url === 'string' && /^https?:\/\//.test(source.url) && !sources.some(item => item.url === source.url)) sources.push(source);
              }
              // A successful reader result is stronger evidence than a discovery candidate.
              const read = sourcesReadFromReceipts([{ kind: 'tool', name: event.name,
                status: event.output?.status === 'ok' ? 'ok' : 'failed', output: event.output }]);
              for (const source of read) {
                const existing = sources.findIndex(item => item.url === source.url);
                if (existing >= 0) sources.splice(existing, 1);
                sources.unshift({ ...source, read: true });
              }
              send('sources', { sources: sources.slice(0, 8) });
            } else if (event.type === 'agent.tool_retry_suppressed') send('status', {
              phase: 'tool_issue', tone: 'warning',
              label: 'Upprepat blockerat verktygsanrop stoppades innan körning',
              toolName: event.name ?? null, errorCode: 'TOOL_RETRY_SUPPRESSED',
              diagnostic: 'Tidigare blockering: ' + String(event.reason || 'okänd')
            });
            else if (event.type === 'agent.capability_unavailable') send('status', {
              phase: 'tool_issue', tone: 'warning',
              label: event.name === 'terminal_exec' ? 'Linux-miljön är inte tillgänglig · väljer en annan faktisk förmåga'
                : 'Verktyget saknar en tillgänglig körförmåga · väljer en annan väg',
              toolName: event.name ?? null, errorCode: event.reason ?? null,
              diagnostic: 'Tillgängliga alternativ: ' + (Array.isArray(event.alternatives) ? event.alternatives.slice(0, 8).join(', ') : 'inga registrerade')
            });
            else if (event.type === 'agent.integration_unavailable') send('status', {
              phase: 'tool_issue', tone: 'error',
              label: 'GitHub-integrationen är inte konfigurerad på servern · inloggning löser inte detta',
              toolName: event.toolName ?? null, errorCode: event.reason ?? null
            });
            else if (event.type === 'agent.connection_required') send('status', {
              phase: 'tool_issue', tone: 'warning',
              label: event.provider === 'github' ? (event.action === 'reconnect' ? 'GitHub-sessionen behöver återanslutas'
                : event.action === 'select_account' ? 'Välj vilket GitHub-konto som ska användas'
                : 'GitHub behöver anslutas eller få rätt åtkomst') : 'En extern anslutning behöver autentiseras',
              toolName: event.toolName ?? null, errorCode: event.reason ?? null
            });
            else if (event.type === 'agent.tool_failed' || event.type === 'agent.tool_blocked') send('status', {
              phase: 'tool_issue', tone: 'error',
              label: event.type === 'agent.tool_blocked'
                ? 'Åtgärden stoppades · kontrollerar behörighet och säkerhetsgränser'
                : 'Åtgärden misslyckades · undersöker återhämtningsväg',
              toolName: event.name ?? null,
              subject: typeof event.subject === 'string' ? event.subject.slice(0, 120) : null,
              errorCode: event.reason ?? null,
              diagnostic: typeof event.diagnostic === 'string' ? event.diagnostic.slice(0, 320) : null
            });
            else if (event.type === 'agent.answer_ready') send('status', { phase: 'answer', tone: 'working', label: 'Sammanställer och kontrollerar slutresultatet' });
          }
        });
        const answer = typeof result.answer === 'string' && result.answer.trim()
          ? result.answer
          : composeChatDeliveryAnswer(result, { requestUrl: request.url, projectId: body.projectId ?? null });
        // Reconcile transient live discovery with authoritative completed tool receipts.
        const confirmedRead = sourcesReadFromReceipts(result.receipts);
        const confirmedUrls = new Set(confirmedRead.map(source => source.url));
        const finalSources = [
          ...confirmedRead.map(source => ({ ...source, read: true })),
          ...sources.filter(source => !confirmedUrls.has(source.url)).map(source => ({ ...source, read: false }))
        ].slice(0, 8);
        send('sources', { sources: finalSources });
        let outcome = result.outcomeSnapshot?.schema === MISSION_OUTCOME_VERIFICATION_SCHEMA ? result.outcomeSnapshot : null;
        if (!outcome) {
          let chainIntegrity = null;
          try {
            if (result.journal && typeof result.journal.verify === 'function') {
              chainIntegrity = (await result.journal.verify()) ? 'verified' : 'failed';
            }
          } catch {
            chainIntegrity = 'failed';
          }
          const planDigest = (Array.isArray(result.receipts) ? result.receipts : [])
            .map(row => row?.input?.planDigest ?? row?.output?.planDigest)
            .find(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)) ?? null;
          outcome = composeMissionOutcomeVerification({
            receipts: result.receipts, executionStatus: result.status, goal: body.message,
            projectId: body.projectId ?? null, missionId: result.missionId ?? body.missionId ?? null,
            planDigest, revision: result.workspaceRevision ?? null, chainIntegrity,
            committedDelivery: Boolean(result.missionId ?? body.missionId) &&
              Array.isArray(result.receipts) &&
              result.receipts.some(row => row?.kind === 'mission' &&
                ['mission.task_completed', 'mission.task_reverified'].includes(row?.name)),
            resultDigest: findDeliveredResultDigest(result.receipts, result.resultDigest ?? result.projectOutcome?.artifactDigest ?? null)
          });
        }
        const accruedCostUsd = accruedRunCostUsd(result);
        if (agentGrant && Number.isFinite(accruedCostUsd) && accruedCostUsd > 0) {
          try {
            await coordinator(env, body.projectId).recordDelegatedAgentGrantSpend({
              projectId: body.projectId, grantId: agentGrant.grantId, costUsd: accruedCostUsd
            });
          } catch {
            send('status', { phase: 'grant_spend', tone: 'warning', label: 'Delegationsbudgeten kunde inte bokföras' });
          }
        }
        send('done', { status: result.status, reason: result.reason ?? null, answer, projectOutcome: result.projectOutcome, engineeringMetrics: result.engineeringMetrics ?? null, coworkerEvaluation: result.coworkerEvaluation ?? null, workUnderstanding: result.workUnderstanding ?? null, runId: result.runId ?? null, missionId: result.missionId ?? null, missionResponsePersisted: result.missionResponsePersisted === true, missionRunPersisted: result.missionRunPersisted === true, activityPersistenceStatus: result.activityPersistenceStatus ?? 'ephemeral', activityCount: result.activityPersistedCount ?? 0, activityTruncated: result.activityTruncated === true, persistence: env.RECEIPT_SIGNING_KEY_CONFIGURED === true ? 'durable' : 'ephemeral', projectId: result.projectId ?? null, workspaceRevision: result.workspaceRevision ?? null, hasPreview: result.hasPreview === true, sources: finalSources, sourcesRead: confirmedRead, sourceCheck: result.sourceCheck ?? null, suggestions: Array.isArray(result.suggestions) ? result.suggestions.slice(0, 3) : [], ownerApprovals: Array.isArray(result.ownerApprovals) ? result.ownerApprovals.slice(0, 12) : [], ownerDecisions: Array.isArray(result.ownerDecisions) ? result.ownerDecisions.slice(0, 4) : [], receipts: (result.receipts ?? []).map(item => ({ kind: item.kind, name: item.name, status: item.status,
          ...(typeof item.output?.status === 'string' ? { outputStatus: item.output.status.slice(0, 40) } : {}),
          ...(typeof item.output?.chatAsset?.sha256 === 'string' ? { assetSha256: item.output.chatAsset.sha256 } : {}) })), receiptCount: Array.isArray(result.receipts) ? result.receipts.length : 0, chatAsset: result.chatAsset ?? null, runCostUsd: accruedRunCostUsd(result), missionBudget: result.missionBudget && typeof result.missionBudget === 'object' ? { budgetMicroUsd: result.missionBudget.budgetMicroUsd ?? null, authorizedBudgetMicroUsd: result.missionBudget.authorizedBudgetMicroUsd ?? null, spentMicroUsd: result.missionBudget.spentMicroUsd ?? null, reservedMicroUsd: result.missionBudget.reservedMicroUsd ?? null, remainingMicroUsd: result.missionBudget.remainingMicroUsd ?? null, uncertainSpentMicroUsd: result.missionBudget.uncertainSpentMicroUsd ?? null } : null, progress: result.progress && typeof result.progress === 'object' ? { modelCalls: result.progress.modelCalls ?? null, costUsd: result.progress.costUsd ?? null, openPlanSteps: result.progress.openPlanSteps ?? null, successfulTools: result.progress.successfulTools ?? null } : null, executionCompleted: outcome.executionCompleted, outcomeVerification: outcome.outcomeVerification, deliveryStatus: typeof result.deliveryStatus === 'string' ? result.deliveryStatus : null, resultDigest: outcome.resultDigest, recoveryNeeded: outcome.recoveryNeeded, planDigest: outcome.scope?.planDigest ?? null, independentReceiptId: outcome.independentReceiptId ?? null, chainIntegrity: outcome.chainIntegrity ?? null, durationMs: Number.isFinite(result.durationMs) ? result.durationMs : null, remainingLimitations: Array.isArray(result.remainingLimitations) ? result.remainingLimitations.slice(0, 8) : [] });
        if (!closed) controllerStream.close();
      } catch (error) {
        const errorName = String(error?.name ?? 'Error').slice(0, 48);
        const errorCode = typeof error?.code === 'string' ? error.code.slice(0, 80) : null;
        const diagnostic = String(error?.message ?? '')
          .replace(/(?:sk|xai)-[A-Za-z0-9_-]{12,}/gi, '[redacted]')
          .replace(/[A-Za-z0-9+/]{40,}={0,2}/g, '[redacted]')
          .replace(/(authorization|api[_-]?key|token|secret)[^,]{0,80}/gi, '$1=[redacted]')
          .slice(0, 180);
        const debugStack = typeof body?.missionId === 'string' && body.missionId.startsWith('live-e2e-')
          ? String(error?.stack ?? '').split('\n').slice(0, 8).join('\n')
            .replace(/(?:sk|xai)-[A-Za-z0-9_-]{12,}/gi, '[redacted]')
            .replace(/[A-Za-z0-9+/]{40,}={0,2}/g, '[redacted]')
            .slice(0, 1200)
          : undefined;
        const publicError = error?.message === 'REPAIR_CONTROL_COORDINATOR_NOT_CONFIGURED' ? 'AGENT_COORDINATOR_NOT_READY' :
          error?.message === 'RUNNER_RECEIPT_SIGNING_KEY_INVALID' ? 'AGENT_RECEIPT_KEY_NOT_CONFIGURED' :
          error?.message === 'XAI_RATE_LIMITED' ? 'XAI_RATE_LIMITED' :
          error?.code === 'COST_CEILING_EXCEEDED' ? 'COST_CEILING_EXCEEDED' :
          typeof error?.message === 'string' && /^(OWNER_CONTINUATION_|OWNER_DECISION_|OWNER_PERMIT_|MISSION_NOT_ACTIVE$|MISSION_RECOVERY_REQUIRED$|MISSION_MULTIPLE_INTERRUPTED_RUNS$|MISSION_RUN_ALREADY_ACTIVE$|MISSION_RUN_TERMINATION_UNPROVEN$|MISSION_RUN_OUTCOME_UNKNOWN$)/.test(error.message) ? error.message : 'AGENT_RUN_FAILED';
        console.error('[NyaNinja] chat execution failed', { errorName, errorCode, diagnostic, debugStack });
        send('error', {
          error: publicError,
          message: chatFailureMessage(publicError, body.message),
          diagnostic: { name: errorName, code: errorCode, message: diagnostic, ...(debugStack ? { stack: debugStack } : {}) }
        });
        if (!closed) controllerStream.close();
      } finally { clearInterval(heartbeat); activeChatRequests--; request.signal.removeEventListener('abort', abortRun); }
    },
    cancel() { runController.abort(); request.signal.removeEventListener('abort', abortRun); }
  });
  return chatSseResponse(stream, body.projectId && executionKey
    ? { 'set-cookie': projectAccessCookieHeader(body.projectId, executionKey) } : {});
}

/**
 * Bind the existing chat runner without creating a second mission lifecycle.
 */
export function createChatHttpHandler(dependencies) {
  if (typeof dependencies?.runChat !== 'function' || typeof dependencies?.accruedRunCostUsd !== 'function') {
    throw new Error('CHAT_HTTP_HANDLER_DEPENDENCIES_INVALID');
  }
  runChat = dependencies.runChat;
  accruedRunCostUsd = dependencies.accruedRunCostUsd;
  if (dependencies.assetFailureText && typeof dependencies.assetFailureText === 'object') {
    assetFailureText = dependencies.assetFailureText;
  }
  if (typeof dependencies.isUserProjectWorkspacePath === 'function') {
    isUserProjectWorkspacePath = dependencies.isUserProjectWorkspacePath;
  }
  return handleXaiChat;
}

export { handleXaiChat };
