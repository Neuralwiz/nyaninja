// Shared state-of-the-art highlighter
const KEYWORDS = {
  js: /\b(const|let|var|function|return|if|else|for|while|class|import|export|from|async|await|try|catch|new|this|super|typeof|instanceof|null|undefined|true|false)\b/g,
  ts: /\b(const|let|var|function|return|if|else|for|while|class|import|export|from|async|await|try|catch|new|this|super|typeof|instanceof|interface|type|enum|implements|extends|public|private|protected|readonly|null|undefined|true|false)\b/g,
  py: /\b(def|class|return|if|elif|else|for|while|import|from|as|try|except|with|async|await|True|False|None|self|pass|break|continue|lambda|yield)\b/g,
  html: /(<\/?[\w-]+|>)/g
};

export function highlightCode(source, language = "") {
  if (!source) return "";
  let html = String(source)
    .replace(/&/g, "&")
    .replace(/</g, "<")
    .replace(/>/g, ">");
  const lang = language.toLowerCase();
  const kw = KEYWORDS[lang] || KEYWORDS[lang.slice(0, 2)];
  if (kw) html = html.replace(kw, '<span class="kw">$1</span>');
  html = html
    .replace(/(\/\/.*$|#.*$)/gm, '<span class="cm">$1</span>')
    .replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)/g, '<span class="str">$1</span>')
    .replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="num">$1</span>');
  return html;
}