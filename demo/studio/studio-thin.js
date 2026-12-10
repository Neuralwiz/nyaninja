// Thin orchestrator – chat-first, no separate studio panel
import { renderChatMarkdown } from "./chat/markdown.js";
import { createTurn, finishTurn } from "./chat/turns.js";

const sentence = s => { const t = String(s); return t.charAt(0).toLocaleUpperCase("sv") + t.slice(1); };
const $ = s => document.querySelector(s);

document.documentElement.classList.add("chat-only");

function addChatMessage(role, content, {streaming = false} = {}) {
  if (streaming) {
    const item = document.createElement("div");
    createTurn(item);
    return item;
  }
}

window.NyaNinjaChat = { renderChatMarkdown, createTurn, finishTurn, addChatMessage };