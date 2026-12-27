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
    liveSignalLost = false, now = Date.now()
  } = {}) {
    const lastAssistant = [...(Array.isArray(messages) ? messages : [])].reverse()
      .find(item => item?.role === "assistant") ?? null;
    const latest = latestActivity(activity);
    const reason = pendingRun?.reason || lastAssistant?.reason || latest?.details?.reason || null;
    const status = lastAssistant?.status || pendingRun?.liveStatus || mission?.state || null;
    const kindName = String(latest?.kind || latest?.phase || "");
    const toolName = typeof latest?.details?.toolName === "string" ? latest.details.toolName
      : typeof latest?.toolName === "string" ? latest.toolName : null;
    const ageMs = eventAgeMs(latest, now);
    let state = "model_working";
    if (PAUSE_REASONS.has(reason) || pendingRun?.liveStatus === "paused" || status === "paused") state = "paused";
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
      failed: "Misslyckades"
    };
    return {
      state,
      label: labels[state],
      toolName,
      reason: typeof reason === "string" ? reason : null,
      latest,
      ageMs,
      liveSignalLost: liveSignalLost === true,
      connectionLabel: liveSignalLost === true ? "Liveanslutningen bröts · servern arbetar vidare" : null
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
    latestActivity, eventAgeMs, classifyJournalProgress, chatActivityPath
  };
})(typeof window !== "undefined" ? window : globalThis);
