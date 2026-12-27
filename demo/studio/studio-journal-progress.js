/* Read-only Studio journal progress: cursor, dedup and state classification.
 * Recovery never starts a model call; callers may only GET the Mission journal. */
(function (root) {
  const SILENCE_MS = 12_000;
  const POLL_MS = 2_000;
  const PAGE_LIMIT = 120;
  const PAUSE_REASONS = new Set([
    "COST_CEILING_EXCEEDED", "ZERO_CREDITS", "XAI_CREDITS_EXHAUSTED",
    "RUN_TIME_BUDGET", "MODEL_TIMEOUT", "STEP_BUDGET", "TOOL_CALL_BUDGET"
  ]);
  const WAITING_KINDS = /awaiting_approval|awaiting_input|handoff|approval_required|owner_decision|lease|scheduler|waiting/;
  const MODEL_KINDS = /model_started|model_progress|model_output_progress|step_started|thinking|answer_repair/;
  const TOOL_START = /tool_started|tool$|workspace_write|terminal_started|browser_started|build_stage_started/;
  const TOOL_DONE = /tool_completed|tool_complete|tool_reused|tool_failed|tool_issue|tool_blocked/;

  function activityKey(item) {
    if (item && typeof item.id === "string" && item.id) return "id:" + item.id;
    if (Number.isSafeInteger(item?.seq) && Number.isSafeInteger(item?.index)) return "seq:" + item.seq + ":" + item.index;
    if (Number.isSafeInteger(item?.seq)) return "seq:" + item.seq;
    return null;
  }

  function normalizeActivityKind(item) {
    const raw = String(item?.kind || item?.phase || item?.activityType || "").toLowerCase().replace(/\./g, "_");
    if (raw === "agent_tool_started" || raw === "tool") return "tool";
    if (raw === "agent_tool_completed" || raw === "agent_tool_reused" || raw === "tool_complete") return "tool_complete";
    if (raw === "agent_tool_failed" || raw === "agent_tool_blocked" || raw === "tool_issue") return "tool_issue";
    if (raw === "agent_model_started" || raw === "model_started") return "model_started";
    if (raw === "agent_model_progress" || raw === "model_progress") return "model_progress";
    return raw;
  }

  function activityFingerprint(item) {
    const kind = normalizeActivityKind(item);
    const tool = String(item?.details?.toolName || item?.toolName || "").split(",")[0].trim();
    return kind || tool ? kind + "|" + tool : null;
  }

  function consumeRenderedFingerprint(item, rendered) {
    const key = activityFingerprint(item);
    if (!key || !rendered || typeof rendered.get !== "function" || typeof rendered.set !== "function") return false;
    const count = rendered.get(key) || 0;
    if (count < 1) return false;
    rendered.set(key, count - 1);
    return true;
  }

  function rememberRenderedFingerprint(item, rendered) {
    const key = activityFingerprint(item);
    if (!key || !rendered || typeof rendered.get !== "function" || typeof rendered.set !== "function") return;
    rendered.set(key, (rendered.get(key) || 0) + 1);
  }

  function dedupActivity(items, seen) {
    const known = seen && typeof seen.has === "function" && typeof seen.add === "function" ? seen : new Set();
    const fresh = [];
    for (const item of Array.isArray(items) ? items : []) {
      const key = activityKey(item);
      if (!key || known.has(key)) continue;
      known.add(key);
      if (Number.isSafeInteger(item.seq) && Number.isSafeInteger(item.index)) known.add("seq:" + item.seq + ":" + item.index);
      fresh.push(item);
    }
    return fresh;
  }

  function nextActivityCursor(item, cursor = {}) {
    return {
      afterSeq: Number.isSafeInteger(item?.seq) ? item.seq : (Number.isSafeInteger(cursor.afterSeq) ? cursor.afterSeq : 0),
      afterIndex: Number.isSafeInteger(item?.index) ? item.index : (Number.isSafeInteger(cursor.afterIndex) ? cursor.afterIndex : 0),
      afterId: typeof item?.id === "string" && item.id ? item.id : (cursor.afterId || null)
    };
  }

  function latestActivity(items) {
    const rows = Array.isArray(items) ? items : [];
    return rows.length ? rows[rows.length - 1] : null;
  }

  function eventAgeMs(item, now = Date.now()) {
    const at = Date.parse(item?.occurredAt || "");
    return Number.isFinite(at) ? Math.max(0, now - at) : null;
  }

  function classifyJournalProgress({
    activity = [], pendingRun = null, mission = null, messages = [],
    liveSignalLost = false, pollingLive = false, serverReachable = true, now = Date.now()
  } = {}) {
    const lastAssistant = [...(Array.isArray(messages) ? messages : [])].reverse()
      .find(item => item?.role === "assistant") ?? null;
    const latest = latestActivity(activity);
    const currentRunActive = pendingRun?.status === "resume" && pendingRun?.live !== false &&
      pendingRun?.liveStatus !== "paused" && pendingRun?.liveStatus !== "failed" &&
      !PAUSE_REASONS.has(pendingRun?.reason);
    const assistantBelongsToCurrentRun = !currentRunActive;
    const reason = pendingRun?.reason || (assistantBelongsToCurrentRun ? lastAssistant?.reason : null) ||
      latest?.details?.reason || null;
    const status = (assistantBelongsToCurrentRun ? lastAssistant?.status : null) ||
      pendingRun?.liveStatus || mission?.state || null;
    const kindName = String(latest?.kind || latest?.phase || "");
    const toolName = typeof latest?.details?.toolName === "string" ? latest.details.toolName
      : typeof latest?.toolName === "string" ? latest.toolName : null;
    const ageMs = eventAgeMs(latest, now);
    const freshPoll = pollingLive === true && serverReachable !== false &&
      (ageMs == null || ageMs <= SILENCE_MS) &&
      (pendingRun?.status === "resume" || pendingRun?.live === true || currentRunActive);
    const connectionLost = serverReachable === false ||
      (liveSignalLost === true && !freshPoll && (ageMs == null || ageMs > SILENCE_MS));
    let state = "model_working";
    if (connectionLost) state = "connection_lost";
    else if (PAUSE_REASONS.has(reason) || pendingRun?.liveStatus === "paused" || status === "paused") state = "paused";
    else if (status === "failed" || pendingRun?.liveStatus === "failed" || latest?.tone === "error" && /failed|cancelled/.test(kindName)) state = "failed";
    else if (["completed", "completed_with_caveat"].includes(status) && pendingRun?.status !== "resume") state = "completed";
    else if (status === "awaiting_approval" || status === "awaiting_input" || WAITING_KINDS.test(kindName) ||
      pendingRun?.reason === "LIVE_RUN_PAUSED") state = "waiting";
    else if (toolName && (TOOL_START.test(kindName) || latest?.details?.toolName) && !TOOL_DONE.test(kindName)) state = "tool_running";
    else if (MODEL_KINDS.test(kindName) || !latest) state = "model_working";
    else if (toolName) state = "tool_running";
    const labels = {
      model_working: "Modellen arbetar",
      tool_running: toolName ? "Verktyg körs · " + toolName : "Verktyg körs",
      waiting: "Väntar · schemaläggare, lease eller godkännande",
      paused: reason === "COST_CEILING_EXCEEDED" ? "Pausad · COST_CEILING_EXCEEDED" : "Pausad" + (reason ? " · " + reason : ""),
      completed: "Klar",
      failed: "Misslyckades",
      connection_lost: "Anslutningen bröts · når inte servern"
    };
    const connectionLabel = connectionLost
      ? "Anslutningen bröts · når inte servern"
      : (liveSignalLost === true && freshPoll ? "Live via journal · servern arbetar" : null);
    return {
      state,
      label: labels[state],
      toolName,
      reason: typeof reason === "string" ? reason : null,
      latest,
      ageMs,
      liveSignalLost: liveSignalLost === true,
      pollingLive: freshPoll,
      connectionLabel
    };
  }

  function chatActivityPath(projectId, missionId, cursor = {}, limit = PAGE_LIMIT) {
    const params = new URLSearchParams();
    params.set("afterSeq", String(Number.isSafeInteger(cursor.afterSeq) ? cursor.afterSeq : 0));
    params.set("afterIndex", String(Number.isSafeInteger(cursor.afterIndex) ? cursor.afterIndex : 0));
    if (cursor.afterId) params.set("afterId", String(cursor.afterId));
    params.set("limit", String(limit));
    return "/v1/projects/" + encodeURIComponent(projectId) + "/missions/" + encodeURIComponent(missionId) + "/chat?" + params.toString();
  }

  root.NyaNinjaJournalProgress = {
    SILENCE_MS, POLL_MS, PAGE_LIMIT, activityKey, dedupActivity, nextActivityCursor,
    latestActivity, eventAgeMs, classifyJournalProgress, chatActivityPath,
    activityFingerprint, consumeRenderedFingerprint, rememberRenderedFingerprint
  };
})(typeof window !== "undefined" ? window : globalThis);
