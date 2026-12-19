const $ = selector => document.querySelector(selector);
const params = new URLSearchParams(location.search);
function safeStorageGet(key) {
  try { return localStorage.getItem(key) || ''; } catch { return ''; }
}
const projectId = params.get('projectId') || safeStorageGet('nyaninja.project.v1');
const projectKey = projectId ? safeStorageGet('nyaninja.project-key.v1:' + projectId) : '';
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
const overviewStatus = $('#connectionOverviewStatus');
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
    GITHUB_TOKEN_REAUTH_REQUIRED: 'GitHub-sessionen har gått ut. Anslut kontot igen.',
    GITHUB_ACCOUNT_IDENTITY_MISMATCH: 'GitHub-identiteten matchar inte den sparade anslutningen. Anslut kontot igen.',
    GITHUB_CONNECTION_HEALTH_CHECK_FAILED: 'GitHub kunde inte verifiera anslutningen just nu. Försök igen.',
    GITHUB_REPOSITORY_NOT_GRANTED: 'Det här repot ingår inte i GitHub App-installationens åtkomst.',
    GITHUB_PERMISSION_DENIED: 'GitHub App saknar läsbehörighet till repository-innehåll.',
    GITHUB_RATE_LIMITED: 'GitHub API har tillfälligt begränsat anropen. Försök igen senare.',
    GITHUB_REPOSITORY_TREE_TRUNCATED: 'GitHub kunde inte ge ett komplett källträd. Ingen snapshot sparades.',
    GITHUB_SNAPSHOT_WORKSPACE_PREFLIGHT_BLOCKED: 'Repositoryt överskrider arbetsytans gränser eller innehåller filer som inte kan importeras säkert.',
    GITHUB_REPOSITORY_SNAPSHOT_NOT_FOUND: 'Den låsta källversionen finns inte längre i projektet.',
    PROJECT_WORKSPACE_REPOSITORY_IMPORT_CONFLICT: 'Projektets arbetsyta är inte tom. Ingen fil skrevs över.',
    PROJECT_WORKSPACE_REPOSITORY_IMPORT_READBACK_MISMATCH: 'Importen kunde inte verifieras efter skrivning. Behandla inte projektet som klart.'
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
      'x-nyaninja-project-key': projectKey,
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...init.headers
    }
  });
  let payload = {};
  try { payload = await response.json(); } catch {}
  if (!response.ok || payload.ok === false) throw new Error(payload.error || 'GITHUB_REQUEST_FAILED');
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
  setFeedback(repositories.length + ' repos tillgängliga. NyaNinja har ännu inte hämtat projektfilerna.');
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
    importButton.className = 'snapshot-materialize';
    importButton.textContent = 'Importera till arbetsyta';
    importButton.addEventListener('click', () => materializeSnapshot(snapshot, importButton));
    row.append(title, detail, digest, importButton);
    snapshotList.append(row);
  }
}
async function materializeSnapshot(snapshot, button) {
  if (!snapshot?.snapshotId || !/^[a-f0-9-]{36}$/i.test(snapshot.snapshotId)) {
    setFeedback('Källversionens identitet kunde inte verifieras.', 'error');
    return;
  }
  const commit = String(snapshot.resolvedCommitSha || '');
  const repository = String(snapshot.repository || 'repositoryt');
  if (!confirm('Importera ' + repository + ' @ ' + commit.slice(0, 12) +
      ' till projektets arbetsyta? Importen kräver en tom arbetsyta och skriver inte över befintliga projektfiler.')) return;
  button.disabled = true;
  button.textContent = 'Verifierar och importerar…';
  try {
    const body = {};
    if (accountSelect.value) body.accountId = accountSelect.value;
    const result = await api('/snapshots/' + encodeURIComponent(snapshot.snapshotId) + '/materialize', {
      method: 'POST',
      body: JSON.stringify(body)
    });
    if (result.materialization !== 'verified' || !result.receiptSha256 ||
        !Number.isSafeInteger(result.fileCount) || !Number.isSafeInteger(result.workspaceRevision)) {
      throw new Error('GITHUB_SNAPSHOT_MATERIALIZATION_UNVERIFIED');
    }
    setFeedback('Källversionen är importerad och återläst. ' + result.fileCount +
      ' filer · commit ' + String(result.commitSha).slice(0, 12) +
      ' · kvitto ' + String(result.receiptSha256).slice(0, 16) + '.', 'success');
    const prompt = 'Fortsätt arbetet i den importerade GitHub-arbetsytan. Repository: ' +
      repository + '. Exakt källcommit: ' + result.commitSha +
      '. Snapshot: ' + result.snapshotId + '. Importkvittot är verifierat: ' +
      result.receiptSha256 + '. Börja med att inventera projektet och kontrollera dess faktiska bygg- och testflöde. Ändra ingenting innan du har redovisat vad som finns och hur du verifierar det.';
    const link = document.createElement('a');
    const target = new URL('./index.html', location.href);
    target.searchParams.set('draft', prompt);
    link.href = target.href;
    link.className = 'snapshot-continue';
    link.textContent = 'Fortsätt i chatten';
    feedback.append(document.createTextNode(' '), link);
    button.textContent = 'Importerad · verifierad';
    button.disabled = true;
    await loadSnapshots();
  } catch (error) {
    setFeedback(explain(error.message), 'error');
    button.disabled = false;
    button.textContent = 'Försök importera igen';
  }
}
async function loadConnections() {
  if (!/^[a-f0-9]{32}$/.test(projectId) || !/^[a-f0-9]{64}$/.test(projectKey)) {
    connectButton.disabled = true;
    setStatus('Öppna studion för att välja projekt', 'error');
    if (overviewStatus) overviewStatus.textContent = 'Öppna ett projekt i studion för att kontrollera dess anslutningar.';
    setFeedback('Anslutningen måste bindas till ett befintligt NyaNinja-projekt.');
    return;
  }
  try {
    const result = await api();
    const allConnections = result.connections || [];
    connections = allConnections.filter(item => item.status === 'verified');
    if (overviewStatus) overviewStatus.textContent = connections.length
      ? 'GitHub verifierat · Cloudflare är ännu inte anslutet.'
      : 'Ingen integration är verifierad ännu · GitHub kan anslutas här.';
    const needsReconnect = allConnections.length - connections.length;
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
    fillSelect(accountSelect, connections, item => item.accountId,
      item => (item.subject || item.accountId) + ' · GitHub', 'Välj konto');
    await loadRepositories();
    await loadSnapshots();
  } catch (error) {
    connectButton.disabled = false;
    setStatus('Kunde inte verifiera anslutningen', 'error');
    if (overviewStatus) overviewStatus.textContent = 'Anslutningsstatus kunde inte verifieras just nu.';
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
    setFeedback('Källmanifest sparat. Commit ' + commit.slice(0, 12) +
      ' · ' + result.snapshot.fileCount + ' filer. Kodmaterialisering är ännu inte körd.', 'success');
    await loadSnapshots();
  } catch (error) {
    setFeedback(explain(error.message), 'error');
  } finally {
    button.disabled = false;
    button.innerHTML = 'Lås källversion <span aria-hidden="true">↗</span>';
  }
});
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
if (callbackState === 'connected') setFeedback('GitHub är anslutet. Välj ett repository för att låsa dess källversion.', 'success');
else if (callbackState === 'error') setFeedback(explain(params.get('reason')), 'error');
loadConnections();
