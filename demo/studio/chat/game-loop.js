// Game production loop evidence card – requirements → build → artifact → probe
export function createGameLoopCard(item) {
  if (!item || item.querySelector(".game-loop")) return item?.querySelector(".game-loop");
  const card = document.createElement("div");
  card.className = "game-loop";
  card.innerHTML = `
    <div class="game-loop-head">Spelväg</div>
    <ol class="game-loop-steps">
      <li data-step="requirements" data-status="pending">Krav</li>
      <li data-step="build" data-status="pending">Bygg</li>
      <li data-step="artifact" data-status="pending">Artefakt</li>
      <li data-step="probe" data-status="pending">Probe</li>
      <li data-step="evidence" data-status="pending">Bevis</li>
    </ol>
    <div class="game-loop-detail"></div>
  `;
  const body = item.querySelector(".message-body");
  item.insertBefore(card, body);
  return card;
}

export function updateGameLoop(item, evt) {
  if (!item || !evt) return;
  const card = createGameLoopCard(item);
  if (!card) return;
  const type = (evt.type || evt.event || evt.tool || "").toLowerCase();
  const detail = card.querySelector(".game-loop-detail");

  function setStep(step, status, text) {
    const li = card.querySelector(`[data-step="${step}"]`);
    if (li) {
      li.dataset.status = status;
      if (text) li.title = text;
    }
  }

  if (type.includes("requirement") || type.includes("game_register")) {
    setStep("requirements", "done", "Krav registrerade");
  } else if (type.includes("build") || type.includes("project_build")) {
    setStep("build", evt.ok === false ? "failed" : "running", "Bygger");
    if (evt.ok === true || evt.status === "passed") setStep("build", "done");
  } else if (type.includes("artifact") || evt.artifactUrl || evt.artifactDigest) {
    setStep("artifact", "done", "Artefakt klar");
    if (evt.artifactUrl) {
      const url = esc(evt.artifactUrl);
      detail.innerHTML = `<a href="${url}" target="_blank" rel="noopener" class="game-artifact-link">Öppna artefakt</a> · <button type="button" class="game-play-btn" data-url="${url}">Spela här</button>`;
      const play = detail.querySelector(".game-play-btn");
      if (play) {
        play.addEventListener("click", () => {
          if (window.NyaNinjaChat?.showGamePreview) {
            window.NyaNinjaChat.showGamePreview(evt.artifactUrl);
          }
        });
      }
    }
  } else if (type.includes("probe") || type.includes("gameplay_probe")) {
    setStep("probe", evt.status === "observed" ? "done" : (evt.status === "failed" ? "failed" : "running"));
  } else if (type.includes("verif") || evt.verification) {
    const ok = evt.verification === "passed" || evt.status === "passed";
    setStep("evidence", ok ? "done" : "failed");
  }

  if (evt.detail) detail.textContent = evt.detail;
}

function esc(s) {
  return String(s || "").replace(/[&<>"']/g, c => ({ "&": "&", "<": "<", ">": ">", '"': """, "'": "&#39;" }[c]));
}
