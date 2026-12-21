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
  function applySnapshot(snapshot, { followActive = false } = {}) {
    if (!snapshot || !Array.isArray(snapshot.projects)) return { changedIdentity: false };
    const startedId = localStorage.getItem(PROJECT_KEY);
    const startedKey = startedId ? localStorage.getItem("nyaninja.project-key.v1:" + startedId) : null;
    const startedMission = startedId ? localStorage.getItem("nyaninja.mission.v1:" + startedId + ":confirmed") : null;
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
    const activeProject = snapshot.active?.projectId;
    const activeMission = typeof snapshot.active?.missionId === "string" ? snapshot.active.missionId : null;
    const canFollow = /^[a-f0-9]{32}$/.test(activeProject || "") && list.some(item => item.id === activeProject);
    // A paired device opens the shared active work. An unpaired fresh browser may adopt it only
    // when this browser has no local work of its own. Local projects are never deleted.
    if (canFollow && (followActive && snapshot.paired === true ||
        (localBefore.length <= 1 && !currentHasLocalMark))) {
      nextId = activeProject;
      try { localStorage.setItem(PROJECT_KEY, nextId); } catch {}
      if (activeMission) {
        try {
          localStorage.setItem("nyaninja.mission.v1:" + nextId, activeMission);
          localStorage.setItem("nyaninja.mission.v1:" + nextId + ":confirmed", activeMission);
        } catch {}
      }
    }
    const nextKey = nextId ? localStorage.getItem("nyaninja.project-key.v1:" + nextId) : null;
    const nextMission = nextId ? localStorage.getItem("nyaninja.mission.v1:" + nextId + ":confirmed") : null;
    return {
      changedIdentity: nextId !== startedId || (nextId === startedId && startedKey !== nextKey) ||
        (followActive && snapshot.paired === true && nextId === startedId && nextMission && nextMission !== startedMission),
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
  let lastActive = "";
  let bootSettled = false;

  function reloadAdopted(active) {
    const url = new URL(location.href);
    const missionId = typeof active?.missionId === "string" ? active.missionId : "";
    if (/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(missionId)) url.searchParams.set("mission", missionId);
    else url.searchParams.delete("mission");
    location.replace(url.pathname + url.search + url.hash);
  }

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
      const applied = applySnapshot(claimed, { followActive: adoptActive && claimed.paired === true });
      const adoptTarget = (claimed.active?.projectId || "") + ":" + (claimed.active?.missionId || "");
      if (adoptActive && applied.changedIdentity && sessionStorage.getItem(RELOAD_FLAG) !== adoptTarget) {
        try { sessionStorage.setItem(RELOAD_FLAG, adoptTarget); } catch {}
        reloadAdopted(claimed.active);
        return claimed;
      }
      bootSettled = true;
      rememberActive();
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
    const recoveryCopy = $("#workspaceRecoveryCopy");
    if (recoveryCopy) recoveryCopy.hidden = !recovery;
    const pairCopy = $("#workspacePairCopy");
    const pairCode = ($("#workspacePairCode")?.textContent || "").trim();
    if (pairCopy) pairCopy.hidden = !/^[A-Z0-9]{8}$/.test(pairCode);
    if (!snapshot) { setStatus("Arbetsytan synkas när servern svarar."); return; }
    const count = Array.isArray(snapshot.projects) ? snapshot.projects.length : 0;
    const limit = Number.isSafeInteger(snapshot.projectLimit) ? snapshot.projectLimit : null;
    const blocked = Array.isArray(snapshot.conflicts) ? snapshot.conflicts.length : 0;
    setStatus((snapshot.paired ? "Kopplad. " : "Inte kopplad än. ") +
      count + " projekt i den gemensamma arbetsytan." +
      (limit ? " Högst " + limit + " projekt." : "") +
      (blocked === 1 ? " 1 projekt kunde inte tas med eftersom det redan hör till en annan arbetsyta."
        : blocked ? " " + blocked + " projekt kunde inte tas med eftersom de redan hör till en annan arbetsyta." : ""));
    renderDevices();
  }

  function deviceLabel(device, index) {
    if (device.current) return "Den här enheten";
    return "Annan enhet " + index;
  }

  function renderDevices() {
    const box = $("#workspaceDeviceList");
    if (!box) return;
    const devices = Array.isArray(snapshot?.devices) ? snapshot.devices : [];
    box.replaceChildren();
    box.hidden = devices.length < 2;
    if (devices.length < 2) return;
    let other = 0;
    for (const device of devices) {
      if (!device.current) other += 1;
      const row = document.createElement("div");
      row.className = "workspace-sync-device";
      const name = document.createElement("span");
      name.textContent = deviceLabel(device, other);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "rail-action";
      button.textContent = "Koppla från";
      button.addEventListener("click", () => revokeDevice(device.sessionId, device.current === true));
      row.append(name, button);
      box.append(row);
    }
  }

  async function refreshDevices() {
    if (!snapshot) return;
    try {
      const payload = await api("/v1/workspace/devices");
      snapshot = { ...snapshot, devices: payload.devices || [], sessionId: payload.sessionId || snapshot.sessionId };
      renderDevices();
    } catch {}
  }

  async function revokeDevice(sessionId, current) {
    try {
      const payload = await api("/v1/workspace/devices/revoke", { method: "POST", body: JSON.stringify({ sessionId }) });
      if (payload.current || current) {
        snapshot = null;
        setStatus("Den här enheten är frånkopplad. Projekten på enheten finns kvar.");
        renderDevices();
        return;
      }
      snapshot = { ...snapshot, devices: payload.devices || [] };
      setStatus("Enheten är frånkopplad. De andra enheterna fortsätter som vanligt.");
      renderDevices();
    } catch {
      setStatus("Enheten kunde inte kopplas från.");
    }
  }

  function openPanel(open) {
    const panel = $("#workspaceSyncPanel");
    const toggle = $("#workspaceSyncToggle");
    if (!panel || !toggle) return;
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      renderPanel();
      refreshDevices();
      $("#workspaceSyncClose")?.focus();
    } else {
      ($("#studioRail")?.hidden ? $("#studioMenuToggle") : toggle)?.focus();
    }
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
      renderPanel();
      setStatus("Koden gäller i 10 minuter. Skriv in den på den andra enheten.");
    } catch {
      setStatus("Kopplingskoden kunde inte skapas.");
    }
  }

  function pairingCodeFromInput() {
    return String($("#workspacePairInput")?.value || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  }

  async function completePairing() {
    const input = $("#workspacePairInput");
    const code = pairingCodeFromInput();
    if (input) input.value = code;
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

  async function copyText(value, done) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setStatus(done);
    } catch {
      setStatus("Kunde inte kopiera. Markera texten och kopiera den själv.");
    }
  }

  function rememberActive(override = {}) {
    const context = window.nyaNinjaProjectContext || {};
    const storedId = (() => { try { return localStorage.getItem(PROJECT_KEY); } catch { return ""; } })();
    const projectId = /^[a-f0-9]{32}$/.test(override.projectId || "") ? override.projectId
      : /^[a-f0-9]{32}$/.test(context.projectId || "") ? context.projectId
      : storedId;
    if (!/^[a-f0-9]{32}$/.test(projectId || "") || !snapshot) return;
    let missionId = typeof override.missionId === "string" ? override.missionId : null;
    if (!missionId) {
      try { missionId = localStorage.getItem("nyaninja.mission.v1:" + projectId + ":confirmed"); } catch {}
    }
    if (missionId && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(missionId)) missionId = null;
    const signature = projectId + ":" + (missionId || "");
    if (signature === lastActive) return;
    // A paired device that has not finished opening the shared conversation must not
    // publish its previous local project or mission over the workspace.
    if (!bootSettled && snapshot?.paired === true && snapshot.active?.projectId &&
        (snapshot.active.projectId !== projectId || (snapshot.active.missionId || null) !== (missionId || null))) {
      return;
    }
    lastActive = signature;
    api("/v1/workspace/active", {
      method: "PUT",
      body: JSON.stringify({ projectId, missionId })
    }).then(payload => {
      snapshot = { ...payload, devices: snapshot?.devices };
    }).catch(() => {
      if (lastActive === signature) lastActive = "";
    });
  }

  function closePanel() {
    try {
      if (sessionStorage.getItem(RECOVERY_FLAG)) sessionStorage.setItem(RECOVERY_DISMISS, "1");
    } catch {}
    openPanel(false);
  }

  function bindUi() {
    $("#workspaceSyncToggle")?.addEventListener("click", () => openPanel($("#workspaceSyncPanel")?.hidden !== false));
    $("#workspaceSyncClose")?.addEventListener("click", closePanel);
    $("#workspaceSyncPanel")?.addEventListener("click", event => {
      if (event.target === $("#workspaceSyncPanel")) closePanel();
    });
    $("#workspacePairStart")?.addEventListener("click", startPairing);
    $("#workspacePairComplete")?.addEventListener("click", completePairing);
    $("#workspaceRecover")?.addEventListener("click", recoverWorkspace);
    $("#workspacePairInput")?.addEventListener("input", event => {
      event.target.value = pairingCodeFromInput();
    });
    $("#workspacePairInput")?.addEventListener("keydown", event => {
      if (event.key === "Enter") { event.preventDefault(); completePairing(); }
    });
    $("#workspaceRecoverInput")?.addEventListener("keydown", event => {
      if (event.key === "Enter") { event.preventDefault(); recoverWorkspace(); }
    });
    $("#workspaceRecoveryCopy")?.addEventListener("click", () => {
      const recovery = (() => { try { return sessionStorage.getItem(RECOVERY_FLAG) || ""; } catch { return ""; } })();
      copyText(recovery, "Nyckeln är kopierad. Spara den innan du stänger.");
    });
    $("#workspacePairCopy")?.addEventListener("click", () => {
      copyText(($("#workspacePairCode")?.textContent || "").trim(), "Koden är kopierad.");
    });
    $("#workspaceRecoveryAck")?.addEventListener("click", () => {
      try {
        sessionStorage.removeItem(RECOVERY_FLAG);
        sessionStorage.removeItem(RECOVERY_DISMISS);
      } catch {}
      renderPanel();
    });
    document.addEventListener("keydown", event => {
      if (event.key !== "Escape" || $("#workspaceSyncPanel")?.hidden !== false) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closePanel();
    });
  }

  const ready = syncWorkspace().catch(() => {
    snapshot = null;
    return null;
  });

  window.nyaNinjaWorkspaceReady = ready;
  window.nyaNinjaClaimWorkspace = () => syncWorkspace({ adoptActive: false }).catch(() => null);
  window.nyaNinjaWorkspaceSnapshot = () => snapshot;
  window.nyaNinjaRememberWorkspaceActive = override => rememberActive(override);

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bindUi, { once: true });
  else bindUi();

  async function pollWorkspace() {
    if (document.hidden || !snapshot) return;
    try {
      const payload = await api("/v1/workspace");
      if (!snapshot) return;
      const devices = snapshot.devices;
      if (payload.revision === snapshot.revision) {
        snapshot = { ...payload, devices };
        window.dispatchEvent(new CustomEvent("nyaninja:workspace", { detail: { unchanged: true } }));
        return;
      }
      snapshot = { ...payload, devices };
      const applied = applySnapshot(payload, { followActive: false });
      if (applied.changedIdentity && sessionStorage.getItem(RELOAD_FLAG) !== "1") {
        try { sessionStorage.setItem(RELOAD_FLAG, "1"); } catch {}
        location.reload();
        return;
      }
      window.dispatchEvent(new CustomEvent("nyaninja:workspace"));
      renderPanel();
    } catch (error) {
      if (error?.status === 401) {
        snapshot = null;
        setStatus("Den här enheten är inte kopplad längre. Projekten på enheten finns kvar.");
        window.dispatchEvent(new CustomEvent("nyaninja:workspace", { detail: { revoked: true } }));
      }
    }
  }

  setInterval(pollWorkspace, 2500);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") pollWorkspace(); });
  window.addEventListener("online", () => { pollWorkspace(); });
})();
