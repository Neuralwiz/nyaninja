// Sophisticated turn lifecycle + activity + sources + plan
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

export function attachActivity(item, activity) {
  if (!item || !activity) return;
  let group = item.querySelector(".activity-group");
  if (!group) {
    group = document.createElement("div");
    group.className = "activity-group";
    item.insertBefore(group, item.querySelector(".message-body"));
  }
  const line = document.createElement("div");
  line.className = "activity-line";
  line.textContent = activity.label || activity.tool || activity.type || activity.plan || "Aktivitet";
  group.appendChild(line);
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