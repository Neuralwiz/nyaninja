(() => {
const STATUS = {
  ready: "Redo", attention: "Behöver dig", blocked: "Väntar på underlag",
  waiting: "Väntar", working: "Arbetar", watching: "Bevakar"
};
let opened = false, loading = false, timer = null, returnFocus = null;

function context() { return window.nyaNinjaProjectContext || null; }
function text(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = String(value ?? "");
  return node;
}
function headers(json = false) {
  const ctx = context();
  return {
    accept: "application/json",
    "x-nyaninja-project-key": ctx?.projectAccessKey || "",
    ...(json ? { "content-type": "application/json" } : {})
  };
}
async function api(path, { method = "GET", body = null } = {}) {
  const ctx = context();
  if (!ctx) throw new Error("PROJECT_CONTEXT_MISSING");
  const response = await fetch("/v1/projects/" + encodeURIComponent(ctx.projectId) + path, {
    method, credentials: "same-origin", cache: "no-store", headers: headers(Boolean(body)),
    body: body ? JSON.stringify(body) : undefined
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok !== true) throw new Error(payload.error || "FINANCE_UNAVAILABLE");
  return payload;
}
function setStatus(message) { document.querySelector("#financeStatus").textContent = message || ""; }
function close() {
  opened = false;
  document.querySelector("#financePanel").hidden = true;
  document.querySelector("#financeBackdrop").hidden = true;
  document.querySelector("#financeToggle").setAttribute("aria-expanded", "false");
  clearInterval(timer); timer = null;
  if (returnFocus && typeof returnFocus.focus === "function") returnFocus.focus();
  returnFocus = null;
}
function open() {
  returnFocus = document.activeElement;
  opened = true;
  document.querySelector("#financePanel").hidden = false;
  document.querySelector("#financeBackdrop").hidden = false;
  document.querySelector("#financeToggle").setAttribute("aria-expanded", "true");
  const rail = document.querySelector("#studioRail");
  if (rail && !rail.hidden) document.querySelector("#studioMenuToggle")?.click();
  document.querySelector("#financeClose").focus();
  refresh({ reviewIfEmpty: true });
}
function ask(prompt) {
  const input = document.querySelector("#commandInput");
  if (!input) return;
  input.value = prompt;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  close();
  input.focus();
}
function render(state) {
  const review = state?.review;
  const watch = state?.watch;
  document.querySelector("#financeWatch").checked = watch?.enabled === true;
  const metrics = document.querySelector("#financeMetrics");
  metrics.replaceChildren();
  const values = [
    ["Granskade rader", review?.metrics?.transactionsReviewed ?? "—"],
    ["Avvikelser", review?.metrics?.findings ?? "—"],
    ["Behöver dig", review?.metrics?.attention ?? "—"],
    ["Utkast", review?.metrics?.drafts ?? "—"]
  ];
  for (const [label, value] of values) {
    const card = text("div", "finance-metric", "");
    card.append(text("span", "", label), text("strong", "", value));
    metrics.append(card);
  }
  const bots = document.querySelector("#financeBots");
  bots.replaceChildren();
  const specialists = Array.isArray(review?.specialists) ? review.specialists : [];
  if (!specialists.length) bots.append(text("p", "finance-empty", "Specialisterna visas när en genomgång har körts."));
  for (const bot of specialists) {
    const row = text("article", "finance-bot", "");
    const copy = text("div", "", "");
    const live = watch?.enabled && bot.status !== "blocked" ? "watching" : bot.status;
    copy.append(text("strong", "", bot.role), text("span", "", bot.lastFinding || bot.blockedReason || bot.purpose));
    const pill = text("span", "finance-pill", STATUS[live] || live);
    pill.dataset.tone = live === "watching" ? "working" : bot.status;
    row.append(copy, pill);
    bots.append(row);
  }
  const findings = document.querySelector("#financeFindings");
  findings.replaceChildren();
  const attention = Array.isArray(review?.attention) ? review.attention : [];
  if (!attention.length) findings.append(text("p", "finance-empty", review ? "Inga öppna avvikelser i den senaste genomgången." : "Ingen genomgång ännu. Ladda exempel eller egna SIE- och CSV-filer."));
  for (const item of attention) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "finance-finding";
    button.append(text("strong", "", item.title), text("span", "", (item.amountLabel ? item.amountLabel + " · " : "") + item.detail));
    button.addEventListener("click", () => ask("Undersök avvikelsen: " + item.title + ". Använd finance_review och de hashade underlagen. Ändra inga bokföringsposter."));
    findings.append(button);
  }
  const history = document.querySelector("#financeHistory");
  history.replaceChildren();
  const rows = Array.isArray(state?.history) ? state.history : [];
  if (!rows.length) history.append(text("p", "finance-empty", "Arbetet syns här när genomgångar har sparats."));
  for (const item of rows) {
    const row = text("div", "finance-history-item", "");
    const when = item.reviewedAt ? new Date(item.reviewedAt).toLocaleString("sv-SE") : "Okänd tid";
    row.append(text("strong", "", when), text("span", "", (item.attention ?? 0) + " öppna · " + (item.findings ?? 0) + " fynd · revision " + (item.workspaceRevision ?? "—")));
    history.append(row);
  }
  const company = review?.company?.name ? review.company.name + " · " : "";
  setStatus(review
    ? company + "Skrivskyddad genomgång sparad. Inga bokföringsposter har ändrats."
    : "Ingen sparad genomgång ännu.");
}
async function refresh({ reviewIfEmpty = false } = {}) {
  if (loading) return;
  loading = true;
  setStatus("Hämtar ekonomiläget…");
  try {
    let payload = await api("/finance");
    if (reviewIfEmpty && !payload.finance?.review) payload = await api("/finance/review", { method: "POST", body: {} });
    render(payload.finance);
    clearInterval(timer);
    if (opened && payload.finance?.watch?.enabled) timer = setInterval(() => refresh(), 20_000);
  } catch (error) {
    const denied = error.message === "PROJECT_ACCESS_DENIED" || error.message === "PROJECT_ACCESS_COOKIE_REQUIRED";
    setStatus(denied
      ? "Projektet behöver öppnas en gång i chatten innan ekonomiläget kan läsas."
      : "Ekonomiläget kunde inte läsas. Försök igen.");
  } finally { loading = false; }
}
async function runReview() {
  setStatus("Kör skrivskyddad genomgång…");
  try { render((await api("/finance/review", { method: "POST", body: {} })).finance); }
  catch { setStatus("Genomgången kunde inte köras."); }
}
async function loadSynthetic() {
  setStatus("Laddar syntetiska exempelunderlag…");
  try { render((await api("/finance/sources", { method: "POST", body: { synthetic: true } })).finance); }
  catch { setStatus("Exempelunderlagen kunde inte sparas."); }
}
async function importFile(file) {
  if (!file) return;
  const content = await file.text();
  const safe = file.name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(0, 80);
  setStatus("Sparar " + safe + "…");
  try { render((await api("/finance/sources", { method: "POST", body: { path: "data/finance/" + safe, content } })).finance); }
  catch { setStatus("Filen kunde inte sparas. Använd SIE eller CSV under 200 000 tecken."); }
}

document.querySelector("#financeToggle")?.addEventListener("click", () => opened ? close() : open());
document.querySelector("#financeClose")?.addEventListener("click", close);
document.querySelector("#financeBackdrop")?.addEventListener("click", close);
document.querySelector("#financeReview")?.addEventListener("click", runReview);
document.querySelector("#financeExample")?.addEventListener("click", loadSynthetic);
document.querySelector("#financeImport")?.addEventListener("click", () => document.querySelector("#financeFile").click());
document.querySelector("#financeFile")?.addEventListener("change", event => { importFile(event.target.files?.[0]); event.target.value = ""; });
document.querySelector("#financeWatch")?.addEventListener("change", async event => {
  try { render((await api("/finance/watch", { method: "POST", body: { enabled: event.target.checked } })).finance); }
  catch { event.target.checked = !event.target.checked; setStatus("Bevakningen kunde inte ändras."); }
});
document.querySelector("#financeAsk")?.addEventListener("click", () => ask("Gå igenom bokföringsunderlagen i projektet. Hitta avvikelser, förbered det som saknas och ändra inga poster utan mitt godkännande."));
document.addEventListener("keydown", event => { if (event.key === "Escape" && opened) close(); });

})();
