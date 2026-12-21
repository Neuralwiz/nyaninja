const authView = document.querySelector('#auth-view');
const appView = document.querySelector('#app-view');
const authError = document.querySelector('#auth-error');
const list = document.querySelector('#task-list');
let tasks = [];
let filter = 'all';

async function api(path, options = {}) {
  const response = await fetch(path, { credentials: 'include', headers: { 'content-type': 'application/json' }, ...options });
  const body = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, body };
}

function showApp(on) {
  authView.hidden = on;
  appView.hidden = !on;
}

function render() {
  const visible = tasks.filter(task => filter === 'all' || (filter === 'done' ? task.done : !task.done));
  list.innerHTML = visible.map(task => `<li data-task-id="${task.id}">
    <button type="button" data-action="open">${task.title}${task.done ? ' · klar' : ''}</button>
    <button type="button" data-action="complete">Markera klar</button>
    <button type="button" data-action="delete">Ta bort</button>
  </li>`).join('');
}

async function refresh() {
  const result = await api('/api/tasks');
  tasks = result.ok ? result.body.tasks || [] : [];
  render();
}

document.querySelector('#register').addEventListener('click', async () => {
  const email = document.querySelector('#email').value;
  const password = document.querySelector('#password').value;
  await api('/api/register', { method: 'POST', body: JSON.stringify({ email, password }) });
});

document.querySelector('#auth-form').addEventListener('submit', async event => {
  event.preventDefault();
  const email = document.querySelector('#email').value;
  const password = document.querySelector('#password').value;
  const result = await api('/api/login', { method: 'POST', body: JSON.stringify({ email, password }) });
  if (!result.ok) { authError.hidden = false; return; }
  authError.hidden = true;
  showApp(true);
  await refresh();
});

document.querySelector('#logout').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST', body: '{}' });
  showApp(false);
});

document.querySelector('#task-form').addEventListener('submit', async event => {
  event.preventDefault();
  const title = document.querySelector('#task-title').value;
  await api('/api/tasks', { method: 'POST', body: JSON.stringify({ title }) });
  document.querySelector('#task-title').value = '';
  await refresh();
});

document.querySelectorAll('[data-filter]').forEach(button => {
  button.addEventListener('click', () => { filter = button.dataset.filter; render(); });
});

list.addEventListener('click', async event => {
  const button = event.target.closest('button');
  const item = event.target.closest('[data-task-id]');
  if (!button || !item) return;
  if (button.dataset.action === 'open') {
    const task = tasks.find(row => row.id === item.dataset.taskId);
    appView.hidden = true;
    document.querySelector('#detail-view').hidden = false;
    document.querySelector('#detail-title').textContent = task ? task.title : '';
  }
  if (button.dataset.action === 'complete') {
    await api('/api/tasks/' + item.dataset.taskId, { method: 'PATCH', body: JSON.stringify({ done: true }) });
    await refresh();
  }
  if (button.dataset.action === 'delete') {
    await api('/api/tasks/' + item.dataset.taskId, { method: 'DELETE' });
    await refresh();
  }
});

document.querySelector('#back').addEventListener('click', () => {
  document.querySelector('#detail-view').hidden = true;
  showApp(true);
});

api('/api/tasks').then(result => { if (result.ok) { showApp(true); tasks = result.body.tasks || []; render(); } });
