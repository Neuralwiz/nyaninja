import { classifySonicEvent, createSonicSynth } from "./sonic.js";

export const MAX_REPLAY_EVENTS = 600;
const MAX_MISSIONS = 12;
const EVENT_LABELS = {
  tool: "Verktyg startade", tool_complete: "Verktyg avslutades", tool_issue: "Verktygsproblem",
  workspace_write: "Kodändring startade", workspace_saved: "Fil sparad",
  build_stage_started: "Byggsteg startade", build_stage_completed: "Byggsteg avslutades",
  asset_item_started: "Asset skapas", asset_item_completed: "Asset färdig",
  asset_item_failed: "Asset misslyckades", web_search: "Webbsökning",
  thinking: "Resonemang", stall_detected: "Framsteg stannade", stall_stop: "Stopp",
  handoff_waiting: "Väntar på ditt godkännande", run_budget_exhausted: "Körtid tog slut",
  model_failed: "Modellfel", tool_blocked: "Verktyg blockerat",
  "mission.task_workspace_created": "Isolerad arbetsyta skapad",
  "mission.task_workspace_integration": "Ändringar integrerade",
  "mission.twin_evaluated": "Mission Twin jämförelse",
  "cognition.attention_evaluated": "Fokus omprioriterat",
  "mission.task_started": "Uppgift startad",
  "mission.task_completed": "Uppgift avslutad"
};

export function normalizeReplayEvent(detail = {}, fallbackIndex = 0) {
  if (!detail || typeof detail !== "object") return null;
  const missionId = typeof detail.missionId === "string" ? detail.missionId : "";
  const phase = typeof detail.phase === "string" ? detail.phase.slice(0, 64) : "";
  if (!missionId || !phase) return null;
  const epoch = typeof detail.epoch === "string" && detail.epoch ? detail.epoch.slice(0, 120) : "mission";
  const seq = Number.isSafeInteger(detail.seq) && detail.seq > 0 ? detail.seq : null;
  const occurredAt = typeof detail.occurredAt === "string" && Number.isFinite(Date.parse(detail.occurredAt))
    ? new Date(detail.occurredAt).toISOString() : null;
  const source = detail.source === "durable_run_journal" ? "durable_run_journal" : "live_stream";
  const receiptHash = typeof detail.receiptHash === "string" && /^[a-f0-9]{64}$/.test(detail.receiptHash)
    ? detail.receiptHash : null;
  const journalSeq = Number.isSafeInteger(detail.journalSeq) && detail.journalSeq > 0 ? detail.journalSeq : null;
  return {
    id: source === "durable_run_journal" && receiptHash
      ? missionId + ":journal:" + receiptHash
      : missionId + ":" + epoch + ":" + (seq === null ? "local-" + fallbackIndex : seq),
    missionId, epoch, seq, phase,
    tone: ["success", "warning", "error"].includes(detail.tone) ? detail.tone : "working",
    occurredAt, source, journalSeq, receiptHash,
    label: typeof detail.label === "string" ? detail.label.slice(0, 120) : null,
    runId: typeof detail.runId === "string" ? detail.runId.slice(0, 160) : null,
    chainIntegrity: detail.chainIntegrity === "verified" ? "verified" : "not_available",
    outcomeVerification: detail.outcomeVerification === "verified" ? "verified" : "not_asserted",
    turnElement: detail.turnElement && typeof detail.turnElement.scrollIntoView === "function" ? detail.turnElement : null
  };
}

export function mergeReplayEvent(events, normalized) {
  const existing = events.find(item => item.id === normalized.id);
  if (existing) {
    // Reopened missions produce the same receipt identity but a fresh DOM tree.
    if (normalized.turnElement) existing.turnElement = normalized.turnElement;
    return false;
  }
  events.push(normalized);
  return true;
}

export function buildReplaySequence(events = [], intervalMs = 115) {
  return events.map((event, index) => ({
    ...event,
    kind: classifySonicEvent({ phase: event.phase, tone: event.tone, replay: false }),
    offsetMs: index * Math.max(70, Math.min(500, intervalMs))
  }));
}

function installMissionReplay() {
  const header = document.getElementById("studioHeader");
  const anchor = header?.querySelector("#headerOperatorState");
  if (!header || !anchor || document.getElementById("missionReplayToggle")) return;
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.id = "missionReplayToggle";
  toggle.className = "mission-replay-toggle";
  toggle.textContent = "Replay";
  toggle.setAttribute("aria-label", "Öppna uppdragets ljudreplay");
  toggle.disabled = true;
  header.insertBefore(toggle, anchor);

  const dialog = document.createElement("dialog");
  dialog.className = "mission-replay-dialog";
  dialog.setAttribute("aria-labelledby", "missionReplayTitle");
  const top = document.createElement("div");
  top.className = "mission-replay-head";
  const title = document.createElement("h2");
  title.id = "missionReplayTitle";
  title.textContent = "Mission Replay";
  const close = document.createElement("button");
  close.type = "button";
  close.className = "mission-replay-close";
  close.textContent = "Stäng";
  const description = document.createElement("p");
  description.className = "mission-replay-description";
  description.textContent = "Lyssna igenom uppdragets registrerade händelser. Välj en händelse för att hoppa till dess plats i chatten.";
  const controls = document.createElement("div");
  controls.className = "mission-replay-controls";
  const play = document.createElement("button");
  play.type = "button";
  play.className = "mission-replay-play";
  play.textContent = "Spela upp";
  const status = document.createElement("span");
  status.className = "mission-replay-status";
  status.setAttribute("role", "status");
  status.textContent = "Inga händelser ännu";
  const list = document.createElement("ol");
  list.className = "mission-replay-list";
  top.append(title, close);
  controls.append(play, status);
  dialog.append(top, description, controls, list);
  document.body.append(dialog);

  const missions = new Map(), missionSnapshots = new Map();
  let activeMissionId = null, localIndex = 0, context = null, synth = null, playbackTimer = null, playbackGeneration = 0;
  const currentEvents = () => missions.get(activeMissionId) || [];
  function stopPlayback() {
    playbackGeneration++;
    if (playbackTimer !== null) clearTimeout(playbackTimer);
    playbackTimer = null;
    play.textContent = "Spela upp";
  }
  function seek(event) {
    stopPlayback();
    const target = event.turnElement;
    if (!target) { status.textContent = event.source === "durable_run_journal" ? "Journalhändelsen är beständig, men saknar ännu ett exakt chattankare." : "Chatten för den här händelsen är inte öppen."; return; }
    const selector = event.seq === null ? null :
      '[data-event-seq="' + event.seq + '"],[data-last-event-seq="' + event.seq + '"]';
    const destination = selector ? target.querySelector(selector) || target : target;
    destination.scrollIntoView({ behavior: "smooth", block: "center" });
    destination.classList.add("mission-replay-focus");
    setTimeout(() => destination.classList.remove("mission-replay-focus"), 1400);
    status.textContent = event.seq === null ? "Hoppade till uppdragets händelse." : "Hoppade till händelse #" + event.seq + ".";
  }
  function render() {
    const events = currentEvents();
    toggle.disabled = events.length === 0 && !activeMissionId;
    toggle.setAttribute("aria-label", events.length ? "Öppna replay med " + events.length + " händelser" : activeMissionId ? "Hämta beständig replay från uppdragsjournalen" : "Replay blir tillgänglig när ett uppdrag öppnas");
    list.replaceChildren();
    for (const event of events.slice(-180).reverse()) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mission-replay-event";
      const name = document.createElement("span");
      name.textContent = EVENT_LABELS[event.phase] || event.label || event.phase.replace(/[_.]/g, " ");
      const meta = document.createElement("small");
      meta.textContent = event.source === "durable_run_journal"
        ? "Journal #" + event.journalSeq + " · " + (event.runId || "beständig körning")
        : (event.seq === null ? "Lokal händelse" : "Händelse #" + event.seq);
      if (event.occurredAt) meta.textContent += " · " + new Date(event.occurredAt).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      button.append(name, meta);
      button.addEventListener("click", () => seek(event));
      item.append(button);
      list.append(item);
    }
    const snapshot = missionSnapshots.get(activeMissionId);
    const trust = snapshot?.chainIntegrity === "verified"
      ? " · journalens hashkedja verifierad · utfall ej verifierat"
      : snapshot?.chainIntegrity === "incomplete" ? " · ofullständig journalhistorik"
      : snapshot?.error ? " · journal kunde inte hämtas"
      : snapshot?.chainIntegrity === "not_available" ? " · beständig journal saknas" : "";
    status.textContent = events.length + " händelser · " + (activeMissionId || "aktuellt uppdrag") + trust;
  }
  window.addEventListener("nyaninja:mission-replay-context", event => {
    const missionId = typeof event.detail?.missionId === "string" ? event.detail.missionId : null;
    activeMissionId = missionId;
    render();
  });
  window.addEventListener("nyaninja:mission-replay-snapshot", event => {
    const missionId = event.detail?.missionId;
    const payload = event.detail?.payload;
    if (!missionId || missionId !== activeMissionId) return;
    if (payload?.ok !== true || payload?.missionId !== missionId || !Array.isArray(payload.items)) {
      missionSnapshots.set(missionId, { chainIntegrity: "not_available", error: String(payload?.error || "MISSION_REPLAY_UNAVAILABLE") });
      status.textContent = "Beständig replay kunde inte hämtas.";
      render();
      return;
    }
    missionSnapshots.set(missionId, {
      chainIntegrity: ["verified", "incomplete"].includes(payload.chainIntegrity) ? payload.chainIntegrity : "not_available",
      outcomeVerification: payload.outcomeVerification === "not_asserted" ? "not_asserted" : "unknown",
      truncated: payload.truncated === true
    });
    const events = missions.get(missionId) || [];
    if (!missions.has(missionId)) missions.set(missionId, events);
    for (const item of payload.items) {
      const phase = item.eventClass === "error" ? "tool_issue"
        : item.eventClass === "attention" ? "stall_detected"
        : item.eventClass === "checkpoint" ? "tool_complete" : "tool";
      const normalized = normalizeReplayEvent({
        missionId, epoch: "journal", phase,
        tone: item.eventClass === "error" ? "error" : item.eventClass === "attention" ? "warning"
          : item.eventClass === "checkpoint" ? "success" : "working",
        occurredAt: item.occurredAt, source: "durable_run_journal",
        journalSeq: item.seq, receiptHash: item.receiptHash, label: item.name,
        runId: item.runId, chainIntegrity: item.chainIntegrity,
        outcomeVerification: item.outcomeVerification
      }, ++localIndex);
      if (normalized) mergeReplayEvent(events, normalized);
    }
    if (events.length > MAX_REPLAY_EVENTS) events.splice(0, events.length - MAX_REPLAY_EVENTS);
    render();
    if (payload.truncated === true) status.textContent += " · visar senaste delen";
  });
  window.addEventListener("nyaninja:sonic-event", event => {
    const normalized = normalizeReplayEvent(event.detail, ++localIndex);
    if (!normalized) return;
    activeMissionId = normalized.missionId;
    let events = missions.get(activeMissionId);
    if (!events) {
      events = [];
      missions.set(activeMissionId, events);
      while (missions.size > MAX_MISSIONS) missions.delete(missions.keys().next().value);
    }
    if (!mergeReplayEvent(events, normalized)) {
      if (dialog.open) render();
      return;
    }
    if (events.length > MAX_REPLAY_EVENTS) events.splice(0, events.length - MAX_REPLAY_EVENTS);
    if (dialog.open) render();
    toggle.disabled = false;
  });
  toggle.addEventListener("click", () => {
    render();
    if (!dialog.open) dialog.showModal();
    if (activeMissionId) {
      status.textContent = "Hämtar verifierad journalhistorik…";
      window.dispatchEvent(new CustomEvent("nyaninja:mission-replay-request", { detail: { missionId: activeMissionId } }));
    }
  });
  play.addEventListener("click", async () => {
    const events = buildReplaySequence(currentEvents());
    if (!events.length) return;
    if (playbackTimer !== null) { stopPlayback(); return; }
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) { status.textContent = "Ljud stöds inte i den här webbläsaren."; return; }
      context ??= new AudioContextClass();
      if (context.state === "suspended") await context.resume();
      synth ??= createSonicSynth(context);
    } catch {
      status.textContent = "Ljudmotorn kunde inte starta.";
      return;
    }
    const generation = ++playbackGeneration;
    play.textContent = "Stoppa";
    status.textContent = "Spelar upp " + events.length + " händelser…";
    let index = 0;
    const tick = () => {
      if (generation !== playbackGeneration) return;
      if (index >= events.length) {
        playbackTimer = null;
        play.textContent = "Spela upp";
        status.textContent = "Replay klar.";
        return;
      }
      const event = events[index++];
      if (event.kind) synth.play(event.kind);
      playbackTimer = setTimeout(tick, 115);
    };
    tick();
  });
  dialog.addEventListener("cancel", stopPlayback);
  close.addEventListener("click", () => { stopPlayback(); dialog.close(); });
  dialog.addEventListener("click", event => {
    if (event.target === dialog) { stopPlayback(); dialog.close(); }
  });
  render();
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", installMissionReplay, { once: true });
  else installMissionReplay();
}
