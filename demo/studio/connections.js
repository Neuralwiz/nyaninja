const $ = selector => document.querySelector(selector);
const params = new URLSearchParams(location.search);
function safeStorageGet(key) {
  try { return localStorage.getItem(key) || ''; } catch { return ''; }
}
const projectId = params.get('projectId') || safeStorageGet('nyaninja.project.v1');
let projectKey = projectId ? safeStorageGet('nyaninja.project-key.v1:' + projectId) : '';
const projectLabel = $('#connectionsProject');
if (projectLabel) {
  projectLabel.textContent = /^[a-f0-9]{32}$/.test(projectId)
    ? 'Projekt ' + projectId.slice(0, 8) + ' · GitHub binds hit, inte till hela kontot.'
    : 'Öppna studion för att binda anslutningen till ett projekt.';
}
const studioReturn = (() => {
  const next = new URL('./index.html', location.href);
  if (/^[a-f0-9]{32}$/.test(projectId)) next.searchParams.set('projectId', projectId);
  const mission = params.get('mission');
  if (mission && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(mission)) next.searchParams.set('mission', mission);
  return next.pathname + next.search;
})();
for (const link of [$('#connectionsHome'), $('#connectionsBack')]) if (link) link.href = studioReturn;
const base = '/v1/projects/' + encodeURIComponent(projectId) + '/connections/github';
const status = $('#githubStatusText');
const statusWrap = $('#githubStatus');
const connectButton = $('#githubConnect');
const workspace = $('#githubWorkspace');
const accountSelect = $('#githubAccount');
const repositorySelect = $('#githubRepository');
const refInput = $('#githubRef');
const feedback = $('#githubFeedback');
const snapshotList = $('#githubSnapshots');
let connections = [];
let repositories = [];

function setStatus(message, tone = 'idle') {
  status.textContent = message;
  statusWrap.dataset.state = tone;
}
function setFeedback(message, tone = 'idle') {
  feedback.textContent = message;
  feedback.dataset.state = tone;
}
function explain(code) {
  const messages = {
    PROJECT_ACCESS_COOKIE_REQUIRED: 'Projektåtkomst saknas. Öppna studion igen.',
    PROJECT_ACCESS_DENIED: 'Projektåtkomsten kunde inte verifieras.',
    PROJECT_CONNECTION_VAULT_KEY_UNAVAILABLE: 'Krypteringsnyckeln för anslutningar är inte konfigurerad.',
    GITHUB_OAUTH_NOT_CONFIGURED: 'GitHub App-klienten är inte konfigurerad på Worker.',
    GITHUB_OAUTH_DENIED: 'GitHub-inloggningen avbröts. Anslut kontot igen när du är redo.',
    GITHUB_OAUTH_STATE_INVALID: 'GitHub-svaret saknade en giltig projektbindning. Starta anslutningen från den här sidan.',
    GITHUB_OAUTH_STATE_EXPIRED_OR_UNKNOWN: 'GitHub-svaret hade gått ut. Starta anslutningen igen från det här projektet.',
    GITHUB_OAUTH_TOKEN_EXCHANGE_FAILED: 'GitHub kunde inte byta inloggningskoden mot en token. Kontrollera App-klienten och callback-adressen.',
    GITHUB_OAUTH_CALLBACK_FAILED: 'GitHub-callbacken kunde inte slutföras. Starta anslutningen igen.',
    GITHUB_TOKEN_REAUTH_REQUIRED: 'GitHub-sessionen har gått ut. Anslut kontot igen.',
    GITHUB_ACCOUNT_IDENTITY_MISMATCH: 'GitHub-identiteten matchar inte den sparade anslutningen. Anslut kontot igen.',
    GITHUB_CONNECTION_HEALTH_CHECK_FAILED: 'GitHub kunde inte verifiera anslutningen just nu. Försök igen.',
    GITHUB_REPOSITORY_NOT_GRANTED: 'Det här repot ingår inte i GitHub App-installationens åtkomst.',
    GITHUB_PERMISSION_DENIED: 'GitHub App saknar läsbehörighet till repository-innehåll.',
    GITHUB_RATE_LIMITED: 'GitHub API har tillfälligt begränsat anropen. Försök igen senare.',
    GITHUB_REPOSITORY_TREE_TRUNCATED: 'GitHub kunde inte ge ett komplett källträd. Ingen snapshot sparades.',
    GITHUB_SNAPSHOT_WORKSPACE_PREFLIGHT_BLOCKED: 'Den låsta källversionen får inte plats i den nuvarande arbetsytepolicyn. Inga filer importerades.',
    GITHUB_WORKSPACE_NOT_EMPTY: 'Projektets arbetsyta är inte tom. Import kräver en tom arbetsyta så att befintliga filer inte skrivs över.',
    GITHUB_ACCOUNT_SELECTION_REQUIRED: 'Välj vilket GitHub-konto som ska användas för importen.',
    GITHUB_REPOSITORY_SNAPSHOT_NOT_FOUND: 'Den låsta källversionen finns inte längre i projektet.'
  };
  return messages[code] || 'Anslutningen kunde inte slutföras (' + String(code || 'UNKNOWN').slice(0, 80) + ').';
}
async function api(path = '', init = {}) {
  const response = await fetch(base + path, {
    ...init,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      accept: 'application/json',
      ...( /^[a-f0-9]{64}$/.test(projectKey) ? { 'x-nyaninja-project-key': projectKey } : {}),
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...init.headers
    }
  });
  let payload = {};
  try { payload = await response.json(); } catch {}
  if (!response.ok || payload.ok === false) {
    const error = new Error(payload.error || 'GITHUB_REQUEST_FAILED');
    error.payload = payload;
    throw error;
  }
  return payload;
}
function fillSelect(select, items, valueOf, labelOf, emptyLabel) {
  select.replaceChildren();
  if (!items.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = emptyLabel;
    select.append(option);
    return;
  }
  for (const item of items) {
    const option = document.createElement('option');
    option.value = valueOf(item);
    option.textContent = labelOf(item);
    select.append(option);
  }
}
function selectedConnection() {
  return connections.find(item => item.accountId === accountSelect.value) || null;
}
async function loadRepositories() {
  const connection = selectedConnection();
  if (!connection) {
    repositories = [];
    fillSelect(repositorySelect, [], item => item.fullName, item => item.fullName, 'Inget konto valt');
    return;
  }
  setFeedback('Hämtar repos som GitHub-kontot har gett appen åtkomst till…');
  const result = await api('/repositories?accountId=' + encodeURIComponent(connection.accountId));
  repositories = result.repositories || [];
  fillSelect(repositorySelect, repositories, item => item.fullName,
    item => item.fullName + (item.private ? ' · privat' : ''), 'Inga repos tillgängliga');
  setFeedback(repositories.length + ' repos tillgängliga. Lås en källversion och importera den till arbetsytan när du vill att NyaNinja ska arbeta i projektet.');
}
async function loadSnapshots() {
  const result = await api('/snapshots');
  snapshotList.replaceChildren();
  const heading = document.createElement('div');
  heading.className = 'snapshot-list-heading';
  heading.textContent = 'Sparade källversioner';
  snapshotList.append(heading);
  if (!result.snapshots?.length) {
    const empty = document.createElement('p');
    empty.className = 'snapshot-empty';
    empty.textContent = 'Inga källversioner låsta ännu.';
    snapshotList.append(empty);
    return;
  }
  for (const snapshot of result.snapshots) {
    const row = document.createElement('article');
    row.className = 'snapshot-row';
    const title = document.createElement('strong');
    title.textContent = snapshot.repository;
    const detail = document.createElement('span');
    detail.textContent = snapshot.resolvedCommitSha.slice(0, 12) + ' · ' +
      snapshot.fileCount + ' filer · ' + snapshot.status;
    const digest = document.createElement('code');
    digest.textContent = snapshot.manifestSha256.slice(0, 16);
    const importButton = document.createElement('button');
    importButton.type = 'button';
    importButton.className = 'snapshot-action snapshot-import';
    const ready = snapshot.materializationPreflight?.ready === true;
    importButton.textContent = ready ? 'Importera till projektet' : 'Kan inte importeras';
    importButton.disabled = !ready;
    if (!ready) {
      const blockers = (snapshot.materializationPreflight?.blockers || []).map(item => item.code).filter(Boolean);
      importButton.title = blockers.length ? blockers.join(', ') : 'Förkontrollen blockerade importen.';
    }
    importButton.addEventListener('click', () => materializeSnapshot(snapshot, importButton));
    row.append(title, detail, digest, importButton);
    snapshotList.append(row);
  }
}
async function restoreProjectKeyFromWorkspace() {
  if (/^[a-f0-9]{64}$/.test(projectKey) || !/^[a-f0-9]{32}$/.test(projectId)) return;
  try {
    const response = await fetch('/v1/workspace', { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
    const payload = await response.json().catch(() => ({}));
    const match = Array.isArray(payload?.projects) ? payload.projects.find(item => item.projectId === projectId) : null;
    if (/^[a-f0-9]{64}$/.test(match?.projectKey || '')) {
      projectKey = match.projectKey;
      try { localStorage.setItem('nyaninja.project-key.v1:' + projectId, projectKey); } catch {}
    }
  } catch {}
}
async function loadConnections() {
  if (!/^[a-f0-9]{32}$/.test(projectId)) {
    connectButton.disabled = true;
    setStatus('Öppna studion för att välja projekt', 'error');
    setFeedback('Anslutningen måste bindas till ett befintligt NyaNinja-projekt.');
    return;
  }
  await restoreProjectKeyFromWorkspace();
  try {
    const result = await api();
    const allConnections = result.connections || [];
    connections = allConnections.filter(item => item.status === 'verified');
    const needsReconnect = allConnections.length - connections.length;
    const missingInstall = connections.filter(item => item.installationCount === 0);
    if (!connections.length) {
      workspace.hidden = true;
      connectButton.disabled = false;
      connectButton.textContent = allConnections.length ? 'Återanslut GitHub' : 'Anslut GitHub';
      setStatus(allConnections.length ? 'Verifiering krävs' : 'Inte ansluten', allConnections.length ? 'error' : 'idle');
      if (allConnections.length) setFeedback(explain(allConnections[0].error), 'error');
      return;
    }
    workspace.hidden = false;
    connectButton.disabled = false;
    connectButton.textContent = 'Lägg till konto';
    setStatus(connections.length + ' konto' + (connections.length === 1 ? '' : 'n') + ' verifierat', 'connected');
    if (needsReconnect) setFeedback(needsReconnect + ' konto behöver återanslutas innan det kan användas.', 'error');
    else if (missingInstall.length) setFeedback('GitHub-kontot är kopplat, men GitHub App är inte installerad på något repository. Installera appen på de repon NyaNinja ska läsa och uppdatera sedan sidan.', 'error');
    fillSelect(accountSelect, connections, item => item.accountId,
      item => (item.subject || item.accountId) + ' · GitHub', 'Välj konto');
    await loadRepositories();
    await loadSnapshots();
  } catch (error) {
    connectButton.disabled = false;
    setStatus('Kunde inte verifiera anslutningen', 'error');
    setFeedback(explain(error.message), 'error');
  }
}
connectButton.addEventListener('click', async () => {
  if (connectButton.disabled) return;
  connectButton.disabled = true;
  connectButton.textContent = 'Ansluter…';
  setStatus('Startar säker OAuth…');
  try {
    const result = await api('/authorize', { method: 'POST' });
    location.assign(result.authorizeUrl);
  } catch (error) {
    connectButton.disabled = false;
    connectButton.textContent = connections.length ? 'Lägg till konto' : 'Anslut GitHub';
    setStatus('Anslutning kunde inte starta', 'error');
    setFeedback(explain(error.message), 'error');
  }
});
accountSelect.addEventListener('change', () => loadRepositories().catch(error => setFeedback(explain(error.message), 'error')));
$('#githubSnapshot').addEventListener('click', async event => {
  const button = event.currentTarget;
  const connection = selectedConnection();
  const repository = repositorySelect.value;
  if (!connection || !repository) {
    setFeedback('Välj först ett GitHub-konto och repository.', 'error');
    return;
  }
  button.disabled = true;
  button.textContent = 'Låser källversion…';
  try {
    const body = { accountId: connection.accountId, repository };
    if (refInput.value.trim()) body.ref = refInput.value.trim();
    const result = await api('/snapshot', { method: 'POST', body: JSON.stringify(body) });
    const commit = result.snapshot.resolvedCommitSha;
    const preflight = result.materializationPreflight;
    setFeedback('Källmanifest sparat. Commit ' + commit.slice(0, 12) +
      ' · ' + (result.manifest?.fileCount ?? result.snapshot.fileCount) + ' filer. ' +
      (preflight?.ready ? 'Källan kan importeras till en tom arbetsyta.' : 'Import är blockerad av arbetsytepolicyn.'),
      preflight?.ready ? 'success' : 'error');
    await loadSnapshots();
  } catch (error) {
    setFeedback(explain(error.message), 'error');
  } finally {
    button.disabled = false;
    button.innerHTML = 'Lås källversion <span aria-hidden="true">↗</span>';
  }
});
async function materializeSnapshot(snapshot, button) {
  const connection = selectedConnection();
  if (!connection) {
    setFeedback('Välj först ett GitHub-konto.', 'error');
    return;
  }
  if (!confirm('Importera ' + snapshot.repository + ' @ ' + snapshot.resolvedCommitSha.slice(0, 12) +
      ' till den tomma projektarbetsytan? GitHub ändras inte.')) return;
  button.disabled = true;
  button.textContent = 'Importerar…';
  try {
    const result = await api('/snapshots/' + encodeURIComponent(snapshot.snapshotId) + '/materialize', {
      method: 'POST',
      body: JSON.stringify({ accountId: connection.accountId })
    });
    setFeedback('Import verifierad. ' + result.fileCount + ' filer ligger nu i projektets arbetsyta vid revision ' +
      result.workspaceRevision + '. Öppna studion för att bygga, reparera eller inspektera.', 'success');
    await loadSnapshots();
  } catch (error) {
    const blockers = (error.payload?.preflight?.blockers || []).map(item => item.path || item.code).filter(Boolean);
    setFeedback(explain(error.message) + (blockers.length ? ' Blockeringar: ' + blockers.slice(0, 6).join(', ') + '.' : ''), 'error');
    button.disabled = snapshot.materializationPreflight?.ready !== true;
    button.textContent = snapshot.materializationPreflight?.ready === true ? 'Importera till projektet' : 'Kan inte importeras';
  }
}
$('#githubDisconnect').addEventListener('click', async () => {
  const connection = selectedConnection();
  if (!connection || !confirm('Koppla från ' + (connection.subject || 'GitHub-kontot') + ' från det här projektet?')) return;
  try {
    await api('/' + encodeURIComponent(connection.accountId), { method: 'DELETE' });
    await loadConnections();
    setFeedback('GitHub-kontot är frånkopplat från det här projektet.', 'success');
  } catch (error) { setFeedback(explain(error.message), 'error'); }
});
const callbackState = params.get('github');
if (callbackState === 'connected') setFeedback('GitHub är anslutet. Välj ett repository, lås källversionen och importera den till projektet.', 'success');
else if (callbackState === 'error') setFeedback(explain(params.get('reason')), 'error');
loadConnections();
