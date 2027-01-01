(() => {
  const PROJECTS_KEY = "nyaninja.projects.v1";
  const PROJECT_KEY = "nyaninja.project.v1";
  const RELOAD_FLAG = "nyaninja.workspace-reload.v1";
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
    let nextId = currentId;
    const activeProject = snapshot.active?.projectId;
    const activeMission = typeof snapshot.active?.missionId === "string" ? snapshot.active.missionId : null;
    const canFollow = /^[a-f0-9]{32}$/.test(activeProject || "") && list.some(item => item.id === activeProject);
    // Sync imports projects and credentials, but never replaces an existing local selection.
    if (followActive && canFollow && !currentId) {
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
        (followActive && (snapshot.account === true || snapshot.paired === true) && nextId === startedId && nextMission && nextMission !== startedMission),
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

  let openingSharedMission = false;
  function openSharedHome() {
    if (openingSharedMission) return true;
    const url = new URL(location.href);
    if (url.search || url.hash || document.hidden || !snapshot?.account) return false;
    if (window.nyaNinjaProjectContext?.draft === false || $("#commandInput")?.value ||
        $("#commandForm")?.classList.contains("busy") || $("#chatAttachment")?.classList.contains("active")) return false;
    const { projectId, missionId } = snapshot.active || {};
    if (!/^[a-f0-9]{32}$/.test(projectId || "") || typeof missionId !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(missionId)) return false;
    const project = snapshot.projects?.find(item => item.projectId === projectId);
    if (!/^[a-f0-9]{64}$/.test(project?.projectKey || "")) return false;
    try {
      if (localStorage.getItem("nyaninja.project-key.v1:" + projectId) !== project.projectKey) return false;
    } catch { return false; }
    url.searchParams.set("projectId", projectId);
    url.searchParams.set("mission", missionId);
    openingSharedMission = true;
    location.replace(url.pathname + url.search);
    return true;
  }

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
      const claimed = await claimLocal();
      snapshot = { ...claimed, account: session.account === true || claimed.account === true };
      const shared = snapshot.account === true || snapshot.paired === true;
      const applied = applySnapshot(snapshot, { followActive: adoptActive && shared });
      if (openSharedHome()) return claimed;
      const adoptTarget = (claimed.active?.projectId || "") + ":" + (claimed.active?.missionId || "");
      if (adoptActive && applied.changedIdentity && sessionStorage.getItem(RELOAD_FLAG) !== adoptTarget) {
        if (document.getElementById("commandForm")?.classList.contains("busy")) {
          bootSettled = true;
          rememberActive();
          return claimed;
        }
        try { sessionStorage.setItem(RELOAD_FLAG, adoptTarget); } catch {}
        reloadAdopted(claimed.active);
        return claimed;
      }
      bootSettled = true;
      rememberActive();
      try { sessionStorage.removeItem(RELOAD_FLAG); } catch {}
      renderPanel();
      return claimed;
    })().finally(() => { syncing = null; });
    return syncing;
  }

  function setStatus(text) {
    const node = $("#workspaceSyncStatus");
    if (node) node.textContent = text;
  }

  function renderPanel() {
    if (!snapshot) { setStatus("Arbetsytan öppnas när inloggningen är klar."); return; }
    const count = Array.isArray(snapshot.projects) ? snapshot.projects.length : 0;
    const limit = Number.isSafeInteger(snapshot.projectLimit) ? snapshot.projectLimit : null;
    const blocked = Array.isArray(snapshot.conflicts) ? snapshot.conflicts.length : 0;
    const shared = snapshot.account === true || snapshot.paired === true;
    setStatus((shared ? "Samma arbetsyta på alla enheter. " : "Arbetsytan är lokal för den här webbläsaren. ") +
      count + " projekt i den gemensamma arbetsytan." +
      (limit ? " Högst " + limit + " projekt." : "") +
      (blocked === 1 ? " 1 projekt kunde inte tas med eftersom det redan hör till en annan arbetsyta."
        : blocked ? " " + blocked + " projekt kunde inte tas med eftersom de redan hör till en annan arbetsyta." : ""));
    renderDevices();
  }

  function deviceLabel(device, index) {
    if (device.current) return "Den här enheten";
    return "Annan session " + index;
  }

  function renderDevices() {
    const box = $("#workspaceDeviceList");
    if (!box) return;
    const devices = Array.isArray(snapshot?.devices) ? snapshot.devices : [];
    box.replaceChildren();
    box.hidden = devices.length === 0;
    if (devices.length === 0) return;
    let other = 0;
    for (const device of [...devices].sort((a, b) => Number(Boolean(b.current)) - Number(Boolean(a.current)))) {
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

  function rememberActive(override = {}) {
    const context = window.nyaNinjaProjectContext || {};
    if (openingSharedMission || (!context.projectId && !override.projectId) || (context.draft && !override.projectId)) return;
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
    // An explicit ?projectId= link can still be waiting for that project's key.
    // Do not publish the browser's previous local project over the workspace.
    const requestedProject = new URLSearchParams(location.search).get("projectId");
    if (/^[a-f0-9]{32}$/.test(requestedProject || "") && requestedProject !== projectId) return;
    // A paired device that has not finished opening the shared conversation must not
    // publish its previous local project or mission over the workspace.
    if (!bootSettled && (snapshot?.account === true || snapshot?.paired === true) && snapshot.active?.projectId &&
        (snapshot.active.projectId !== projectId || (snapshot.active.missionId || null) !== (missionId || null))) {
      return;
    }
    lastActive = signature;
    const publish = () => api("/v1/workspace/active", {
      method: "PUT",
      body: JSON.stringify({ projectId, missionId })
    }).then(payload => {
      snapshot = { ...payload, devices: snapshot?.devices, account: snapshot?.account === true || payload.account === true };
    });
    publish().catch(async error => {
      // A freshly created project is not in the workspace until claim finishes.
      if (error?.status === 400) {
        try {
          await claimLocal();
          await publish();
          return;
        } catch {}
      }
      if (lastActive === signature) lastActive = "";
    });
  }

  function closePanel() {
    openPanel(false);
  }

  function bindUi() {
    $("#workspaceSyncToggle")?.addEventListener("click", () => openPanel($("#workspaceSyncPanel")?.hidden !== false));
    $("#workspaceSyncClose")?.addEventListener("click", closePanel);
    $("#workspaceSyncPanel")?.addEventListener("click", event => {
      if (event.target === $("#workspaceSyncPanel")) closePanel();
    });
    document.addEventListener("keydown", event => {
      if (event.key !== "Escape" || $("#workspaceSyncPanel")?.hidden !== false) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closePanel();
    });
  }

  const ready = syncWorkspace({ adoptActive: Boolean(new URLSearchParams(location.search).get("mission")) }).catch(error => {
    snapshot = null;
    if (error?.message === "OWNER_WORKSPACE_ACCESS_REQUIRED" || error?.message === "OWNER_WORKSPACE_ACCESS_DENIED") {
      setStatus("Logga in för att öppna arbetsytan.");
    }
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
        snapshot = { ...payload, devices, account: snapshot.account === true || payload.account === true };
        if (openSharedHome()) return;
        window.dispatchEvent(new CustomEvent("nyaninja:workspace", { detail: { unchanged: true } }));
        return;
      }
      snapshot = { ...payload, devices, account: snapshot.account === true || payload.account === true };
      const applied = applySnapshot(payload, { followActive: false });
      if (openSharedHome()) return;
      if (applied.changedIdentity && sessionStorage.getItem(RELOAD_FLAG) !== "1") {
        if (document.getElementById("commandForm")?.classList.contains("busy")) return;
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
