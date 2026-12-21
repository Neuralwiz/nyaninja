(() => {
  const PROJECTS_KEY = "nyaninja.projects.v1";
  const PROJECT_KEY = "nyaninja.project.v1";
  const RELOAD_FLAG = "nyaninja.workspace-reload.v1";
  const RECOVERY_FLAG = "nyaninja.workspace-recovery.v1";
  const RECOVERY_DISMISS = "nyaninja.workspace-recovery-dismiss.v1";
  const $ = selector => document.querySelector(selector);

  function readJson(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key) || "null") ?? fallback; }
    catch { return fallback; }
  }
  function localProjects() {
    const list = readJson(PROJECTS_KEY, []);
    const projects = Array.isArray(list) ? list.filter(item => item && /^[a-f0-9]{32}$/.test(item.id)) : [];
    const current = localStorage.getItem(PROJECT_KEY);
    if (/^[a-f0-9]{32}$/.test(current || "") && !projects.some(item => item.id === current)) {
      projects.unshift({ id: current, title: "", createdAt: Date.now() });
    }
    return projects.map(item => {
      let key = "";
      try { key = localStorage.getItem("nyaninja.project-key.v1:" + item.id) || ""; } catch {}
      return {
        projectId: item.id,
        projectKey: /^[a-f0-9]{64}$/.test(key) ? key : null,
        title: typeof item.title === "string" ? item.title : "",
        createdAt: Number.isSafeInteger(item.createdAt) ? item.createdAt : Date.now()
      };
    });
  }
  function applySnapshot(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.projects)) return { changedIdentity: false };
    const startedId = localStorage.getItem(PROJECT_KEY);
    const startedKey = startedId ? localStorage.getItem("nyaninja.project-key.v1:" + startedId) : null;
    const localBefore = localProjects();
    const merged = new Map();
    for (const item of localBefore) merged.set(item.projectId, { id: item.projectId, title: item.title, createdAt: item.createdAt });
    for (const item of snapshot.projects) {
      if (!/^[a-f0-9]{32}$/.test(item?.projectId || "") || !/^[a-f0-9]{64}$/.test(item?.projectKey || "")) continue;
      try { localStorage.setItem("nyaninja.project-key.v1:" + item.projectId, item.projectKey); } catch {}
      const prior = merged.get(item.projectId) || { id: item.projectId, title: "", createdAt: Date.parse(item.createdAt || "") || Date.now() };
      merged.set(item.projectId, {
        id: item.projectId,
        title: item.title || prior.title || "",
        createdAt: prior.createdAt || Date.now()
      });
    }
    const list = [...merged.values()];
    try { localStorage.setItem(PROJECTS_KEY, JSON.stringify(list)); } catch {}
    if (snapshot.settings && typeof snapshot.settings.railOpen === "boolean") {
      try { localStorage.setItem("nyaninja.rail.v2", snapshot.settings.railOpen ? "open" : "closed"); } catch {}
    }
    const currentId = localStorage.getItem(PROJECT_KEY);
    const current = list.find(item => item.id === currentId);
    const currentHasLocalMark = Boolean(current?.title) || Boolean(localStorage.getItem("nyaninja.mission.v1:" + currentId));
    let nextId = currentId;
    // A fresh browser may adopt the last active project. A browser that already has its own work keeps it.
    if (localBefore.length <= 1 && !currentHasLocalMark && /^[a-f0-9]{32}$/.test(snapshot.active?.projectId || "") &&
        list.some(item => item.id === snapshot.active.projectId)) {
      nextId = snapshot.active.projectId;
      try { localStorage.setItem(PROJECT_KEY, nextId); } catch {}
      if (typeof snapshot.active.missionId === "string") {
        try {
          localStorage.setItem("nyaninja.mission.v1:" + nextId, snapshot.active.missionId);
          localStorage.setItem("nyaninja.mission.v1:" + nextId + ":confirmed", snapshot.active.missionId);
        } catch {}
      }
    }
    const nextKey = nextId ? localStorage.getItem("nyaninja.project-key.v1:" + nextId) : null;
    return {
      changedIdentity: nextId !== startedId || (nextId === startedId && startedKey !== nextKey),
      revision: snapshot.revision
    };
  }

  async function api(path, init = {}) {
    const response = await fetch(path, {
      credentials: "same-origin",
      cache: "no-store",
      ...init,
      headers: {
        accept: "application/json",
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...init.headers
      }
    });
    let payload = {};
    try { payload = await response.json(); } catch {}
    if (!response.ok || payload.ok === false) {
      const error = new Error(payload.error || "OWNER_WORKSPACE_REQUEST_FAILED");
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  let snapshot = null;
  let syncing = null;

  async function claimLocal() {
    const projects = localProjects().filter(item => item.projectKey);
    return api("/v1/workspace/claim", { method: "POST", body: JSON.stringify({ projects }) });
  }

  async function syncWorkspace({ adoptActive = true } = {}) {
    if (syncing) return syncing;
    syncing = (async () => {
      const session = await api("/v1/workspace/session", { method: "POST", body: "{}" });
      if (session.created && session.recoveryKey) {
        try { sessionStorage.setItem(RECOVERY_FLAG, session.recoveryKey); } catch {}
        openPanel(true);
      }
      const claimed = await claimLocal();
      snapshot = claimed;
      const applied = applySnapshot(claimed);
      if (adoptActive && applied.changedIdentity && sessionStorage.getItem(RELOAD_FLAG) !== "1") {
        try { sessionStorage.setItem(RELOAD_FLAG, "1"); } catch {}
        location.reload();
        return claimed;
      }
      try { sessionStorage.removeItem(RELOAD_FLAG); } catch {}
      renderPanel();
      showUnsavedRecovery();
      return claimed;
    })().finally(() => { syncing = null; });
    return syncing;
  }

  function setStatus(text) {
    const node = $("#workspaceSyncStatus");
    if (node) node.textContent = text;
  }

  function renderPanel() {
    const recovery = (() => { try { return sessionStorage.getItem(RECOVERY_FLAG) || ""; } catch { return ""; } })();
    const recoveryBox = $("#workspaceRecoveryKey");
    const recoveryAck = $("#workspaceRecoveryAck");
    if (recoveryBox) {
      recoveryBox.hidden = !recovery;
      recoveryBox.textContent = recovery ? "Återställningsnyckel: " + recovery : "";
    }
    if (recoveryAck) recoveryAck.hidden = !recovery;
    if (!snapshot) { setStatus("Arbetsytan synkas när servern svarar."); return; }
    const count = Array.isArray(snapshot.projects) ? snapshot.projects.length : 0;
    const limit = Number.isSafeInteger(snapshot.projectLimit) ? snapshot.projectLimit : null;
    setStatus(count + (count === 1 ? " projekt" : " projekt") + " i den gemensamma arbetsytan." +
      (limit ? " Högst " + limit + " projekt." : ""));
  }

  function openPanel(open) {
    const panel = $("#workspaceSyncPanel");
    const toggle = $("#workspaceSyncToggle");
    if (!panel || !toggle) return;
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) renderPanel();
  }

  function showUnsavedRecovery() {
    try {
      if (sessionStorage.getItem(RECOVERY_FLAG) && sessionStorage.getItem(RECOVERY_DISMISS) !== "1") openPanel(true);
    } catch {}
  }

  async function startPairing() {
    try {
      const payload = await api("/v1/workspace/pair/start", { method: "POST", body: "{}" });
      const code = $("#workspacePairCode");
      if (code) code.textContent = payload.code;
      setStatus("Koden gäller i 10 minuter. Skriv in den på den andra enheten.");
    } catch {
      setStatus("Kopplingskoden kunde inte skapas.");
    }
  }

  async function completePairing() {
    const input = $("#workspacePairInput");
    const code = String(input?.value || "").trim().toUpperCase();
    try {
      const payload = await api("/v1/workspace/pair/complete", { method: "POST", body: JSON.stringify({ code }) });
      applySnapshot(payload);
      location.reload();
    } catch (error) {
      if (error?.message === "OWNER_WORKSPACE_MERGE_INCOMPLETE") {
        setStatus("Kopplingen blev inte klar. Försök med samma kod igen. Inget projekt har tagits bort.");
        return;
      }
      if (error?.message === "OWNER_WORKSPACE_PROJECT_LIMIT") {
        setStatus("Arbetsytan rymmer inte fler projekt. Inget befintligt projekt togs bort.");
        return;
      }
      setStatus("Koden kunde inte användas. Om kopplingen avbröts, försök med samma kod igen.");
    }
  }

  async function recoverWorkspace() {
    const input = $("#workspaceRecoverInput");
    const recoveryKey = String(input?.value || "").trim().toLowerCase();
    try {
      const payload = await api("/v1/workspace/recover", { method: "POST", body: JSON.stringify({ recoveryKey }) });
      applySnapshot(payload);
      location.reload();
    } catch (error) {
      if (error?.message === "OWNER_WORKSPACE_MERGE_INCOMPLETE") {
        setStatus("Återställningen blev inte klar. Försök igen. Inget projekt har tagits bort.");
        return;
      }
      setStatus("Återställningsnyckeln kunde inte användas.");
    }
  }

  function bindUi() {
    $("#workspaceSyncToggle")?.addEventListener("click", () => openPanel($("#workspaceSyncPanel")?.hidden !== false));
    $("#workspaceSyncClose")?.addEventListener("click", () => {
      try {
        if (sessionStorage.getItem(RECOVERY_FLAG)) sessionStorage.setItem(RECOVERY_DISMISS, "1");
      } catch {}
      openPanel(false);
    });
    $("#workspacePairStart")?.addEventListener("click", startPairing);
    $("#workspacePairComplete")?.addEventListener("click", completePairing);
    $("#workspaceRecover")?.addEventListener("click", recoverWorkspace);
    $("#workspaceRecoveryAck")?.addEventListener("click", () => {
      try {
        sessionStorage.removeItem(RECOVERY_FLAG);
        sessionStorage.removeItem(RECOVERY_DISMISS);
      } catch {}
      renderPanel();
    });
  }

  const ready = syncWorkspace().catch(() => {
    snapshot = null;
    return null;
  });

  window.nyaNinjaWorkspaceReady = ready;
  window.nyaNinjaClaimWorkspace = () => syncWorkspace({ adoptActive: false }).catch(() => null);
  window.nyaNinjaWorkspaceSnapshot = () => snapshot;

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bindUi, { once: true });
  else bindUi();

  setInterval(() => {
    if (document.hidden || !snapshot) return;
    api("/v1/workspace").then(payload => {
      if (!snapshot || payload.revision === snapshot.revision) return;
      snapshot = payload;
      applySnapshot(payload);
      window.dispatchEvent(new CustomEvent("nyaninja:workspace"));
      renderPanel();
    }).catch(() => {});
  }, 4000);
})();
