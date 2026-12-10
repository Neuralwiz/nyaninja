// Mission status – phase, resume, verification (truthful to stream events)
export function createMissionStatus(mount) {
  const el = document.createElement("div");
  el.className = "mission-status";
  el.innerHTML = `
    <div class="mission-phase">Redo</div>
    <div class="mission-detail"></div>
    <div class="mission-actions"></div>
  `;
  if (mount) mount.prepend(el);
  else document.body.prepend(el);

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
      generating: "Genererar",
      writing: "Skriver",
      building: "Bygger",
      verifying: "Verifierar",
      awaiting_approval: "Väntar på godkännande",
      unknown: "Okänt utfall",
      done: "Klar",
      error: "Fel"
    };
    phaseEl.textContent = labels[state.phase] || state.phase;
    phaseEl.dataset.phase = state.phase;
    detailEl.textContent = state.detail || "";
    actionsEl.innerHTML = "";
    if (state.resumable) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "suggestion";
      btn.textContent = "Fortsätt";
      btn.onclick = () => window.NyaNinjaChat?.sendMessage?.("fortsätt");
      actionsEl.appendChild(btn);
    }
    if (state.verification) {
      const v = document.createElement("span");
      v.className = "mission-verify";
      v.dataset.status = state.verification;
      v.textContent = state.verification;
      actionsEl.appendChild(v);
    }
  }

  function update(evt) {
    if (!evt) return;
    state.lastEvent = evt;
    const type = evt.type || evt.event || "";
    if (type.includes("model") || type.includes("thinking") || evt.reasoning) {
      state.phase = "thinking";
      state.detail = "Modellen arbetar";
    } else if (type.includes("asset") || evt.asset) {
      state.phase = "generating";
      state.detail = "Asset";
    } else if (type.includes("write") || type.includes("file") || evt.file) {
      state.phase = "writing";
      state.detail = "Skriver kod";
    } else if (type.includes("build") || type.includes("project_build")) {
      state.phase = "building";
      state.detail = "Bygger projekt";
    } else if (type.includes("verif") || type.includes("browser_run")) {
      state.phase = "verifying";
      state.detail = "Verifierar";
    } else if (type.includes("approval") || type.includes("awaiting")) {
      state.phase = "awaiting_approval";
      state.detail = "Kräver godkännande";
      state.resumable = true;
    } else if (type.includes("unknown") || type.includes("timeout") || type.includes("cancelled")) {
      state.phase = "unknown";
      state.detail = "Utfall okänt – kan återupptas";
      state.resumable = true;
    } else if (type.includes("done") || type.includes("completed") || evt.done) {
      state.phase = "done";
      state.detail = "";
      state.resumable = false;
    }
    if (evt.verification) state.verification = evt.verification;
    if (evt.resumable !== undefined) state.resumable = !!evt.resumable;
    render();
  }

  function reset() {
    state = { phase: "idle", detail: "", resumable: false, verification: null, lastEvent: null };
    render();
  }

  render();
  return { update, reset, get state() { return state; } };
}