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
    const current = list.find(item => item.id === currentId);
    const currentHasLocalMark = Boolean(current?.title) || Boolean(localStorage.getItem("nyaninja.mission.v1:" + currentId));
    let nextId = currentId;
    const activeProject = snapshot.active?.projectId;
    const activeMission = typeof snapshot.active?.missionId === "string" ? snapshot.active.missionId : null;
    const canFollow = /^[a-f0-9]{32}$/.test(activeProject || "") && list.some(item => item.id === activeProject);
    const shared = snapshot.shared === true || snapshot.paired === true;
    // A signed-in device opens the shared active work. A fresh browser may adopt it only
    // when this browser has no local work of its own. Local projects are never deleted.
    if (canFollow && (followActive && shared ||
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
        (followActive && shared && nextId === startedId && nextMission && nextMission !== startedMission),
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

  function bytesFromBase64url(value) {
    const padded = String(value || "").replace(/-/g, "+").replace(/_/g, "/") + "===".slice((String(value || "").length + 3) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }
  function base64urlFromBytes(value) {
    const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer || value);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }
  function hexToBytes(value) {
    const hex = String(value || "");
    const bytes = new Uint8Array(hex.length / 2);
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
    return bytes;
  }

  let snapshot = null;
  let account = null;
  let syncing = null;
  let lastActive = "";
  let bootSettled = false;
  let readyResolve = null;
  const ready = new Promise(resolve => { readyResolve = resolve; });

  function settleReady(value) {
    bootSettled = true;
    if (readyResolve) { readyResolve(value); readyResolve = null; }
  }

  function loginRequiredByAccount(current = account) {
    return current?.loginRequired === true || current?.enrolled === true && current?.authenticated !== true;
  }

  function loginRequiredByError(error) {
    return error?.status === 401 && (
      error?.message === "OWNER_ACCOUNT_LOGIN_REQUIRED" ||
      loginRequiredByAccount()
    );
  }

  function setGate(open, { mode = "login", message = "" } = {}) {
    const gate = $("#ownerAccountGate");
    const studio = $("#studio");
    if (gate) gate.hidden = !open;
    if (studio) studio.hidden = open;
    document.body.classList.toggle("owner-locked", open);
    const title = $("#ownerAccountTitle");
    const copy = $("#ownerAccountCopy");
    const action = $("#ownerAccountAction");
    const status = $("#ownerAccountStatus");
    if (title) title.textContent = mode === "enroll" ? "Säkra NyaNinja" : "Logga in på NyaNinja";
    if (copy) {
      copy.textContent = mode === "enroll"
        ? "Skapa en passkey på den här enheten. Sedan öppnar telefon, dator och surfplatta samma arbetsyta automatiskt."
        : "Samma arbetsyta på alla enheter. Logga in med passkey första gången på en ny enhet.";
    }
    if (action) action.textContent = mode === "enroll" ? "Skapa passkey" : "Logga in med passkey";
    if (action) action.dataset.mode = mode;
    if (status) status.textContent = message;
  }

  function setAccountStatus(text) {
    const status = $("#ownerAccountStatus");
    if (status) status.textContent = text || "";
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

  async function refreshAccount() {
    try { account = await api("/v1/account"); }
    catch { account = null; }
    return account;
  }

  async function syncWorkspace({ adoptActive = true } = {}) {
    if (syncing) return syncing;
    syncing = (async () => {
      const current = await refreshAccount();
      if (loginRequiredByAccount(current)) {
        snapshot = null;
        setGate(true, { mode: "login" });
        settleReady(null);
        return null;
      }
      setGate(false);
      let session;
      try {
        session = await api("/v1/workspace/session", { method: "POST", body: "{}" });
      } catch (error) {
        if (loginRequiredByError(error)) {
          snapshot = null;
          setGate(true, { mode: "login" });
          settleReady(null);
          return null;
        }
        // Studio browser proofs and a missing account service still open the local project.
        snapshot = null;
        settleReady(null);
        return null;
      }
      let claimed;
      try {
        claimed = await claimLocal();
      } catch (error) {
        if (loginRequiredByError(error)) {
          snapshot = null;
          setGate(true, { mode: "login" });
          settleReady(null);
          return null;
        }
        snapshot = session;
        settleReady(session);
        return session;
      }
      snapshot = claimed;
      const applied = applySnapshot(claimed, { followActive: adoptActive && (claimed.shared === true || claimed.paired === true) });
      const adoptTarget = (claimed.active?.projectId || "") + ":" + (claimed.active?.missionId || "");
      if (adoptActive && applied.changedIdentity && sessionStorage.getItem(RELOAD_FLAG) !== adoptTarget) {
        try { sessionStorage.setItem(RELOAD_FLAG, adoptTarget); } catch {}
        reloadAdopted(claimed.active);
        return claimed;
      }
      rememberActive();
      try { sessionStorage.removeItem(RELOAD_FLAG); } catch {}
      const after = await refreshAccount();
      if (after?.canEnroll === true) setGate(true, { mode: "enroll" });
      settleReady(claimed);
      return claimed;
    })().finally(() => { syncing = null; });
    return syncing;
  }

  async function createPasskey() {
    if (!window.PublicKeyCredential) {
      setAccountStatus("Den här webbläsaren saknar passkey. Öppna NyaNinja i en aktuell webbläsare.");
      return;
    }
    try {
      const options = await api("/v1/account/passkey/register/options", { method: "POST", body: "{}" });
      const publicKey = options.publicKey;
      const credential = await navigator.credentials.create({
        publicKey: {
          ...publicKey,
          challenge: bytesFromBase64url(publicKey.challenge),
          user: { ...publicKey.user, id: hexToBytes(publicKey.user.id) },
          excludeCredentials: (publicKey.excludeCredentials || []).map(item => ({
            type: "public-key",
            id: bytesFromBase64url(item.id)
          }))
        }
      });
      await api("/v1/account/passkey/register", {
        method: "POST",
        body: JSON.stringify({
          challenge: publicKey.challenge,
          clientDataJSON: base64urlFromBytes(credential.response.clientDataJSON),
          attestationObject: base64urlFromBytes(credential.response.attestationObject)
        })
      });
      setGate(false);
      await syncWorkspace();
    } catch (error) {
      if (error?.name === "NotAllowedError") {
        setAccountStatus("Passkey skapades inte. Försök igen när du är redo.");
        return;
      }
      setAccountStatus("Kontot kunde inte säkras. Befintligt arbete finns kvar.");
    }
  }

  async function loginPasskey() {
    if (!window.PublicKeyCredential) {
      setAccountStatus("Den här webbläsaren saknar passkey. Öppna NyaNinja i en aktuell webbläsare.");
      return;
    }
    try {
      const options = await api("/v1/account/passkey/login/options", { method: "POST", body: "{}" });
      const publicKey = options.publicKey;
      const assertion = await navigator.credentials.get({
        publicKey: {
          ...publicKey,
          challenge: bytesFromBase64url(publicKey.challenge)
        }
      });
      await api("/v1/account/passkey/login", {
        method: "POST",
        body: JSON.stringify({
          challenge: publicKey.challenge,
          credentialId: base64urlFromBytes(assertion.rawId),
          clientDataJSON: base64urlFromBytes(assertion.response.clientDataJSON),
          authenticatorData: base64urlFromBytes(assertion.response.authenticatorData),
          signature: base64urlFromBytes(assertion.response.signature)
        })
      });
      setGate(false);
      await syncWorkspace();
    } catch (error) {
      if (error?.name === "NotAllowedError") {
        setAccountStatus("Inloggningen avbröts. Försök igen.");
        return;
      }
      setAccountStatus("Inloggningen misslyckades. Arbetsytan är fortfarande låst.");
    }
  }

  async function logout() {
    try {
      await api("/v1/account/logout", { method: "POST", body: "{}" });
    } catch {}
    snapshot = null;
    account = { enrolled: true, loginRequired: true };
    setGate(true, { mode: "login", message: "Du är utloggad på den här enheten." });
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
    // A signed-in device that has not finished opening the shared conversation must not
    // publish its previous local project or mission over the workspace.
    if (!bootSettled && (snapshot?.shared === true || snapshot?.paired === true) && snapshot.active?.projectId &&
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

  function bindUi() {
    $("#ownerAccountAction")?.addEventListener("click", () => {
      if ($("#ownerAccountAction")?.dataset.mode === "enroll") createPasskey();
      else loginPasskey();
    });
    $("#ownerAccountLogout")?.addEventListener("click", logout);
  }

  window.nyaNinjaWorkspaceReady = ready;
  window.nyaNinjaClaimWorkspace = () => syncWorkspace({ adoptActive: false }).catch(() => null);
  window.nyaNinjaWorkspaceSnapshot = () => snapshot;
  window.nyaNinjaRememberWorkspaceActive = override => rememberActive(override);

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bindUi, { once: true });
  else bindUi();

  syncWorkspace().catch(() => {
    snapshot = null;
    if (loginRequiredByAccount()) {
      setGate(true, { mode: "login", message: "NyaNinja kunde inte nå arbetsytan." });
    } else {
      setGate(false);
    }
    settleReady(null);
  });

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
    } catch (error) {
      if (error?.status === 401) {
        snapshot = null;
        setGate(true, { mode: account?.enrolled ? "login" : "enroll", message: "Logga in igen för att fortsätta." });
        window.dispatchEvent(new CustomEvent("nyaninja:workspace", { detail: { revoked: true } }));
      }
    }
  }

  setInterval(pollWorkspace, 2500);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") pollWorkspace(); });
  window.addEventListener("online", () => { pollWorkspace(); });
})();
