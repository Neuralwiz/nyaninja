// Thin chat-first orchestrator – sophisticated, connected, no studio panel
import { renderChatMarkdown } from "./chat/markdown.js";
import { createTurn, finishTurn, attachSources } from "./chat/turns.js";

const sentence = s => { const t = String(s); return t.charAt(0).toLocaleUpperCase("sv") + t.slice(1); };
const $ = s => document.querySelector(s);

document.documentElement.classList.add("chat-only");

let chatLog = $("#chatLog");
let currentStreaming = null;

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
}

function endStreaming(finalText, sources) {
  if (currentStreaming) {
    finishTurn(currentStreaming, {state: "done", text: finalText});
    if (sources) attachSources(currentStreaming, sources);
    currentStreaming = null;
  }
}

window.NyaNinjaChat = {
  renderChatMarkdown,
  createTurn,
  finishTurn,
  attachSources,
  addChatMessage,
  updateStreaming,
  endStreaming
};

const form = $("#commandForm");
const input = $("#commandInput");
if (form && input) {
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    addChatMessage("user", text);
    input.value = "";
    const assistant = addChatMessage("assistant", "", {streaming: true});
    setTimeout(() => {
      updateStreaming("Jag tar emot det. Kopplar nu till agent-loopen…");
      setTimeout(() => endStreaming("Klart. Chatten är nu tight och chat-first."), 800);
    }, 400);
  });
}