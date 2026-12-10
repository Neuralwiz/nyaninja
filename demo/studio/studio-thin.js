// NOT THE ACTIVE STUDIO ENTRYPOINT.
// demo/studio/index.html loads studio.js as the single production runtime.
// This alternate chat-first shell is not wired into the live UI; port any useful feature into studio.js
// and its real browser smoke tests before considering this file for activation.
// State-of-the-art chat-first orchestrator – plan, regenerate, status
import { renderChatMarkdown } from "./chat/markdown.js";
import { createTurn, finishTurn, attachSources, attachActivity, attachPlan, addRegenerate, attachReasoning, attachToolCard } from "./chat/turns.js";
import { streamChat } from "./chat/stream.js";
import { startVoiceSession } from "./chat/webrtc.js";
import { attachAssetCard } from "./chat/assets.js";
import { attachFilePreview } from "./chat/preview.js";
import { createMissionStatus } from "./chat/mission.js";
import { attachSuggestions, attachCodeCopy, defaultSuggestions } from "./chat/suggestions.js";
import { updateGameLoop } from "./chat/game-loop.js";
import { attachProjectIntel } from "./chat/project-intel.js";

const $ = s => document.querySelector(s);
document.documentElement.classList.add("chat-only");

let chatLog = $("#chatLog");
let currentStreaming = null;
let abortCtrl = null;
let lastUserText = "";
let mission = null;

function initMission() {
  if (mission) return;
  const mount = document.querySelector("#commandForm")?.parentElement || document.body;
  mission = createMissionStatus(mount);
}
function ensureLog() {
  if (!chatLog) chatLog = $("#chatLog");
  return chatLog;
}

function setStatus(text, tone = "success") {
  const el = $("#headerOperatorState");
  if (!el) return;
  el.dataset.tone = tone;
  const span = el.querySelector("span");
  if (span) span.textContent = text;
}

function addChatMessage(role, content, {streaming = false, sources = null} = {}) {
  const log = ensureLog();
  const item = document.createElement("div");
  item.className = `message message-${role}`;
  item.innerHTML = `<div class="message-body"></div>`;
  const body = item.querySelector(".message-body");
  if (content) renderChatMarkdown(body, content);
  if (streaming) {
    createTurn(item);
    currentStreaming = item;
  } else {
    finishTurn(item, {state: "done"});
  }
  if (sources) attachSources(item, sources);
  log.appendChild(item);
  log.scrollTop = log.scrollHeight;
  return item;
}

function updateStreaming(text) {
  if (!currentStreaming) return;
  const body = currentStreaming.querySelector(".message-body");
  if (body) renderChatMarkdown(body, text);
  ensureLog().scrollTop = ensureLog().scrollHeight;
}

function endStreaming(finalText, sources) {
  if (!currentStreaming) return;
  const body = currentStreaming.querySelector(".message-body");
  if (body && finalText) renderChatMarkdown(body, finalText, sources);
  attachCodeCopy(currentStreaming);
  finishTurn(currentStreaming, {state: "done"});
  if (sources) attachSources(currentStreaming, sources);
  addRegenerate(currentStreaming, () => sendMessage(lastUserText));
  attachSuggestions(currentStreaming, defaultSuggestions(lastUserText));
  currentStreaming = null;
  setStatus("Redo");
  showStop(false);
}

// ——— Workspace / live preview (state-of-the-art) ———
const workspacePanel = $("#workspacePanel");
const workspaceToggle = $("#workspaceToggle");
const workspaceClose = $("#workspaceClose");
const workspacePreview = $("#workspacePreview");
const workspaceEmpty = document.querySelector(".workspace-empty");
const workspaceStatus = $("#workspaceStatus");

let currentPreviewUrl = null;
let liveReloadTimer = null;
let cssHotTimer = null;
let statusTimer = null;

function setWorkspaceStatus(text, state = "idle") {
  if (!workspaceStatus) return;
  workspaceStatus.textContent = text;
  workspaceStatus.dataset.state = state;
  if (statusTimer) clearTimeout(statusTimer);
  if (state !== "idle") {
    statusTimer = setTimeout(() => setWorkspaceStatus("Live", "live"), 1400);
  }
}

function setWorkspaceOpen(open) {
  if (!workspacePanel || !workspaceToggle) return;
  workspacePanel.hidden = !open;
  workspaceToggle.setAttribute("aria-pressed", String(open));
  workspaceToggle.textContent = open ? "Dölj arbetsyta" : "Visa arbetsyta";
  document.body.classList.toggle("workspace-open", open);
  if (open && currentPreviewUrl) setWorkspaceStatus("Live", "live");
}

function previewSrc(url) {
  const wrapper = new URL("./preview-frame.html", location.href);
  wrapper.searchParams.set("src", url);
  return wrapper.toString();
}

function showGamePreview(url) {
  if (!workspacePreview || !url) return;
  if (workspaceEmpty) workspaceEmpty.hidden = true;
  workspacePreview.hidden = false;
  currentPreviewUrl = url;
  workspacePreview.src = previewSrc(url);
  setWorkspaceOpen(true);
  setWorkspaceStatus("Laddar spelet…", "loading");
}

function reloadPreview() {
  if (!currentPreviewUrl || !workspacePreview || workspacePreview.hidden) return;
  setWorkspaceStatus("Laddar om…", "reloading");
  workspacePreview.src = previewSrc(currentPreviewUrl);
}

function hotReloadCSS() {
  if (!workspacePreview || workspacePreview.hidden) return;
  setWorkspaceStatus("CSS uppdateras", "css");
  try {
    workspacePreview.contentWindow?.postMessage({
      type: "nyaninja:css-hot-reload",
      timestamp: Date.now()
    }, "*");
  } catch {}
  workspacePanel?.classList.add("is-css-updating");
  setTimeout(() => workspacePanel?.classList.remove("is-css-updating"), 700);
}

function scheduleLiveReload() {
  if (liveReloadTimer) clearTimeout(liveReloadTimer);
  liveReloadTimer = setTimeout(() => {
    reloadPreview();
    liveReloadTimer = null;
  }, 380);
}

function scheduleCssHotReload() {
  if (cssHotTimer) clearTimeout(cssHotTimer);
  cssHotTimer = setTimeout(() => {
    hotReloadCSS();
    cssHotTimer = null;
  }, 160);
}

function clearGamePreview() {
  if (liveReloadTimer) { clearTimeout(liveReloadTimer); liveReloadTimer = null; }
  if (cssHotTimer) { clearTimeout(cssHotTimer); cssHotTimer = null; }
  if (statusTimer) { clearTimeout(statusTimer); statusTimer = null; }
  currentPreviewUrl = null;
  if (workspacePreview) {
    workspacePreview.hidden = true;
    workspacePreview.src = "";
  }
  if (workspaceEmpty) workspaceEmpty.hidden = false;
  setWorkspaceStatus("Redo", "idle");
}

function isCssChange(evt) {
  if (!evt) return false;
  const path = String(evt.path || evt.file?.path || evt.file?.name || "").toLowerCase();
  const type = String(evt.type || evt.event || evt.tool || evt.name || "").toLowerCase();
  return path.endsWith(".css") || path.endsWith(".scss") || path.endsWith(".less") ||
         type.includes("css") || type.includes("style") || type.includes("stylesheet");
}

function shouldLiveReload(evt) {
  if (!evt) return false;
  const type = String(evt.type || evt.event || evt.tool || evt.name || "").toLowerCase();
  return type.includes("file") || type.includes("write") || type.includes("build") ||
         type.includes("artifact") || type.includes("compile") || type.includes("update") ||
         evt.file || evt.diff || evt.path || evt.artifactDigest;
}

/** Pull a playable URL from any shape the backend may emit (signed capability, artifact, preview). */
function extractPlayableUrl(evt) {
  if (!evt || typeof evt !== "object") return null;
  const direct = evt.artifactUrl || evt.previewUrl || evt.url || evt.signedUrl || evt.capabilityUrl;
  if (typeof direct === "string" && direct.startsWith("http")) return direct;
  const nested = evt.artifact?.url || evt.artifact?.previewUrl || evt.preview?.url || evt.evidence?.previewUrl || evt.evidence?.artifactUrl;
  if (typeof nested === "string" && nested.startsWith("http")) return nested;
  // Look one level deeper for common keys
  for (const key of ["artifact", "preview", "evidence", "result", "output"]) {
    const obj = evt[key];
    if (obj && typeof obj === "object") {
      const u = obj.artifactUrl || obj.previewUrl || obj.url || obj.signedUrl;
      if (typeof u === "string" && u.startsWith("http")) return u;
    }
  }
  return null;
}

workspaceToggle?.addEventListener("click", () => setWorkspaceOpen(workspacePanel.hidden));
workspaceClose?.addEventListener("click", () => setWorkspaceOpen(false));

workspacePreview?.addEventListener("load", () => {
  if (currentPreviewUrl) setWorkspaceStatus("Live", "live");
});

async function sendMessage(text) {
  if (!text?.trim()) return;
  lastUserText = text;
  addChatMessage("user", text);
  abortCtrl?.abort();
  abortCtrl = new AbortController();
  setStatus("Tänker…", "working");
  initMission();
  mission?.update({ type: "thinking" });
  showStop(true);
  addChatMessage("assistant", "", {streaming: true});
  await streamChat({
    message: text,
    signal: abortCtrl.signal,
    onDelta: updateStreaming,
    onActivity: (evt) => {
      mission?.update(evt);
      updateGameLoop(currentStreaming, evt);
      attachProjectIntel(currentStreaming, evt);

      const playable = extractPlayableUrl(evt);
      if (playable) {
        showGamePreview(playable);
      } else if (currentPreviewUrl && isCssChange(evt)) {
        scheduleCssHotReload();
      } else if (currentPreviewUrl && shouldLiveReload(evt)) {
        scheduleLiveReload();
      }

      if (!currentStreaming) return;
      if (evt.reasoning) attachReasoning(currentStreaming, evt.reasoning);
      else if (evt.plan) attachPlan(currentStreaming, evt.plan);
      else if (evt.asset) attachAssetCard(currentStreaming, evt.asset);
      else if (evt.file || evt.diff) attachFilePreview(currentStreaming, evt.file || evt);
      else if (evt.tool || evt.name) attachToolCard(currentStreaming, evt);
      else attachActivity(currentStreaming, evt);
    },
    onDone: (full, sources) => { mission?.update({ type: "done" }); endStreaming(full, sources); },
    onError: (err) => {
      mission?.update({ type: "error", detail: err.message });
      endStreaming(`Något gick fel: ${err.message}`);
      setStatus("Fel", "error");
    }
  });
}

window.NyaNinjaChat = {
  renderChatMarkdown, createTurn, finishTurn, attachSources, attachActivity, attachPlan,
  addChatMessage, updateStreaming, endStreaming, sendMessage, startVoiceSession,
  showGamePreview, clearGamePreview, setWorkspaceOpen, reloadPreview, hotReloadCSS
};

const form = $("#commandForm");
const input = $("#commandInput");
let stopBtn = null;
function showStop(show) {
  if (!form) return;
  if (show && !stopBtn) {
    stopBtn = document.createElement("button");
    stopBtn.type = "button";
    stopBtn.className = "suggestion stop-btn";
    stopBtn.textContent = "Stoppa";
    stopBtn.style.marginLeft = "8px";
    stopBtn.onclick = () => abortCtrl?.abort();
    form.appendChild(stopBtn);
  }
  if (stopBtn) stopBtn.style.display = show ? "" : "none";
}

function showEmptyState() {
  const log = ensureLog();
  if (log.children.length) return;
  const empty = document.createElement("div");
  empty.className = "empty-state";
  empty.innerHTML = `
    <div class="empty-title">Vad vill du bygga?</div>
    <div class="empty-suggestions">
      <button type="button" class="suggestion" data-prompt="Gör ett enkelt plattformsspel">Plattformsspel</button>
      <button type="button" class="suggestion" data-prompt="Förklara hur det här projektet fungerar">Förklara projektet</button>
      <button type="button" class="suggestion" data-prompt="Bygg en liten todo-app">Todo-app</button>
    </div>
  `;
  empty.querySelectorAll("button").forEach(btn => {
    btn.onclick = () => sendMessage(btn.dataset.prompt);
  });
  log.appendChild(empty);
}

function resetToStart() {
  abortCtrl?.abort();
  abortCtrl = null;
  currentStreaming = null;
  lastUserText = "";
  const log = ensureLog();
  log.innerHTML = "";
  setStatus("Redo");
  showStop(false);
  clearGamePreview();
  setWorkspaceOpen(false);
  showEmptyState();
  const title = $("#chatTitle");
  if (title) title.textContent = "Ny chatt";
  const project = $("#projectTitle");
  if (project) project.textContent = "Nytt projekt";
}

function wireLogo() {
  const brand = document.querySelector(".studio-brand");
  if (!brand) return;
  brand.style.cursor = "pointer";
  brand.title = "Ny chatt";
  brand.onclick = (e) => {
    e.preventDefault();
    resetToStart();
  };
}

showEmptyState();
wireLogo();

if (form && input) {
  form.addEventListener("submit", (e) => {
    e.preventDefault();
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
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
}

if (form && !form.querySelector(".voice-btn")) {
  const voiceBtn = document.createElement("button");
  voiceBtn.type = "button";
  voiceBtn.className = "suggestion voice-btn";
  voiceBtn.textContent = "Röst";
  voiceBtn.style.marginLeft = "8px";
  let session = null;
  voiceBtn.onclick = async () => {
    if (session) {
      session.stop();
      session = null;
      voiceBtn.textContent = "Röst";
      return;
    }
    session = await startVoiceSession({});
    voiceBtn.textContent = "Stoppa";
  };
  form.appendChild(voiceBtn);
}
