export function attachApprovalCard(item, payload, {
  projectId, missionId, projectKey, onContinue
} = {}) {
  if (!item || !payload || typeof payload.permitId !== "string" ||
      typeof payload.actionDigest !== "string" || !projectId || !missionId || !projectKey) return;
  item._approvalIds ||= new Set();
  if (item._approvalIds.has(payload.permitId)) return;
  item._approvalIds.add(payload.permitId);

  const url = "/v1/projects/" + encodeURIComponent(projectId) +
    "/missions/" + encodeURIComponent(missionId) +
    "/permits/" + encodeURIComponent(payload.permitId);
  const card = document.createElement("section");
  card.className = "approval-card";
  card.dataset.state = "loading";
  card.setAttribute("aria-label", "Godkännande");
  const heading = document.createElement("strong");
  heading.textContent = "Behöver ditt godkännande";
  const summary = document.createElement("p");
  summary.className = "approval-summary";
  summary.textContent = String(payload.summary || "Kontrollerar den exakta åtgärden…");
  const status = document.createElement("p");
  status.className = "approval-status";
  status.setAttribute("role", "status");
  status.textContent = "Kontrollerar åtgärden mot projektjournalen…";
  const details = document.createElement("details");
  details.className = "approval-technical";
  const summaryLabel = document.createElement("summary");
  summaryLabel.textContent = "Tekniska detaljer";
  const detail = document.createElement("pre");
  detail.textContent = "Hämtar…";
  const digest = document.createElement("code");
  digest.textContent = "Fingeravtryck · " + payload.actionDigest.slice(0, 16) + "…";
  details.append(summaryLabel, detail, digest);
  const actions = document.createElement("div");
  actions.className = "approval-actions";
  const approve = document.createElement("button");
  approve.type = "button";
  approve.className = "button-primary";
  approve.textContent = "Godkänn";
  approve.disabled = true;
  const deny = document.createElement("button");
  deny.type = "button";
  deny.className = "button-secondary";
  deny.textContent = "Avvisa";
  deny.disabled = true;
  actions.append(approve, deny);
  card.append(heading, summary, status, actions, details);
  item.append(card);

  let approved = false;
  let continuePrompt = "Fortsätt samma uppdrag nu när den exakta åtgärden har godkänts.";
  const setState = (state, message) => {
    card.dataset.state = state;
    status.textContent = message;
    heading.textContent = state === "denied" ? "Avvisat"
      : state === "expired" ? "Godkännandet har gått ut"
      : state === "approved" ? "Godkänt"
      : state === "done" ? "Godkänt och utfört"
      : state === "superseded" ? "Inte längre aktuellt"
      : "Behöver ditt godkännande";
    approve.disabled = state !== "pending" && state !== "approved";
    deny.disabled = state !== "pending";
    actions.hidden = !["pending", "approved"].includes(state);
  };
  card._supersede = async () => {
    if (!["pending", "loading"].includes(card.dataset.state)) return;
    setState("superseded", "Du skickade ett nytt meddelande. Den tidigare åtgärden utförs inte.");
    try { await request("/deny", { actionDigest: payload.actionDigest }); } catch {}
  };

  const request = async (suffix = "", body = null) => {
    const response = await fetch(url + suffix, {
      method: body ? "POST" : "GET",
      headers: {
        Accept: "application/json",
        "x-nyaninja-project-key": projectKey,
        ...(body ? { "content-type": "application/json" } : {})
      },
      credentials: "same-origin",
      cache: "no-store",
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok !== true) throw new Error(data?.message || data?.error || "Godkännandet kunde inte kontrolleras.");
    return data;
  };

  void (async () => {
    try {
      const data = await request();
      if (data.permit?.actionDigest !== payload.actionDigest) throw new Error("Åtgärdens fingeravtryck stämmer inte. Ingenting utförs.");
      const redact = value => {
        if (Array.isArray(value)) return value.map(redact);
        if (value && typeof value === "object") {
          const result = {};
          for (const [key, entry] of Object.entries(value)) {
            result[key] = /(secret|token|password|credential|authorization|api.?key)/i.test(key) ? "[REDACTED]" : redact(entry);
          }
          return result;
        }
        if (typeof value === "string" && value.length > 240) return value.slice(0, 240) + "…";
        return value;
      };
      detail.textContent = JSON.stringify(redact(data.permit.action), null, 2);
      summary.textContent = String(payload.summary || "Åtgärden är kontrollerad och bunden till sitt fingeravtryck.");
      if (data.permit.status === "approved" || data.permit.status === "consumed") {
        approved = true;
        setState("approved", "Åtgärden är redan godkänd. Fortsätt samma uppdrag när du vill.");
        approve.textContent = "Fortsätt uppdraget";
      } else if (data.permit.status === "pending") {
        setState("pending", "Godkännandet gäller bara den här exakta åtgärden och kan användas en gång.");
        approve.disabled = false;
        deny.disabled = false;
      } else if (data.permit.status === "denied") setState("denied", "Du avvisade åtgärden. Ingenting utfördes.");
      else if (data.permit.status === "expired") setState("expired", "Åtgärden utfördes inte. Be NyaNinja försöka igen om du fortfarande vill.");
      else setState("superseded", "Godkännandet kan inte längre användas.");
    } catch (error) {
      setState("error", String(error.message || "Godkännandet kunde inte verifieras. Ingenting utförs."));
      approve.disabled = true;
      deny.disabled = true;
    }
  })();

  deny.addEventListener("click", async () => {
    deny.disabled = true;
    approve.disabled = true;
    status.textContent = "Sparar ditt avvisande…";
    try {
      const result = await request("/deny", { actionDigest: payload.actionDigest });
      if (result.permit?.status !== "denied") throw new Error("Avvisandet bekräftades inte.");
      setState("denied", "Du avvisade åtgärden. Ingenting utfördes.");
    } catch (error) {
      status.textContent = String(error.message || "Avvisandet kunde inte sparas. Åtgärden utförs inte.");
      deny.disabled = false;
    }
  });

  approve.addEventListener("click", async () => {
    if (approved) {
      approve.disabled = true;
      status.textContent = "Fortsätter samma uppdrag…";
      onContinue?.(continuePrompt);
      return;
    }
    approve.disabled = true;
    deny.disabled = true;
    status.textContent = "Sparar ditt godkännande…";
    try {
      const result = await request("/approve", { actionDigest: payload.actionDigest });
      if (!["approved", "consumed"].includes(result.permit?.status)) throw new Error("Godkännandet bekräftades inte.");
      approved = true;
      if (result.application?.status === "applied") {
        continuePrompt = "Bygg om den applicerade reparationskandidaten. Kör Browser Run och, om projektet är ett spel, gameplay-verifiering mot exakt det nya artifact-digestet. Rapportera endast verifierade resultat och markera saknad evidens som not_run.";
        summary.textContent = "Reparationskandidaten applicerades atomiskt. Nytt bygge och Browser Run återstår.";
      }
      setState("approved", "Godkänt. NyaNinja kan fortsätta samma uppdrag.");
      approve.textContent = result.application?.status === "applied" ? "Fortsätt med bygge och verifiering" : "Fortsätt uppdraget";
      onContinue?.(continuePrompt);
    } catch (error) {
      status.textContent = String(error.message || "Godkännandet kunde inte sparas. Åtgärden utförs inte.");
      approve.disabled = false;
      deny.disabled = false;
    }
  });
  return card;
}
