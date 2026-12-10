// Project intelligence card – shows when the agent inspects the project
export function attachProjectIntel(item, evt) {
  if (!item || !evt) return;
  const type = (evt.type || evt.tool || evt.name || "").toLowerCase();
  if (!type.includes("inspect") && !type.includes("search") && !type.includes("analyze")) return;

  let card = item.querySelector(".project-intel");
  if (!card) {
    card = document.createElement("div");
    card.className = "project-intel";
    card.innerHTML = `<div class="project-intel-head">Projektförståelse</div><div class="project-intel-body"></div>`;
    const body = item.querySelector(".message-body");
    item.insertBefore(card, body);
  }
  const bodyEl = card.querySelector(".project-intel-body");
  const line = document.createElement("div");
  line.className = "project-intel-line";
  const label = type.includes("search") ? "Sök" : type.includes("analyze") ? "Analys" : "Inspektion";
  const detail = evt.summary || evt.detail || evt.result?.summary || (evt.hits ? `${evt.hits.length} träffar` : "klar");
  line.textContent = `${label}: ${detail}`;
  bodyEl.appendChild(line);
}