export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

export function safeHttpUrl(value, { allowRelative = false } = {}) {
  if (typeof value !== "string" || value.length > 4096) return null;
  const raw = value.trim();
  if (!raw || /[\u0000-\u001f\u007f]/.test(raw)) return null;
  try {
    const url = new URL(raw, location.origin);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!allowRelative && !/^https?:\/\//i.test(raw)) return null;
    if (url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}
