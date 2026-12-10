import { safeHttpUrl } from "./safe-html.js";

export function createTurn(item, { live = true } = {}) {
  if (!item) return;
  item.classList.add("turn", "message");
  if (live) {
    item.classList.add("live");
    (item.querySelector(".message-body") || item).classList.add("streaming");
  }
}

export function finishTurn(item, { state = "done" } = {}) {
  if (!item) return;
  item.querySelector(".message-body")?.classList.remove("streaming", "is-draft");
  item.classList.remove("live");
  item.dataset.state = state;
}

export function attachSources(item, sources) {
  if (!item || !Array.isArray(sources) || !sources.length || item.querySelector(".sources-read")) return;
  const details = document.createElement("details");
  details.className = "sources-read";
  details.open = sources.length <= 3;
  const summary = document.createElement("summary");
  summary.textContent = `Lästa källor (${sources.length})`;
  const list = document.createElement("ol");
  for (const source of sources) {
    const url = safeHttpUrl(source?.url);
    if (!url) continue;
    const li = document.createElement("li");
    const link = document.createElement("a");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = String(source.title || source.url || "Källa");
    const site = document.createElement("span");
    site.textContent = String(source.site || "");
    li.append(link, site);
    list.append(li);
  }
  if (!list.childElementCount) return;
  details.append(summary, list);
  item.append(details);
}

export function attachActivity(item, activity) {
  if (!item || !activity) return;
  let group = item.querySelector(".activity-group");
  if (!group) {
    group = document.createElement("div");
    group.className = "activity-group";
    group.setAttribute("aria-label", "Agentens aktivitet");
    item.insertBefore(group, item.querySelector(".message-body"));
  }
  const key = String(activity.id ?? activity.seq ?? [
    activity.type || activity.event || "activity",
    activity.label || activity.message || activity.detail || activity.name || ""
  ].join(":"));
  if ([...group.children].some(node => node.dataset.activityKey === key)) return;
  const line = document.createElement("div");
  line.className = "activity-line";
  line.dataset.activityKey = key;
  line.textContent = String(activity.label || activity.message || activity.detail || activity.name || activity.type || "Arbetar");
  group.append(line);
  while (group.children.length > 8) group.firstElementChild.remove();
}

export function attachReasoning(item, textOrChain) {
  if (!item || !textOrChain) return;
  let details = item.querySelector(".reasoning");
  if (!details) {
    details = document.createElement("details");
    details.className = "reasoning";
    const summary = document.createElement("summary");
    summary.textContent = "Arbetssteg";
    const chain = document.createElement("div");
    chain.className = "reasoning-chain";
    details.append(summary, chain);
    item.insertBefore(details, item.querySelector(".message-body"));
  }
  const chain = details.querySelector(".reasoning-chain");
  if (Array.isArray(textOrChain)) chain.replaceChildren();
  const steps = Array.isArray(textOrChain) ? textOrChain : [textOrChain];
  for (const step of steps) {
    const div = document.createElement("div");
    div.className = "reasoning-step";
    const label = typeof step === "string" ? step : (step?.text || step?.label || "Arbetssteg");
    div.textContent = String(label);
    if (step?.error || step?.status === "error") div.classList.add("error");
    chain.append(div);
  }
}

export function attachToolCard(item, tool) {
  if (!item || !tool) return;
  let group = item.querySelector(".tool-cards");
  if (!group) {
    group = document.createElement("div");
    group.className = "tool-cards";
    item.insertBefore(group, item.querySelector(".message-body"));
  }
  const key = String(tool.id || tool.callId || tool.name || tool.tool || "tool");
  let card = [...group.children].find(node => node.dataset.toolKey === key);
  if (!card) {
    card = document.createElement("div");
    card.className = "tool-card";
    card.dataset.toolKey = key;
    const name = document.createElement("div");
    name.className = "tool-name";
    const detail = document.createElement("div");
    detail.className = "tool-detail";
    card.append(name, detail);
    group.append(card);
  }
  card.dataset.status = String(tool.status || "running");
  card.querySelector(".tool-name").textContent = String(tool.name || tool.tool || "Verktyg");
  card.querySelector(".tool-detail").textContent = String(tool.detail || tool.label || "");
}

export function attachPlan(item, plan) {
  if (!item || !Array.isArray(plan) || !plan.length) return;
  let list = item.querySelector(".turn-plan");
  if (!list) {
    list = document.createElement("ol");
    list.className = "turn-plan";
    item.insertBefore(list, item.querySelector(".message-body"));
  }
  list.replaceChildren();
  for (const step of plan) {
    const li = document.createElement("li");
    li.textContent = String(step?.text || step?.label || step || "Steg");
    li.dataset.status = String(step?.status || "pending");
    list.append(li);
  }
}

export function addRegenerate(item, onRegenerate) {
  if (!item || item.querySelector(".regenerate")) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "suggestion regenerate";
  button.textContent = "Gör om";
  button.style.marginTop = "8px";
  button.addEventListener("click", onRegenerate);
  item.append(button);
}
