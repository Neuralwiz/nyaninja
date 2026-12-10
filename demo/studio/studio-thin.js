// State-of-the-art chat-first orchestrator
import { renderChatMarkdown } from "./chat/markdown.js";
import { createTurn, finishTurn, attachSources, attachActivity } from "./chat/turns.js";
import { streamChat } from "./chat/stream.js";
import { startVoiceSession } from "./chat/webrtc.js";

const $ = s => document.querySelector(s);
document.documentElement.classList.add("chat-only");

let chatLog = $("#chatLog");
let currentStreaming = null;
let abortCtrl = null;

function ensureLog() {
  if (!chatLog) chatLog = $("#chatLog");
  return chatLog;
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
  if (body && finalText) renderChatMarkdown(body, finalText);
  finishTurn(currentStreaming, {state: "done"});
  if (sources) attachSources(currentStreaming, sources);
  currentStreaming = null;
}

async function sendMessage(text) {
  if (!text?.trim()) return;
  addChatMessage("user", text);
  abortCtrl?.abort();
  abortCtrl = new AbortController();
  addChatMessage("assistant", "", {streaming: true});
  await streamChat({
    message: text,
    signal: abortCtrl.signal,
    onDelta: updateStreaming,
    onActivity: (evt) => {
      if (currentStreaming) attachActivity(currentStreaming, evt);
    },
    onDone: (full, sources) => endStreaming(full, sources),
    onError: (err) => endStreaming(`Något gick fel: ${err.message}`)
  });
}

window.NyaNinjaChat = {
  renderChatMarkdown, createTurn, finishTurn, attachSources, attachActivity,
  addChatMessage, updateStreaming, endStreaming, sendMessage, startVoiceSession
};

const form = $("#commandForm");
const input = $("#commandInput");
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
    session = await startVoiceSession({
      onTranscript: (t) => console.log("transcript", t),
      onAgentAudio: (a) => console.log("agent audio", a)
    });
    voiceBtn.textContent = "Stoppa";
  };
  form.appendChild(voiceBtn);
}