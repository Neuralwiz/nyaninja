// State-of-the-art markdown + highlighting + inline citations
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
  }
  return html;
}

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