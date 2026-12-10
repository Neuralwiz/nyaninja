import { highlightCode } from "./highlight.js";

export function attachFilePreview(item, file) {
  if (!item || !file) return;
  let group = item.querySelector(".file-previews");
  if (!group) {
    group = document.createElement("div");
    group.className = "file-previews";
    item.insertBefore(group, item.querySelector(".message-body"));
  }
  const card = document.createElement("section");
  card.className = "file-preview";
  const head = document.createElement("div");
  head.className = "file-head";
  const name = document.createElement("span");
  name.className = "file-name";
  name.textContent = String(file.path || file.name || "fil");
  const language = document.createElement("span");
  language.className = "file-lang";
  language.textContent = String(file.language || file.lang || "");
  head.append(name, language);
  const pre = document.createElement("pre");
  pre.className = "file-body";
  const code = document.createElement("code");
  const diff = file.diff || (file.type === "diff" ? file.content : null);
  if (diff) {
    for (const line of String(diff).split("\n")) {
      const span = document.createElement("span");
      span.className = line.startsWith("+") ? "diff-add" : line.startsWith("-") ? "diff-del" : "";
      span.textContent = line + "\n";
      code.append(span);
    }
  } else {
    code.innerHTML = highlightCode(file.content || "", file.language || file.lang || "");
  }
  pre.append(code);
  card.append(head, pre);
  group.append(card);
}
