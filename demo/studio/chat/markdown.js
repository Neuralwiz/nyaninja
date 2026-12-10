// NyaNinja chat markdown + syntax highlighting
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

export function renderChatMarkdown(container, text) {
  container.innerHTML = text || "";
}