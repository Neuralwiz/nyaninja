// Thin chat-first orchestrator – real SSE + WebRTC ready
import { renderChatMarkdown } from "./chat/markdown.js";
import { createTurn, finishTurn, attachSources } from "./chat/turns.js";
import { streamChat } from "./chat/stream.js";
import { startVoiceSession } from "./chat/webrtc.js";

const sentence = s => { const t = String(s); return t.charAt(0).toLocaleUpperCase("sv") + t.slice(1); };
const $ = s => document.querySelector(s);

document.documentElement.classList.add("chat-only");

let chatLog = $("#chatLog");
let currentStreaming = null;
let abortCtrl = null;

function addChatMessage(role, content, {streaming = false, sources = null} = {}) {
  if (!chatLog) chatLog = $("#chatLog");
  const item = document.createElement("div");
  item.className = `message message-${role}`;
  item.innerHTML = `<div class="message-body"></div>`;
  const body = item.querySelector(".message-body");
  if (content) renderChatMarkdown(body, content);
  if (streaming) {
    createTurn(item);
    currentStreaming = item;
  } else {
    finishTurn(item, {state: "done", text: content});
  }
  if (sources) attachSources(item, sources);
  chatLog.appendChild(item);
  chatLog.scrollTop = chatLog.scrollHeight;
  return item;
}

function updateStreaming(text) {
  if (!currentStreaming) return;
  const body = currentStreaming.querySelector(".message-body");
  if (body) renderChatMarkdown(body, text);
  chatLog.scrollTop = chatLog.scrollHeight;
}

function endStreaming(finalText, sources) {
  if (currentStreaming) {
    finishTurn(currentStreaming, {state: "done", text: finalText});
    if (sources) attachSources(currentStreaming, sources);
    currentStreaming = null;
  }
}

async function sendMessage(text) {
  if (!text) return;
  addChatMessage("user", text);
  abortCtrl?.abort();
  abortCtrl = new AbortController();
  addChatMessage("assistant", "", {streaming: true});
  await streamChat({
    message: text,
    signal: abortCtrl.signal,
    onDelta: updateStreaming,
    onDone: (full, sources) => endStreaming(full, sources),
    onError: (err) => endStreaming(`Fel: ${err.message}`)
  });
}

window.NyaNinjaChat = {
  renderChatMarkdown, createTurn, finishTurn, attachSources,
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
    sendMessage(text);
  });
}

const voiceBtn = document.createElement("button");
voiceBtn.type = "button";
voiceBtn.textContent = "Röst";
voiceBtn.className = "suggestion";
voiceBtn.style.marginLeft = "8px";
voiceBtn.onclick = async () => {
  const session = await startVoiceSession({
    onTranscript: (t) => console.log("transcript", t),
    onAgentAudio: (a) => console.log("agent audio", a)
  });
  voiceBtn.textContent = "Stoppa röst";
  voiceBtn.onclick = () => { session.stop(); voiceBtn.textContent = "Röst"; };
};
if (form) form.appendChild(voiceBtn);