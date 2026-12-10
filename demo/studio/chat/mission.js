export function createMissionStatus(mount) {
  const el = document.createElement("div");
  el.className = "mission-status";
  el.setAttribute("role", "status");
  el.setAttribute("aria-live", "polite");
  el.innerHTML = `
    <div class="mission-phase">Redo</div>
    <div class="mission-detail"></div>
    <div class="mission-actions"></div>
  `;
  if (mount) mount.prepend(el);

  const phaseEl = el.querySelector(".mission-phase");
  const detailEl = el.querySelector(".mission-detail");
  const actionsEl = el.querySelector(".mission-actions");
  let state = {
    phase: "idle",
    detail: "",
    resumable: false,
    verification: null,
    lastEvent: null
  };

  function render() {
    const labels = {
      idle: "Redo",
      thinking: "Tänker",
      generating: "Skapar",
      writing: "Skriver",
      building: "Bygger",
      verifying: "Verifierar",
      awaiting_approval: "Väntar på godkännande",
      unknown: "Utfall osäkert",
      interrupted: "Avbruten",
      done: "Klar",
      error: "Fel"
    };
    phaseEl.textContent = labels[state.phase] || "Arbetar";
    phaseEl.dataset.phase = state.phase;
    detailEl.textContent = state.detail;
    actionsEl.replaceChildren();
    if (state.verification) {
      const verification = document.createElement("span");
      verification.className = "mission-verify";
      verification.dataset.status = state.verification;
      verification.textContent = state.verification;
      actionsEl.append(verification);
    }
  }

  function update(event) {
    if (!event) return;
    state.lastEvent = event;
    const type = String(event.phase || event.type || event.event || "").toLowerCase();
    if (type.includes("model") || type.includes("thinking") || event.reasoning) {
      state.phase = "thinking";
      state.detail = "Modellen arbetar";
    } else if (type.includes("asset") || event.asset) {
      state.phase = "generating";
      state.detail = "Skapar visuellt innehåll";
    } else if (type.includes("write") || type.includes("file") || event.file) {
      state.phase = "writing";
      state.detail = "Uppdaterar projektfiler";
    } else if (type.includes("build") || type.includes("project_build")) {
      state.phase = "building";
      state.detail = "Bygger projektet";
    } else if (type.includes("verif") || type.includes("browser_run")) {
      state.phase = "verifying";
      state.detail = "Kontrollerar resultatet";
    } else if (type.includes("approval") || type.includes("awaiting")) {
      state.phase = "awaiting_approval";
      state.detail = "Väntar på ditt godkännande";
    } else if (type.includes("unknown") || type.includes("timeout") || type.includes("cancelled")) {
      state.phase = "unknown";
      state.detail = "Arbetets slutstatus är inte bekräftad";
    } else if (type.includes("interrupted")) {
      state.phase = "interrupted";
      state.detail = "Körningen avbröts";
    } else if (type.includes("done") || type.includes("completed") || event.done) {
      state.phase = "done";
      state.detail = "";
    } else if (type.includes("error")) {
      state.phase = "error";
      state.detail = String(event.detail || event.message || "Ett fel inträffade");
    }
    if (event.verification) state.verification = String(event.verification);
    render();
  }

  render();
  return { update, get state() { return { ...state }; }, element: el };
}
