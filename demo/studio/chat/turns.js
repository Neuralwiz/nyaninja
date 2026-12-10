// Sophisticated turn lifecycle + activity + sources
export function createTurn(item, {live = true} = {}) {
  if (!item) return;
  item.classList.add("turn", "message");
  if (live) {
    item.classList.add("live");
    const body = item.querySelector(".message-body") || item;
    body.classList.add("streaming");
  }
}

export function finishTurn(item, {state = "done", text} = {}) {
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
    li.innerHTML = `<a href="${escape(s.url)}" target="_blank" rel="noopener noreferrer">${escape(title)}</a><span>${escape(s.site || "")}</span>`;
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
  line.textContent = activity.label || activity.tool || activity.type || "Aktivitet";
  group.appendChild(line);
}

function escape(s) {
  return String(s || "").replace(/[&<>"']/g, c => ({ "&": "&", "<": "<", ">": ">", '"': """, "'": "&#39;" }[c]));
}