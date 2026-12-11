const FAMILY_COOLDOWN_MS = 520;

export function classifySonicEvent(event = {}) {
  if (event.replay === true) return null;
  const phase = String(event.phase ?? "").toLowerCase().replace(/\./g, "_");
  const tone = String(event.tone ?? "working").toLowerCase();
  if (tone === "error" || /(^|_)(failed|failure|stall_stop|model_failed|tool_issue)$/.test(phase)) return "error";
  if (tone === "warning" || /stall_detected|handoff_waiting|run_budget_exhausted|tool_blocked/.test(phase)) return "warning";
  if (/^(tool_complete|workspace_saved|build_stage_completed|asset_item_completed)$/.test(phase)) return "checkpoint";
  if (/^(tool|workspace_write|build_stage_started|asset_item_started|web_search|thinking)$/.test(phase) ||
      /^(browser|terminal|gameplay|game_)/.test(phase)) return "activity";
  return null;
}

export function createSonicSynth(context) {
  if (!context || typeof context.createOscillator !== "function" || typeof context.createGain !== "function") {
    throw new Error("SONIC_AUDIO_CONTEXT_INVALID");
  }
  const tones = { activity: [246.94], checkpoint: [392, 493.88], warning: [311.13, 233.08], error: [220, 233.08] };
  return {
    play(kind) {
      const frequencies = tones[kind];
      if (!frequencies) return false;
      const now = context.currentTime;
      const master = context.createGain();
      master.gain.setValueAtTime(0.0001, now);
      master.gain.exponentialRampToValueAtTime(kind === "activity" ? 0.012 : 0.026, now + 0.018);
      master.gain.exponentialRampToValueAtTime(0.0001, now + (kind === "activity" ? 0.11 : 0.24));
      master.connect(context.destination);
      let remaining = frequencies.length;
      for (const frequency of frequencies) {
        const oscillator = context.createOscillator();
        oscillator.type = kind === "error" ? "triangle" : "sine";
        oscillator.frequency.setValueAtTime(frequency, now);
        oscillator.connect(master);
        oscillator.onended = () => {
          oscillator.disconnect();
          remaining -= 1;
          if (remaining === 0) master.disconnect?.();
        };
        oscillator.start(now);
        oscillator.stop(now + (kind === "activity" ? 0.12 : 0.25));
      }
      return true;
    }
  };
}

function installSonicControl() {
  const header = document.getElementById("studioHeader");
  if (!header || document.getElementById("sonicToggle")) return;
  const button = document.createElement("button");
  button.type = "button";
  button.id = "sonicToggle";
  button.className = "sonic-toggle";
  button.setAttribute("aria-pressed", "false");
  button.setAttribute("aria-label", "Aktivera hörbar arbetsfeedback");
  button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4h4l5 4V6l-5 4H4Z"/><path d="M17 9a5 5 0 0 1 0 6M19.5 6.5a8.5 8.5 0 0 1 0 11"/></svg><span>Ljud av</span>';
  const state = header.querySelector("#headerOperatorState");
  if (state) header.insertBefore(button, state);
  else header.append(button);

  let enabled = false, context = null, synth = null, lastPlayedAt = 0, lastKind = null;
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  const render = () => {
    button.setAttribute("aria-pressed", String(enabled));
    button.classList.toggle("is-active", enabled);
    button.querySelector("span").textContent = enabled ? "Ljud på" : "Ljud av";
    button.setAttribute("aria-label", enabled ? "Stäng av hörbar arbetsfeedback" : "Aktivera hörbar arbetsfeedback");
  };
  button.addEventListener("click", async () => {
    if (!enabled) {
      if (!AudioContextClass) { button.querySelector("span").textContent = "Ljud stöds inte"; return; }
      try {
        context ??= new AudioContextClass();
        if (context.state === "suspended") await context.resume();
        synth ??= createSonicSynth(context);
        enabled = true;
      } catch {
        enabled = false;
        button.querySelector("span").textContent = "Ljud otillgängligt";
      }
    } else enabled = false;
    render();
  });
  window.addEventListener("nyaninja:sonic-event", event => {
    if (!enabled || !synth) return;
    const kind = classifySonicEvent(event.detail);
    if (!kind) return;
    const now = performance.now();
    const cooldown = kind === "error" ? 180 : FAMILY_COOLDOWN_MS;
    if (kind === lastKind && now - lastPlayedAt < cooldown) return;
    if (now - lastPlayedAt < 180 && kind !== "error") return;
    try {
      synth.play(kind);
      lastPlayedAt = now;
      lastKind = kind;
    } catch { enabled = false; render(); }
  });
  render();
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", installSonicControl, { once: true });
  else installSonicControl();
}
