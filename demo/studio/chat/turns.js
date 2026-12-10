// Turn lifecycle + streaming cursor + activity hook
export function createTurn(item, {live = true} = {}) {
  if (!item) return;
  item.classList.add("turn");
  if (live) {
    item.classList.add("live");
    const body = item.querySelector(".message-body") || item;
    body.classList.add("streaming");
  }
}

export function finishTurn(item, {state, text} = {}, {steps = 0} = {}) {
  if (!item) return;
  const body = item.querySelector(".message-body");
  if (body) {
    body.classList.remove("streaming", "is-draft");
  }
  item.classList.remove("live");
  if (state) item.dataset.state = state;
}

export function attachSources(item, sources) {
  if (!item || !sources?.length) return;
  const details = document.createElement("details");
  details.className = "sources-read";
  details.innerHTML = `<summary>Lästa källor (${sources.length})</summary><ol></ol>`;
  const ol = details.querySelector("ol");
  sources.forEach(s => {
    const li = document.createElement("li");
    li.innerHTML = `<a href="${s.url}" target="_blank" rel="noopener">${s.title || s.url}</a><span>${s.site || ""}</span>`;
    ol.appendChild(li);
  });
  item.appendChild(details);
}