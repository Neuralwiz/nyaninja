import { renderChatMarkdown } from "./chat/markdown.js";
import {
  createTurn, finishTurn, attachSources, attachActivity, attachPlan,
  addRegenerate, attachReasoning, attachToolCard
} from "./chat/turns.js";
import { streamChat } from "./chat/stream.js";
import { attachAssetCard } from "./chat/assets.js";
import { attachFilePreview } from "./chat/preview.js";
import { createMissionStatus } from "./chat/mission.js";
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
let lastUserText = "";
let turnCounter = 0;
chatLog?.classList.add("active");

function setStatus(label, tone = "success") {
  const state = $("#headerOperatorState");
  if (!state) return;
  state.dataset.tone = tone;
  const span = state.querySelector("span");
  if (span) span.textContent = String(label || "Redo");
}

function ensureLog() {
  if (!chatLog) chatLog = $("#chatLog");
  return chatLog;
}

function addChatMessage(role, content, { streaming = false } = {}) {
  const log = ensureLog();
  if (!log) return null;
  const item = document.createElement("article");
  item.className = `message chat-message ${role} message-${role}`;
  const body = document.createElement("div");
  body.className = "message-body";
  if (content) renderChatMarkdown(body, content);
  item.append(body);
  if (streaming) createTurn(item);
  else finishTurn(item, { state: "done" });
  log.append(item);
  log.scrollTop = log.scrollHeight;
  return item;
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

function finishAssistantTurn(item, mission, finalText, sources, state = "done") {
  if (!item || item.dataset.finalized === "true") return;
  item.dataset.finalized = "true";
  if (finalText !== undefined) renderTurnText(item, finalText);
  if (sources) attachSources(item, sources);
  attachCodeCopy(item);
  finishTurn(item, { state });
  if (state === "done") {
    addRegenerate(item, () => sendMessage(lastUserText));
    attachSuggestions(item, defaultSuggestions(lastUserText));
  }
  mission?.update({ type: state === "done" ? "done" : state === "error" ? "error" : "interrupted" });
  if (activeTurn === item) {
    activeTurn = null;
    activeController = null;
    activeMission = null;
    setComposerMode("idle");
    setStatus(state === "done" ? "Redo" : state === "error" ? "Fel" : "Avbruten",
      state === "done" ? "success" : state === "error" ? "error" : "warning");
  }
}

function setComposerMode(mode) {
  if (!form || !sendButton) return;
  form.dataset.mode = mode;
  sendButton.setAttribute("aria-label", mode === "running" ? "Stoppa agenten" : "Skicka");
  const label = sendButton.querySelector(".send-label");
  if (label) label.textContent = mode === "running" ? "Stoppa" : "Skicka";
}

function stopActiveTurn() {
  if (!activeController) return;
  activeController.abort();
}

async function sendMessage(rawText) {
  const text = String(rawText ?? "").trim();
  if (!text) return;
  if (activeController) {
    const previous = activeTurn;
    activeController.abort();
    if (previous) {
      activeMission?.update({ type: "interrupted" });
      finishTurn(previous, { state: "interrupted" });
      previous.dataset.finalized = "true";
    }
  }

  lastUserText = text;
  addChatMessage("user", text);
  const item = addChatMessage("assistant", "", { streaming: true });
  if (!item) {
    setStatus("Chatten kunde inte starta", "error");
    return;
  }

  const controller = new AbortController();
  const turnId = ++turnCounter;
  activeController = controller;
  activeTurn = item;
  const mission = createMissionStatus(item);
  activeMission = mission;
  mission.update({ type: "thinking" });
  setComposerMode("running");
  setStatus("Arbetar…", "working");

  let pendingText = "";
  let framePending = false;
  const paint = textValue => {
    pendingText = textValue;
    if (framePending) return;
    framePending = true;
    requestAnimationFrame(() => {
      framePending = false;
      if (activeTurn === item && item.dataset.finalized !== "true") renderTurnText(item, pendingText);
    });
  };

  const result = await streamChat({
    message: text,
    signal: controller.signal,
    onDelta: fullText => paint(fullText),
    onActivity: event => {
      if (activeTurn !== item || item.dataset.finalized === "true") return;
      mission.update(event);
      if (event.reasoning) attachReasoning(item, event.reasoning);
      if (event.plan) attachPlan(item, event.plan);
      if (event.asset) attachAssetCard(item, event.asset);
      if (event.file || event.diff) attachFilePreview(item, event.file || event);
      if (event.tool || event.name) attachToolCard(item, event);
      if (event.activity || event.label || event.detail || event.type) attachActivity(item, event.activity || event);
      scrollIfNearBottom(ensureLog());
    },
    onDone: (fullText, sources) => {
      if (activeTurn !== item || item.dataset.finalized === "true") return;
      finishAssistantTurn(item, mission, fullText, sources, "done");
    },
    onError: error => {
      if (activeTurn !== item || item.dataset.finalized === "true") return;
      const isInterrupted = /anslutningen stängdes|network|failed to fetch/i.test(String(error?.message || ""));
      const message = isInterrupted
        ? "Anslutningen bröts innan ett bekräftat slutresultat kom tillbaka. Utfallet är därför osäkert – kontrollera projektets senaste status innan du startar om arbetet."
        : `Jag kunde inte slutföra körningen: ${error?.message || "okänt fel"}`;
      finishAssistantTurn(item, mission, message, null, isInterrupted ? "interrupted" : "error");
    }
  });

  if (turnId !== turnCounter || activeTurn !== item || item.dataset.finalized === "true") return;
  if (result.status === "aborted") {
    finishAssistantTurn(item, mission, "Körningen stoppades. Inget slutresultat har bekräftats.", null, "interrupted");
  } else if (result.status === "error") {
    finishAssistantTurn(item, mission, "Körningen avslutades utan ett bekräftat slutresultat.", null, "error");
  }
}

if (form && input) {
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (form.dataset.mode === "running") {
      stopActiveTurn();
      return;
    }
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
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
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
  stopActiveTurn
};

setComposerMode("idle");
