// State-of-the-art turns: reasoning chains with error handling
export function createTurn(item, {live = true} = {}) {
  if (!item) return;
  item.classList.add("turn", "message");
  if (live) {
    item.classList.add("live");
    const body = item.querySelector(".message-body") || item;
    body.classList.add("streaming");
  }
}

export function finishTurn(item, {state = "done"} = {}) {
  if (!item) return;
  const body = item.querySelector(".message-body");
  if (body) body.classList.remove("streaming", "is-draft");
  item.classList.remove("live");
  item.dataset.state = state;
}

export function attachSources(item, sources) {
  if (!item || !sources?.length) return;
  if (item.querySelector(".sources-read")) return;
  const details = document.createElement("details");
  details.className = "sources-read";
  details.open = sources.length <= 3;
  details.innerHTML = `<summary>Lästa källor (${sources.length})</summary><ol></ol>`;
  const ol = details.querySelector("ol");
  sources.forEach(s => {
    const li = document.createElement("li");
    const title = s.title || s.url || "Källa";
    li.innerHTML = `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(title)}</a><span>${esc(s.site || "")}</span>`;
    ol.appendChild(li);
  });
  item.appendChild(details);
}

export function attachReasoning(item, textOrChain) {
  if (!item || !textOrChain) return;
  let details = item.querySelector(".reasoning");
  if (!details) {
    details = document.createElement("details");
    details.className = "reasoning";
    details.open = true;
    details.innerHTML = `<summary>Tänker</summary><div class="reasoning-chain"></div>`;
    item.insertBefore(details, item.querySelector(".message-body"));
  }
  const chain = details.querySelector(".reasoning-chain");
  if (!chain) return;

  try {
    if (Array.isArray(textOrChain)) {
      chain.innerHTML = "";
      textOrChain.forEach((step, i) => addReasoningStep(chain, step, i + 1));
    } else {
      const existing = chain.querySelectorAll(".reasoning-step").length;
      addReasoningStep(chain, textOrChain, existing + 1);
    }
  } catch (err) {
    console.error("Reasoning chain error:", err);
    addReasoningStep(chain, { text: "Kunde inte visa steget", error: true }, chain.querySelectorAll(".reasoning-step").length + 1);
  }
}

function addReasoningStep(chain, step, num) {
  const div = document.createElement("div");
  div.className = "reasoning-step";
  const isError = step?.error || step?.status === "error" || String(step?.text || step).toLowerCase().includes("fel");
  if (isError) div.classList.add("error");
  const text = typeof step === "string" ? step : (step.text || step.label || "Steg");
  div.innerHTML = `<span class="step-num">${num}</span><span class="step-text">${esc(text)}</span>`;
  if (isError) {
    const badge = document.createElement("span");
    badge.className = "step-error";
    badge.textContent = "fel";
    div.appendChild(badge);
  }
  chain.appendChild(div);
}

export function attachToolCard(item, tool) {
  if (!item || !tool) return;
  let group = item.querySelector(".tool-cards");
  if (!group) {
    group = document.createElement("div");
    group.className = "tool-cards";
    item.insertBefore(group, item.querySelector(".message-body"));
  }
  const card = document.createElement("div");
  card.className = "tool-card";
  card.dataset.status = tool.status || "running";
  card.innerHTML = `<div class="tool-name">${esc(tool.name || tool.tool || "Verktyg")}</div><div class="tool-detail">${esc(tool.detail || tool.label || "")}</div>`;
  group.appendChild(card);
}

export function attachPlan(item, plan) {
  if (!item || !plan?.length) return;
  let ol = item.querySelector(".turn-plan");
  if (!ol) {
    ol = document.createElement("ol");
    ol.className = "turn-plan";
    item.insertBefore(ol, item.querySelector(".message-body"));
  }
  ol.innerHTML = "";
  plan.forEach(step => {
    const li = document.createElement("li");
    li.textContent = step.text || step;
    li.dataset.status = step.status || "pending";
    ol.appendChild(li);
  });
}

export function addRegenerate(item, onRegenerate) {
  if (!item || item.querySelector(".regenerate")) return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "suggestion regenerate";
  btn.textContent = "Gör om";
  btn.style.marginTop = "8px";
  btn.onclick = onRegenerate;
  item.appendChild(btn);
}

function esc(s) {
  return String(s || "").replace(/[&<>"']/g, c => ({ "&": "&", "<": "<", ">": ">", '"': """, "'": "&#39;" }[c]));
}