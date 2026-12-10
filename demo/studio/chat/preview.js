// Inline file and code previews
export function attachFilePreview(item, file) {
  if (!item || !file) return;
  let group = item.querySelector(".file-previews");
  if (!group) {
    group = document.createElement("div");
    group.className = "file-previews";
    item.insertBefore(group, item.querySelector(".message-body"));
  }
  const card = document.createElement("div");
  card.className = "file-preview";
  const isDiff = file.diff || file.type === "diff";
  card.innerHTML = `
    <div class="file-head">
      <span class="file-name">${esc(file.path || file.name || "fil")}</span>
      <span class="file-lang">${esc(file.language || file.lang || "")}</span>
    </div>
    <pre class="file-body"><code>${isDiff ? renderDiff(file.diff || file.content) : highlight(file.content || "", file.language)}</code></pre>
  `;
  group.appendChild(card);
}

function highlight(src, lang) {
  if (!src) return "";
  let html = String(src).replace(/&/g, "&").replace(/</g, "<").replace(/>/g, ">");
  const l = (lang || "").toLowerCase();
  if (["js", "ts", "jsx", "tsx"].includes(l)) {
    html = html.replace(/\b(const|let|function|return|if|else|import|export|from|async|await)\b/g, '<span class="kw">$1</span>');
  }
  return html;
}

function renderDiff(diff) {
  if (!diff) return "";
  return String(diff).split("\n").map(line => {
    const escLine = line.replace(/&/g, "&").replace(/</g, "<");
    if (line.startsWith("+")) return `<span class="diff-add">${escLine}</span>`;
    if (line.startsWith("-")) return `<span class="diff-del">${escLine}</span>`;
    return escLine;
  }).join("\n");
}

function esc(s) {
  return String(s || "").replace(/[&<>"']/g, c => ({ "&": "&", "<": "<", ">": ">", '"': """, "'": "&#39;" }[c]));
}