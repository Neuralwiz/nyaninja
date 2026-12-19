(()=>{
const $ = selector => document.querySelector(selector);
const context = () => window.nyaNinjaProjectContext || {};
const safe = value => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
const endpoint = (suffix = "") => "/v1/projects/" + encodeURIComponent(context().projectId || "") + suffix;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function explain(code) {
  return ({
    PROJECT_ACCESS_COOKIE_REQUIRED: "Projektåtkomst saknas. Öppna studion igen.",
    PROJECT_ACCESS_DENIED: "Projektets åtkomst kunde inte verifieras.",
    PROJECT_CONNECTION_VAULT_KEY_UNAVAILABLE: "GitHub-anslutningens krypteringsnyckel saknas.",
    GITHUB_CONNECTION_NOT_FOUND: "Inget verifierat GitHub-konto är anslutet till projektet.",
    GITHUB_TOKEN_REAUTH_REQUIRED: "GitHub-sessionen behöver återanslutas.",
    GITHUB_REPOSITORY_NOT_GRANTED: "GitHub-kontot har inte gett NyaNinja åtkomst till repot.",
    GITHUB_PERMISSION_DENIED: "GitHub saknar nödvändig läsbehörighet.",
    GITHUB_RATE_LIMITED: "GitHub begränsar tillfälligt anropen. Försök igen senare."
  })[code] || "Kunde inte läsa GitHub (" + String(code || "UNKNOWN").slice(0, 70) + ").";
}
async function api(path, init = {}) {
  const { projectAccessKey } = context();
  if (!/^[a-f0-9]{32}$/.test(context().projectId || "") || !/^[a-f0-9]{64}$/.test(projectAccessKey || "")) {
    throw new Error("PROJECT_ACCESS_COOKIE_REQUIRED");
  }
  const response = await fetch(endpoint(path), {
    ...init, credentials: "same-origin", cache: "no-store",
    headers: {
      accept: "application/json",
      "x-nyaninja-project-key": projectAccessKey,
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...init.headers
    }
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok !== true) throw new Error(payload.error || "BOT_CONVERSATION_REQUEST_FAILED");
  return payload;
}

class BotConversationIntake {
  constructor() {
    this.profiles = [];
    this.connections = [];
    this.repositories = [];
    this.repositoryRequest = 0;
    this.busy = false;
    this.bypass = false;
    this.dialog = this.build();
    document.body.append(this.dialog);
    window.nyaBotConversationIntakeReady = true;
    document.addEventListener("click", event => {
      const button = event.target.closest("#newMissionButton");
      if (!button) return;
      if (this.bypass) { this.bypass = false; return; }
      event.preventDefault();
      event.stopImmediatePropagation();
      this.open();
    }, true);
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && this.dialog.open && !this.busy) this.close();
    });
  }

  build() {
    const dialog = element("dialog", "bot-intake");
    dialog.setAttribute("aria-labelledby", "botIntakeTitle");
    const shell = element("section", "bot-intake-shell");
    const header = element("header", "bot-intake-header");
    const identity = element("div", "bot-intake-identity");
    identity.append(element("span", "bot-intake-mark", "N"), element("span", "bot-intake-kicker", "NYANINJA · BOT STUDIO"));
    const close = element("button", "bot-intake-close", "×");
    close.type = "button"; close.setAttribute("aria-label", "Stäng");
    close.addEventListener("click", () => this.close());
    header.append(identity, close);

    const intro = element("div", "bot-intake-intro");
    intro.append(element("p", "bot-intake-overline", "NYTT SPECIALISTUPPDRAG"));
    const title = element("h2", "", "Vad vill du få gjort?");
    title.id = "botIntakeTitle";
    intro.append(title);
    intro.append(element("p", "", "Beskriv målet med dina egna ord. Välj sedan vem som ska arbeta och vilket projekt uppdraget hör till."));
    const form = element("form", "bot-intake-form");
    form.addEventListener("submit", event => { event.preventDefault(); this.submit(); });

    const goalLabel = element("label", "bot-intake-label", "Ditt uppdrag");
    const goal = element("textarea", "bot-intake-goal");
    goal.name = "goal"; goal.required = true; goal.maxLength = 2000; goal.rows = 4;
    goal.placeholder = "Exempel: Granska repot, hitta de viktigaste problemen och reparera dem med tester och verifiering…";
    goalLabel.append(goal, element("span", "bot-intake-hint", "Vad är målet, och hur ser ett bra resultat ut?"));
    form.append(goalLabel);

    const choices = element("div", "bot-intake-choices");
    const botField = element("label", "bot-intake-label", "Specialist");
    const bot = element("select", "bot-intake-select"); bot.name = "bot";
    botField.append(bot, element("span", "bot-intake-hint", "Välj en botprofil eller låt NyaNinja välja rätt specialist."));
    const repoField = element("label", "bot-intake-label", "Repository / arbetsyta");
    const repo = element("select", "bot-intake-select"); repo.name = "repository";
    repo.append(new Option("NyaNinja-projektets arbetsyta", ""));
    repoField.append(repo, element("span", "bot-intake-hint", "GitHub-repos hämtas från projektets verifierade anslutning."));
    choices.append(botField, repoField); form.append(choices);

    const modeField = element("label", "bot-intake-label", "Arbetssätt");
    const mode = element("select", "bot-intake-select"); mode.name = "mode";
    mode.append(new Option("En specialist · fokuserat uppdrag", "single"));
    mode.append(new Option("Specialistteam · dela upp och samarbeta", "team"));
    modeField.append(mode, element("span", "bot-intake-hint", "Teamläget använder NyaNinjas befintliga Mission Core, med separata uppgifter, beroenden och oberoende granskning där det finns verifierade specialister."));
    form.append(modeField);

    const accountRow = element("div", "bot-intake-account-row");
    const accountField = element("label", "bot-intake-label", "GitHub-konto");
    const account = element("select", "bot-intake-select"); account.name = "account";
    accountField.append(account);
    const refField = element("label", "bot-intake-label", "Branch / ref (valfritt)");
    const ref = element("input", "bot-intake-input"); ref.name = "ref"; ref.maxLength = 255; ref.placeholder = "Standardbranch";
    refField.append(ref); accountRow.append(accountField, refField); form.append(accountRow);

    const repoStatus = element("div", "bot-intake-repo-status");
    repoStatus.setAttribute("role", "status"); repoStatus.setAttribute("aria-live", "polite");
    const actions = element("footer", "bot-intake-actions");
    const connect = element("a", "bot-intake-connect", "Anslut GitHub");
    connect.href = "./connections.html"; connect.target = "_self";
    const cancel = element("button", "bot-intake-cancel", "Avbryt"); cancel.type = "button";
    cancel.addEventListener("click", () => this.close());
    const start = element("button", "bot-intake-start", "Skapa konversation"); start.type = "submit";
    actions.append(connect, cancel, start); form.append(repoStatus, actions);
    shell.append(header, intro, form); dialog.append(shell);
    dialog.addEventListener("click", event => { if (event.target === dialog && !this.busy) this.close(); });
    this.fields = { form, goal, bot, repo, mode, account, ref, repoStatus, connect, cancel, start, accountRow };
    account.addEventListener("change", () => this.loadRepositories());
    return dialog;
  }

  async open() {
    this.dialog.showModal();
    this.fields.goal.value = "";
    this.fields.mode.value = "single";
    this.fields.ref.value = "";
    this.fields.repoStatus.textContent = "Kontrollerar botprofiler och GitHub-åtkomst…";
    this.fields.repoStatus.dataset.tone = "working";
    this.fields.goal.focus();
    await Promise.all([this.loadProfiles(), this.loadConnections()]);
  }
  close() {
    if (this.busy) return;
    if (this.dialog.open) this.dialog.close();
  }
  async loadProfiles() {
    const { bot } = this.fields;
    bot.replaceChildren(new Option("NyaNinja väljer specialist", ""));
    try {
      const result = await api("/bots");
      this.profiles = (result.profiles || []).filter(profile => profile && profile.retiredAt == null && profile.status !== "retired" && profile.active !== false);
      for (const profile of this.profiles) {
        const option = new Option(
          String(profile.role || profile.name || profile.id) + " · v" + String(profile.version || "?"),
          String(profile.id) + "@" + String(profile.version || "")
        );
        option.dataset.id = String(profile.id);
        option.dataset.version = String(profile.version || "");
        bot.append(option);
      }
    } catch {
      this.profiles = [];
      bot.replaceChildren(new Option("NyaNinja väljer specialist", ""));
    }
  }
  async loadConnections() {
    const { account, repo, connect, repoStatus, accountRow } = this.fields;
    account.replaceChildren();
    repo.replaceChildren(new Option("NyaNinja-projektets arbetsyta", ""));
    accountRow.hidden = true; connect.hidden = true;
    try {
      const result = await api("/connections/github");
      this.connections = (result.connections || []).filter(item => item.status === "verified");
      if (!this.connections.length) {
        repoStatus.textContent = "GitHub är inte anslutet till det här projektet. Du kan ändå starta en konversation i NyaNinjas egen arbetsyta.";
        repoStatus.dataset.tone = "neutral";
        connect.hidden = false;
        connect.href = "./connections.html?projectId=" + encodeURIComponent(context().projectId || "");
        return;
      }
      accountRow.hidden = this.connections.length < 2;
      for (const item of this.connections) account.append(new Option((item.subject || item.accountId) + " · GitHub", item.accountId));
      await this.loadRepositories();
    } catch (error) {
      repoStatus.textContent = explain(error.message) + " Du kan fortsätta i NyaNinjas egen arbetsyta.";
      repoStatus.dataset.tone = "warning";
      connect.hidden = false;
      connect.href = "./connections.html?projectId=" + encodeURIComponent(context().projectId || "");
    }
  }
  async loadRepositories() {
    const { account, repo, repoStatus } = this.fields;
    const connection = this.connections.find(item => item.accountId === account.value) || this.connections[0];
    const requestId = ++this.repositoryRequest;
    if (!connection) return;
    repo.disabled = true;
    repoStatus.textContent = "Hämtar tillgängliga repositories…";
    repoStatus.dataset.tone = "working";
    try {
      const result = await api("/connections/github/repositories?accountId=" + encodeURIComponent(connection.accountId));
      if (requestId !== this.repositoryRequest || !this.dialog.open) return;
      this.repositories = result.repositories || [];
      repo.replaceChildren(new Option("NyaNinja-projektets arbetsyta", ""));
      for (const item of this.repositories) {
        repo.append(new Option(item.fullName + (item.private ? " · privat" : ""), item.fullName));
      }
      repoStatus.textContent = this.repositories.length
        ? this.repositories.length + " repo(s) tillgängliga. Välj ett för att låsa en exakt källversion."
        : "GitHub-kontot har inga repos som NyaNinja har fått åtkomst till.";
      repoStatus.dataset.tone = "neutral";
    } catch (error) {
      if (requestId !== this.repositoryRequest) return;
      repoStatus.textContent = explain(error.message);
      repoStatus.dataset.tone = "warning";
    } finally {
      if (requestId === this.repositoryRequest) repo.disabled = false;
    }
  }
  setBusy(value, label) {
    this.busy = value;
    this.fields.start.disabled = value;
    this.fields.cancel.disabled = value;
    this.fields.start.textContent = label || (value ? "Förbereder…" : "Skapa konversation");
  }
  async submit() {
    const { goal, bot, repo, mode, account, ref, repoStatus } = this.fields;
    const task = safe(goal.value);
    if (!task || this.busy) return;
    this.setBusy(true, repo.value ? "Låser källversion…" : "Skapar konversation…");
    let repositoryContext = null;
    try {
      const profileOption = bot.selectedOptions[0];
      const selectedProfile = profileOption?.value ? {
        id: profileOption.dataset.id, version: profileOption.dataset.version,
        label: profileOption.textContent
      } : null;
      if (repo.value) {
        const connection = this.connections.find(item => item.accountId === account.value) || this.connections[0];
        if (!connection) throw new Error("GITHUB_CONNECTION_NOT_FOUND");
        const body = { accountId: connection.accountId, repository: repo.value };
        if (safe(ref.value)) body.ref = safe(ref.value);
        const snapshot = await api("/connections/github/snapshot", { method: "POST", body: JSON.stringify(body) });
        const preflight = snapshot.materializationPreflight || { ready: false, blockers: [{ code: "MATERIALIZATION_PREFLIGHT_UNAVAILABLE" }] };
        repositoryContext = {
          repository: snapshot.snapshot.repository,
          resolvedCommitSha: snapshot.snapshot.resolvedCommitSha,
          snapshotId: snapshot.snapshot.snapshotId,
          manifestSha256: snapshot.snapshot.manifestSha256,
          fileCount: snapshot.snapshot.fileCount,
          preflightReady: preflight.ready === true,
          blockers: (preflight.blockers || []).map(item => item.code).slice(0, 12)
        };
        repoStatus.textContent = "Källversion låst · " + repositoryContext.resolvedCommitSha.slice(0, 12) +
          " · " + repositoryContext.fileCount + " filer. Källfilerna är ännu inte materialiserade i agentens arbetsyta.";
        repoStatus.dataset.tone = "warning";
      }
      const lines = [
        "Jag vill starta en ny specialistkonversation med följande uppdrag:",
        task,
        "",
        mode.value === "team"
          ? "ARBETSSÄTT: SPECIALISTTEAM. Börja med att skapa en tydlig plan i befintliga Mission Core: dela upp målet i oberoende, avgränsade uppgifter, använd parallella läs-/research-/review-uppgifter där det är säkert, och serialisera eller isolera alla skrivningar. Tilldela endast exakta aktiva botprofiler och capability-versioner som runtime-self-modellen visar som körklara. Kräv oberoende verifiering för resultat. Hitta inte på specialister eller verktyg; om Mission-dispatch eller lämpliga verifierare saknas ska du visa blocked/unknown och föreslå nästa säkra steg."
          : "ARBETSSÄTT: EN SPECIALIST. Håll uppdraget fokuserat och använd den valda profilen om den är körklar.",
        selectedProfile
          ? "Önskad specialistprofil: " + selectedProfile.id + " version " + selectedProfile.version +
            " (" + selectedProfile.label + "). Använd endast denna exakta profilversion i Mission-taskar om den finns i den färska runtime-self-modellen och serverns policy tillåter det. Om den saknas eller inte är körklar: säg det tydligt, välj inte en annan profil i tysthet."
          : "Specialist: välj själv lämplig tillgänglig profil utifrån uppdraget. En registrerad profil är inte automatiskt körklar.",
        repositoryContext
          ? [
              "Valt GitHub-repository: " + repositoryContext.repository,
              "Låst commit: " + repositoryContext.resolvedCommitSha,
              "Snapshot-ID: " + repositoryContext.snapshotId,
              "Manifest SHA-256: " + repositoryContext.manifestSha256,
              "Filer i manifestet: " + repositoryContext.fileCount,
              "Materialiseringskontroll: " + (repositoryContext.preflightReady ? "förhandskontroll godkänd" : "blockerad") +
                (repositoryContext.blockers.length ? " (" + repositoryContext.blockers.join(", ") + ")" : ""),
              "VIKTIGT: materialization är fortfarande not_run. Snapshoten är endast ett källmanifest; repots filer är inte inlästa i den aktiva projektarbetsytan. Läs inte eller ändra filer i en annan arbetsyta och påstå inte att du arbetar i repot. Börja med att förklara att källmaterialisering krävs innan kodändringar, tester eller verifiering kan utföras."
            ].join("\n")
          : "Arbetsyta: använd endast det aktuella NyaNinja-projektets arbetsyta. Om uppdraget gäller ett externt repo, fråga efter repo och verifierad anslutning innan du antar att källan finns lokalt.",
        "",
        "Börja med att bekräfta uppdragets mål, avgränsning och vilket konkret resultat som ska levereras. Gör inga externa eller produktionspåverkande åtgärder utan separat policykontroll."
      ];
      const firstMessage = lines.join("\n");
      const projectId = context().projectId;
      const boundContext = {
        schema: "nyaninja/bot-conversation-context/v1",
        executionMode: mode.value === "team" ? "team" : "single",
        profile: selectedProfile ? { id: selectedProfile.id, version: selectedProfile.version } : null,
        repository: repositoryContext ? {
          repository: repositoryContext.repository,
          snapshotId: repositoryContext.snapshotId,
          resolvedCommitSha: repositoryContext.resolvedCommitSha,
          manifestSha256: repositoryContext.manifestSha256
        } : null
      };
      if (boundContext.profile || boundContext.repository || boundContext.executionMode === "team") {
        const probeKey = "nyaninja.bot-conversation-context.v1:" + projectId + ":probe";
        localStorage.setItem(probeKey, "ready");
        localStorage.removeItem(probeKey);
      }
      const priorMissionId = localStorage.getItem("nyaninja.mission.v1:" + projectId);
      this.bypass = true;
      $("#newMissionButton")?.click();
      const missionId = localStorage.getItem("nyaninja.mission.v1:" + projectId);
      if (!missionId || missionId === priorMissionId) throw new Error("BOT_CONVERSATION_MISSION_NOT_CREATED");
      if (boundContext.profile || boundContext.repository || boundContext.executionMode === "team") {
        localStorage.setItem("nyaninja.bot-conversation-context.v1:" + projectId + ":" + missionId, JSON.stringify(boundContext));
      }
      this.dialog.close();
      requestAnimationFrame(() => {
        const input = $("#commandInput");
        if (!input) return;
        input.value = firstMessage.slice(0, 3900);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      });
    } catch (error) {
      repoStatus.textContent = explain(error.message);
      repoStatus.dataset.tone = "error";
    } finally {
      this.setBusy(false);
    }
  }
}
new BotConversationIntake();

})();
