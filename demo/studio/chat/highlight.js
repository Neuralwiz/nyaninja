import { escapeHtml } from "./safe-html.js";

const KEYWORDS = {
  js: new Set("const let var function return if else for while class import export from async await try catch finally new this super typeof instanceof null undefined true false throw switch case break continue".split(" ")),
  ts: new Set("const let var function return if else for while class import export from async await try catch finally new this super typeof instanceof interface type enum implements extends public private protected readonly null undefined true false throw".split(" ")),
  py: new Set("def class return if elif else for while import from as try except finally with async await True False None self pass break continue lambda yield raise".split(" ")),
  json: new Set(["true", "false", "null"])
};

function languageKey(language) {
  const value = String(language || "").toLowerCase();
  if (["javascript", "mjs", "cjs", "jsx"].includes(value)) return "js";
  if (["typescript", "tsx"].includes(value)) return "ts";
  if (["python", "py"].includes(value)) return "py";
  return value;
}

export function highlightCode(source, language = "") {
  const text = String(source ?? "");
  if (!text) return "";
  const lang = languageKey(language);
  const keywords = KEYWORDS[lang];
  const tokenPattern = /(\/\/[^\n]*|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$]*\b)/g;
  let output = "";
  let cursor = 0;
  for (const match of text.matchAll(tokenPattern)) {
    const token = match[0];
    output += escapeHtml(text.slice(cursor, match.index));
    let cls = "";
    if (token.startsWith("//") || (lang === "py" && token.startsWith("#"))) cls = "cm";
    else if (/^["'`]/.test(token)) cls = "str";
    else if (/^\d/.test(token)) cls = "num";
    else if (keywords?.has(token)) cls = "kw";
    output += cls ? `<span class="${cls}">${escapeHtml(token)}</span>` : escapeHtml(token);
    cursor = match.index + token.length;
  }
  output += escapeHtml(text.slice(cursor));
  return output;
}
