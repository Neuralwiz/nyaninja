// State-of-the-art markdown + highlighting + inline citations
import { highlightCode } from "./highlight.js";

function escape(s) {
  return String(s || "").replace(/[&<>"']/g, c => ({ "&": "&", "<": "<", ">": ">", '"': """, "'": "&#39;" }[c]));
}

export function renderChatMarkdown(container, text, sources = []) {
  if (!container) return;
  container.innerHTML = "";
  if (!text) return;

  let processed = escape(text);
  if (sources.length) {
    processed = processed.replace(/\[(\d+)\]/g, (m, n) => {
      const i = Number(n) - 1;
      if (sources[i]) {
        return `<a class="cite" href="${escape(sources[i].url)}" target="_blank" rel="noopener" title="${escape(sources[i].title || "")}">${n}</a>`;
      }
      return m;
    });
  }

  const parts = processed.split(/```(\w*)\n([\s\S]*?)```/g);
  for (let i = 0; i < parts.length; i++) {
    if (i % 3 === 0) {
      const div = document.createElement("div");
      div.innerHTML = parts[i].replace(/\n/g, "<br>");
      container.appendChild(div);
    } else if (i % 3 === 2) {
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      code.innerHTML = highlightCode(parts[i], parts[i - 1]);
      pre.appendChild(code);
      container.appendChild(pre);
    }
  }
}