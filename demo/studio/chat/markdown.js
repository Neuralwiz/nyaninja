import { highlightCode } from "./highlight.js";
import { safeHttpUrl } from "./safe-html.js";

function appendInline(parent, text, sources) {
  const pattern = /(\[(\d+)\])|(https?:\/\/[^\s<>()]+)|(`[^`\n]+`)|\*\*([^*\n]+)\*\*/g;
  const value = String(text);
  let cursor = 0;
  for (const match of value.matchAll(pattern)) {
    parent.append(document.createTextNode(value.slice(cursor, match.index)));
    if (match[2] && sources?.[Number(match[2]) - 1]) {
      const source = sources[Number(match[2]) - 1];
      const url = safeHttpUrl(source.url);
      if (url) {
        const link = document.createElement("a");
        link.className = "cite";
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = match[2];
        link.title = String(source.title || "Källa");
        parent.append(link);
      } else parent.append(document.createTextNode(match[1]));
    } else if (match[3]) {
      const url = safeHttpUrl(match[3]);
      if (url) {
        const link = document.createElement("a");
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = match[3];
        parent.append(link);
      } else parent.append(document.createTextNode(match[3]));
    } else if (match[4]) {
      const code = document.createElement("code");
      code.textContent = match[4].slice(1, -1);
      parent.append(code);
    } else if (match[5]) {
      const strong = document.createElement("strong");
      strong.textContent = match[5];
      parent.append(strong);
    }
    cursor = match.index + match[0].length;
  }
  parent.append(document.createTextNode(value.slice(cursor)));
}

export function renderChatMarkdown(container, text, sources = []) {
  if (!container) return;
  container.replaceChildren();
  const input = String(text ?? "");
  if (!input) return;
  const blocks = input.split(/```([^\n`]*)\n([\s\S]*?)```/g);
  for (let index = 0; index < blocks.length; index += 3) {
    const prose = blocks[index] || "";
    if (prose) {
      prose.split("\n").forEach((line, lineIndex) => {
        if (lineIndex) container.append(document.createElement("br"));
        appendInline(container, line, sources);
      });
    }
    if (index + 2 < blocks.length) {
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      const language = blocks[index + 1].trim().toLowerCase();
      code.className = language ? `language-${language}` : "";
      code.innerHTML = highlightCode(blocks[index + 2], language);
      pre.append(code);
      container.append(pre);
    }
  }
}
