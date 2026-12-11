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
  model_failed: "Modellfel", tool_blocked: "Verktyg blockerat"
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
  return {
    id: missionId + ":" + epoch + ":" + (seq === null ? "local-" + fallbackIndex : seq),
    missionId, epoch, seq, phase,
    tone: ["success", "warning", "error"].includes(detail.tone) ? detail.tone : "working",
    occurredAt,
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

  const missions = new Map();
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
    if (!target) { status.textContent = "Chatten för den här händelsen är inte öppen."; return; }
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
    toggle.disabled = events.length === 0;
    toggle.setAttribute("aria-label", events.length ? "Öppna ljudreplay med " + events.length + " händelser" : "Replay blir tillgänglig när uppdraget har händelser");
    list.replaceChildren();
    for (const event of events.slice(-180).reverse()) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mission-replay-event";
      const name = document.createElement("span");
      name.textContent = EVENT_LABELS[event.phase] || event.phase.replace(/_/g, " ");
      const meta = document.createElement("small");
      meta.textContent = (event.seq === null ? "Lokal händelse" : "Händelse #" + event.seq) +
        (event.occurredAt ? " · " + new Date(event.occurredAt).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "");
      button.append(name, meta);
      button.addEventListener("click", () => seek(event));
      item.append(button);
      list.append(item);
    }
    status.textContent = events.length + " händelser · " + (activeMissionId || "aktuellt uppdrag");
  }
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
  toggle.addEventListener("click", () => { render(); if (!dialog.open) dialog.showModal(); });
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
