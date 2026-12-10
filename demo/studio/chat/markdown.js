// NyaNinja chat markdown + syntax highlighting (Grok-grade)
export function highlightCode(source, language) {
  if (!source) return source;
  const lang = (language || "").toLowerCase();
  let html = source
    .replace(/&/g, "&").replace(/</g, "<").replace(/>/g, ">");
  if (["js", "javascript", "ts", "typescript", "jsx", "tsx"].includes(lang)) {
    html = html
      .replace(/\b(const|let|var|function|return|if|else|for|while|class|import|export|from|async|await|try|catch|new|this|super|typeof|instanceof)\b/g, '<span class="kw">$1</span>')
      .replace(/(\/\/.*$)/gm, '<span class="cm">$1</span>')
      .replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)/g, '<span class="str">$1</span>')
      .replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="num">$1</span>');
  } else if (["py", "python"].includes(lang)) {
    html = html
      .replace(/\b(def|class|return|if|elif|else|for|while|import|from|as|try|except|with|async|await|True|False|None|self)\b/g, '<span class="kw">$1</span>')
      .replace(/(#.*$)/gm, '<span class="cm">$1</span>')
      .replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g, '<span class="str">$1</span>');
  } else if (["html", "htm", "xml", "css"].includes(lang)) {
    html = html
      .replace(/(<\/?[\w-]+)/g, '<span class="tag">$1</span>')
      .replace(/(\s[\w-]+=)/g, '<span class="attr">$1</span>');
  }
  return html;
}

export function renderChatMarkdown(container, text) {
  if (!container) return;
  container.innerHTML = "";
  if (!text) return;
  const parts = text.split(/```(\w*)\n([\s\S]*?)```/g);
  for (let i = 0; i < parts.length; i++) {
    if (i % 3 === 0) {
      const div = document.createElement("div");
      div.textContent = parts[i];
      container.appendChild(div);
    } else if (i % 3 === 1) {
    } else {
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      code.innerHTML = highlightCode(parts[i], parts[i-1]);
      pre.appendChild(code);
      container.appendChild(pre);
    }
  }
}