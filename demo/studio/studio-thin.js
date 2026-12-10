import { renderChatMarkdown } from "./chat/markdown.js";
import {
  createTurn, finishTurn, attachSources, attachActivity, attachPlan,
  addRegenerate, attachToolCard
} from "./chat/turns.js";
import { streamChat, stopChatRun } from "./chat/stream.js";
import { attachAssetCard } from "./chat/assets.js";
import { attachFilePreview, attachProjectPreview } from "./chat/preview.js";
import { createMissionStatus } from "./chat/mission.js";
import { attachApprovalCard } from "./chat/approval.js";
import { attachSuggestions, attachCodeCopy, defaultSuggestions } from "./chat/suggestions.js";

const $ = selector => document.querySelector(selector);
document.documentElement.classList.add("chat-only");

const form = $("#commandForm");
const input = $("#commandInput");
const sendButton = form?.querySelector('button[type="submit"]');
let chatLog = $("#chatLog");
let activeController = null;
let activeTurn = null;
let activeMission = null;
let activeMissionId = null;
let liveReady = false;
let lastUserText = "";
let turnCounter = 0;
const chatHistory = [];

function randomHex(bytes) {
  const values = new Uint8Array(bytes);
  crypto.getRandomValues(values);
  return [...values].map(value => value.toString(16).padStart(2, "0")).join("");
}
function randomId() {
  return crypto.randomUUID ? crypto.randomUUID() : randomHex(16);
}
function storedOrCreate(key, pattern, bytes) {
  try {
    const existing = localStorage.getItem(key);
    if (existing && pattern.test(existing)) return existing;
    const value = randomHex(bytes);
    localStorage.setItem(key, value);
    return value;
  } catch {
    return randomHex(bytes);
  }
}

const projectId = storedOrCreate("nyaninja.project.v1", /^[a-f0-9]{32}$/, 16);
const projectKey = storedOrCreate("nyaninja.project-key.v1:" + projectId, /^[a-f0-9]{64}$/, 32);
const missionStorageKey = "nyaninja.mission.v1:" + projectId;
const missionConfirmationKey = missionStorageKey + ":confirmed";
try {
  const prior = localStorage.getItem(missionStorageKey);
  if (prior && localStorage.getItem(missionConfirmationKey) === prior &&
      /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(prior)) activeMissionId = prior;
} catch {}

function ensureMissionId() {
  if (activeMissionId) return activeMissionId;
  activeMissionId = randomId();
  try {
    localStorage.setItem(missionStorageKey, activeMissionId);
    localStorage.removeItem(missionConfirmationKey);
  } catch {}
  return activeMissionId;
}

function setStatus(label, tone = "success") {
  const state = $("#headerOperatorState");
  if (!state) return;
  state.dataset.tone = tone;
  const span = state.querySelector("span");
  if (span) span.textContent = String(label || "Redo");
}

function setComposerMode(mode) {
  if (!form || !sendButton) return;
  form.dataset.mode = mode;
  sendButton.disabled = mode === "connecting" || mode === "stopping";
  sendButton.setAttribute("aria-label",
    mode === "running" ? "Stoppa agenten" :
    mode === "connecting" ? "Ansluter till agenten" :
    mode === "stopping" ? "Stoppar agenten" : "Skicka");
  const label = sendButton.querySelector(".send-label");
  if (label) label.textContent =
    mode === "running" ? "Stoppa" :
    mode === "connecting" ? "Ansluter…" :
    mode === "stopping" ? "Stoppar…" : "Skicka";
}

function ensureLog() {
  if (!chatLog) chatLog = $("#chatLog");
  return chatLog;
}

function scrollIfNearBottom(log) {
  if (!log) return;
  const remaining = log.scrollHeight - log.scrollTop - log.clientHeight;
  if (remaining < 140) log.scrollTop = log.scrollHeight;
}

function renderTurnText(item, text) {
  const body = item?.querySelector(".message-body");
  if (!body) return;
  renderChatMarkdown(body, text);
  scrollIfNearBottom(ensureLog());
}

function addChatMessage(role, content, { streaming = false } = {}) {
  const log = ensureLog();
  if (!log) return null;
  const item = document.createElement("article");
  item.className = `message chat-message ${role} message-${role}`;
  const speaker = document.createElement("span");
  speaker.className = "speaker";
  speaker.textContent = role === "user" ? "Du" : "NyaNinja";
  const body = document.createElement("div");
  body.className = "message-body";
  if (content) renderChatMarkdown(body, content);
  item.append(speaker, body);
  if (streaming) createTurn(item);
  else finishTurn(item, { state: "done" });
  log.append(item);
  log.classList.add("active");
  scrollIfNearBottom(log);
  return item;
}

function meaningfulStatus(event) {
  const phase = String(event.phase || event.kind || event.type || "").toLowerCase().replace(/\./g, "_");
  const quiet = new Set([
    "agent_start", "mission_run_started", "project_memory", "persistence",
    "workspace_snapshot", "workspace_snapshot_ready", "workspace_snapshot_started",
    "mission_run_completed", "plan_updated", "plan_continuation", "context_rebased",
    "model_completed", "answer_repair_completed", "status", "cancelled",
    "build_plan_ready", "tool_parallel", "agent_tool_parallel"
  ]);
  if (quiet.has(phase)) return null;
  if (["thinking", "model_started", "model_progress"].includes(phase)) return "Tänker";
  if (phase === "model_output_progress") return "Formulerar svaret";
  if (phase === "answer") return "Sammanställer resultatet";
  if (phase === "web_search") return "Söker på webben";
  if (phase === "tool") {
    const tool = String(event.toolName || "").split(",")[0].trim();
    const subject = String(event.subject || event.path || "").slice(0, 100);
    if (/^browser_/.test(tool)) return subject ? "Arbetar i webbläsaren · " + subject : "Arbetar i webbläsaren";
    if (/^gameplay_/.test(tool)) return "Testar spelet";
    if (/^game_asset/.test(tool)) return "Skapar grafik";
    if (/^workspace_/.test(tool)) return subject ? "Uppdaterar " + subject : "Uppdaterar projektfiler";
    return String(event.label || "Utför ett arbetssteg");
  }
  if (phase === "tool_complete" || phase === "tool_issue") return null;
  if (phase === "workspace_write") return event.path ? "Uppdaterar " + event.path : "Skriver projektfiler";
  if (phase === "build_stage_started") return "Bygger projektet";
  if (phase === "build_stage_completed") return "Byggsteget klart";
  if (phase === "answer_repair_started") return "Dubbelkontrollerar svaret";
  if (phase === "memory_updated") return "Sparade en lärdom i projektminnet";
  if (phase === "run_budget_exhausted") return "Körtiden tog slut · sparat arbete finns kvar";
  if (phase === "stall_detected") return "Byter angreppssätt";
  if (phase === "model_failed") return "AI-motorn kunde inte svara";
  return String(event.label || event.detail || "");
}

function finishAssistantTurn(item, mission, finalText, sources, metadata = {}, state = "done") {
  if (!item || item.dataset.finalized === "true") return;
  item.dataset.finalized = "true";
  if (finalText !== undefined) renderTurnText(item, finalText);
  if (sources) attachSources(item, sources);
  const outcome = metadata?.projectOutcome || null;
  if (Number.isSafeInteger(metadata?.workspaceRevision) && typeof outcome?.artifactPreviewUrl === "string") {
    attachProjectPreview(item, { projectId, revision: metadata.workspaceRevision, artifactUrl: outcome.artifactPreviewUrl });
  } else if (metadata?.hasPreview === true && Number.isSafeInteger(metadata?.workspaceRevision) &&
      (!outcome || outcome.status === "passed" || outcome.reason === "PROJECT_PREVIEW_DELIVERY_FAILED")) {
    attachProjectPreview(item, { projectId, revision: metadata.workspaceRevision });
  }
  attachCodeCopy(item);
  finishTurn(item, { state });
  if (state === "done") {
    addRegenerate(item, () => sendMessage(lastUserText));
    const suggestions = Array.isArray(metadata.suggestions) && metadata.suggestions.length
      ? metadata.suggestions.slice(0, 4) : defaultSuggestions(lastUserText);
    attachSuggestions(item, suggestions);
  }
  mission?.update({ type: state === "done" ? "done" : state === "error" ? "error" :
    state === "waiting" ? "awaiting_approval" : "interrupted" });
  if (state === "done" || state === "waiting") {
    if (typeof finalText === "string" && finalText) {
      chatHistory.push({ role: "assistant", content: finalText });
      while (chatHistory.length > 8) chatHistory.shift();
    }
  }
  if (activeTurn === item) {
    activeTurn = null;
    activeController = null;
    activeMission = null;
    liveReady = false;
    setComposerMode("idle");
    setStatus(state === "done" ? "Redo" : state === "waiting" ? "Väntar på godkännande" :
      state === "error" ? "Fel" : "Avbruten",
      state === "done" ? "success" : state === "error" ? "error" : "warning");
  }
}

async function stopActiveTurn() {
  if (!activeController || !activeTurn || !liveReady) return;
  const item = activeTurn;
  const missionId = activeMissionId;
  const controller = activeController;
  setComposerMode("stopping");
  setStatus("Stoppar…", "warning");
  try {
    await stopChatRun({ projectId, missionId, projectKey });
    controller.abort();
    finishAssistantTurn(item, activeMission, "Stoppsignalen har skickats. Körningen avbryts; kontrollera projektets status innan du fortsätter.", null, {}, "interrupted");
  } catch (error) {
    setComposerMode("running");
    setStatus("Körningen fortsätter", "warning");
    const body = item.querySelector(".message-body");
    if (body) {
      const note = document.createElement("p");
      note.className = "activity-line";
      note.textContent = String(error.message || "Stoppsignalen kunde inte bekräftas.");
      item.append(note);
    }
  }
}

function supersedePendingApprovals() {
  for (const card of ensureLog()?.querySelectorAll(".approval-card") || []) {
    if (["pending", "loading"].includes(card.dataset.state)) card._supersede?.();
  }
}

async function sendMessage(rawText, { resume = false } = {}) {
  const text = String(rawText ?? "").trim().slice(0, 6000);
  if (!text || activeController) return;
  lastUserText = text;
  const history = (resume ? chatHistory.slice(0, -1) : chatHistory).slice(-8);
  if (!resume) {
    supersedePendingApprovals();
    addChatMessage("user", text);
    chatHistory.push({ role: "user", content: text });
    while (chatHistory.length > 8) chatHistory.shift();
  }

  const item = addChatMessage("assistant", "", { streaming: true });
  if (!item) {
    setStatus("Chatten kunde inte starta", "error");
    return;
  }

  const controller = new AbortController();
  const turnId = ++turnCounter;
  const missionId = ensureMissionId();
  const clientMessageId = randomId();
  activeController = controller;
  activeTurn = item;
  liveReady = false;
  const mission = createMissionStatus(item);
  activeMission = mission;
  mission.update({ type: "thinking" });
  setComposerMode("connecting");
  setStatus("Ansluter…", "working");

  let pendingText = "";
  let framePending = false;
  const paint = value => {
    pendingText = value;
    if (framePending) return;
    framePending = true;
    requestAnimationFrame(() => {
      framePending = false;
      if (activeTurn === item && item.dataset.finalized !== "true") renderTurnText(item, pendingText);
    });
  };

  const result = await streamChat({
    message: text,
    history,
    images: [],
    webSearch: true,
    projectId,
    missionId,
    clientMessageId,
    projectKey,
    signal: controller.signal,
    onReady: state => {
      if (activeTurn !== item || item.dataset.finalized === "true") return;
      liveReady = Boolean(state.epoch);
      setComposerMode(liveReady ? "running" : "connecting");
      setStatus("Arbetar…", "working");
    },
    onSession: event => {
      if (typeof event.missionId !== "string" || !event.missionId) return;
      activeMissionId = event.missionId;
      try {
        localStorage.setItem(missionStorageKey, activeMissionId);
        localStorage.setItem(missionConfirmationKey, activeMissionId);
      } catch {}
    },
    onDelta: fullText => paint(fullText),
    onActivity: event => {
      if (activeTurn !== item || item.dataset.finalized === "true") return;
      mission.update(event);
      if (event.plan && Array.isArray(event.plan)) attachPlan(item, event.plan);
      if (event.asset) attachAssetCard(item, event.asset);
      if (event.file || event.diff) attachFilePreview(item, event.file || event);
      const phase = String(event.phase || event.type || "").toLowerCase();
      if (event.tool || event.toolName || event.name) attachToolCard(item, {
        ...event,
        name: event.name || event.toolName || event.tool,
        status: event.status || (phase === "tool_complete" ? "done" : phase === "tool_issue" ? "error" : "running")
      });
      const label = meaningfulStatus(event);
      if (label) attachActivity(item, { ...event, label });
      scrollIfNearBottom(ensureLog());
    },
    onApprovalRequired: payload => {
      if (activeTurn !== item || item.dataset.finalized === "true") return;
      mission.update({ type: "awaiting_approval" });
      attachApprovalCard(item, payload, {
        projectId, missionId: activeMissionId || missionId, projectKey,
        onContinue: prompt => sendMessage(prompt)
      });
    },
    onReset: () => {
      const body = item.querySelector(".message-body");
      if (body) body.replaceChildren();
      pendingText = "";
    },
    onDone: (answer, sources, metadata) => {
      if (activeTurn !== item || item.dataset.finalized === "true") return;
      const status = String(metadata?.status || "completed");
      const state = status === "awaiting_approval" ? "waiting"
        : ["failed", "error"].includes(status) ? "error"
        : ["cancelled", "interrupted", "paused", "unknown"].includes(status) ? "interrupted" : "done";
      finishAssistantTurn(item, mission, answer, sources, metadata || {}, state);
    },
    onError: error => {
      if (activeTurn !== item || item.dataset.finalized === "true") return;
      const message = error?.status === 409 || error?.code === "MISSION_RUN_ALREADY_ACTIVE"
        ? "Det finns redan en aktiv körning i den här chatten. Jag startade inget nytt arbete."
        : String(error?.message || "Körningen kunde inte slutföras.");
      finishAssistantTurn(item, mission, message, null, {}, "error");
    }
  });

  if (turnId !== turnCounter || activeTurn !== item || item.dataset.finalized === "true") return;
  if (result.status === "aborted") {
    finishAssistantTurn(item, mission, "Anslutningen stängdes. Körningens slutstatus är inte bekräftad.", null, {}, "interrupted");
  } else if (result.status === "error") {
    finishAssistantTurn(item, mission, "Körningen avslutades utan ett bekräftat slutresultat.", null, {}, "error");
  }
}


async function restoreChatSession() {
  if (!activeMissionId) return;
  if (input) input.disabled = true;
  setStatus("Hämtar chatten…", "working");
  try {
    const path = "/v1/projects/" + encodeURIComponent(projectId) +
      "/missions/" + encodeURIComponent(activeMissionId) + "/chat";
    const response = await fetch(path, {
      headers: { Accept: "application/json", "x-nyaninja-project-key": projectKey },
      credentials: "same-origin",
      cache: "no-store"
    });
    if (response.status === 404) return;
    if (!response.ok) throw new Error("Chatthistoriken kunde inte hämtas.");
    const payload = await response.json();
    if (payload?.ok !== true || !Array.isArray(payload.messages)) throw new Error("Chatthistoriken hade ett ogiltigt format.");

    const log = ensureLog();
    log.replaceChildren();
    chatHistory.length = 0;
    for (const message of payload.messages) {
      if (!["user", "assistant"].includes(message?.role) || typeof message.content !== "string") continue;
      const item = addChatMessage(message.role, message.content);
      if (message.role === "assistant") {
        if (Array.isArray(message.sources)) attachSources(item, message.sources);
        if (Array.isArray(message.ownerApprovals)) {
          for (const approval of message.ownerApprovals) {
            const card = attachApprovalCard(item, approval, {
              projectId, missionId: activeMissionId, projectKey,
              onContinue: prompt => sendMessage(prompt)
            });
            if (card && message !== payload.messages[payload.messages.length - 1]) card._supersede?.();
          }
        }
      }
      chatHistory.push({ role: message.role, content: message.content });
    }
    while (chatHistory.length > 8) chatHistory.shift();
    lastUserText = [...chatHistory].reverse().find(message => message.role === "user")?.content || "";
    const title = lastUserText.replace(/\s+/g, " ").slice(0, 90);
    if (title) {
      const titleNode = $("#chatTitle");
      if (titleNode) titleNode.textContent = title;
      const projectNode = $("#projectTitle");
      if (projectNode) projectNode.textContent = title.slice(0, 60);
    }

    const pending = payload.pendingRun;
    if (pending?.status === "resume" && lastUserText) {
      const recovery = addChatMessage("assistant", "");
      recovery.dataset.state = "interrupted";
      const body = recovery.querySelector(".message-body");
      body.textContent = "Det tidigare uppdraget avbröts innan ett slutresultat kunde bekräftas. Sparade arbetsresultat finns kvar. NyaNinja startar ingenting automatiskt.";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "suggestion resume-mission";
      button.textContent = "Fortsätt samma uppdrag";
      button.addEventListener("click", () => {
        button.disabled = true;
        sendMessage(lastUserText, { resume: true });
      });
      recovery.append(button);
    } else if (pending?.status === "blocked") {
      const recovery = addChatMessage("assistant", "");
      recovery.dataset.state = "warning";
      recovery.querySelector(".message-body").textContent =
        "Flera eller motstridiga avbrutna körningar hittades. För att undvika dubbelarbete startar NyaNinja ingenting automatiskt. Historiken är bevarad.";
    }
    setStatus("Redo", "success");
  } catch (error) {
    setStatus("Historiken kunde inte läsas", "warning");
    const notice = addChatMessage("assistant", "");
    notice.querySelector(".message-body").textContent =
      String(error.message || "Chatthistoriken kunde inte hämtas. Projektfilerna är oförändrade.");
  } finally {
    if (input) input.disabled = false;
  }
}

if (form && input) {
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (form.dataset.mode === "running") {
      stopActiveTurn();
      return;
    }
    if (form.dataset.mode !== "idle") return;
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    input.style.height = "auto";
    sendMessage(text);
  });

  input.addEventListener("input", () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 160) + "px";
  });

  input.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
}

window.NyaNinjaChat = {
  renderChatMarkdown,
  createTurn,
  finishTurn,
  attachSources,
  attachActivity,
  attachPlan,
  addChatMessage,
  sendMessage,
  stopActiveTurn,
  projectId
};

setComposerMode("idle");
if (activeMissionId) restoreChatSession();
