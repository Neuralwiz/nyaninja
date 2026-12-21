const STORAGE_READ_KEY = 'atelje-notes';
const STORAGE_WRITE_KEY = 'atelje-notes';
const state = { notes: [], filter: 'all', selectedId: null };

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_READ_KEY);
    state.notes = raw ? JSON.parse(raw) : [];
  } catch {
    state.notes = [];
  }
}

function save() {
  localStorage.setItem(STORAGE_WRITE_KEY, JSON.stringify(state.notes));
}

function createNote(title) {
  const note = { id: 'n' + Date.now(), title: String(title || '').trim(), done: false };
  if (!note.title) return;
  state.notes.unshift(note);
  save();
  render();
}

function toggleComplete(id) {
  const note = state.notes.find(item => item.id === id);
  if (!note) return;
  note.done = !note.done;
  save();
  render();
}

function filterNotes() {
  if (state.filter === 'open') return state.notes.filter(note => !note.done);
  if (state.filter === 'done') return state.notes.filter(note => note.done);
  return state.notes;
}

function deleteNote(id) {
  state.notes = state.notes.filter(note => note.id !== id);
  save();
  if (state.selectedId === id) state.selectedId = null;
  render();
}

function render() {
  const list = document.getElementById('note-list');
  list.innerHTML = '';
  for (const note of filterNotes()) {
    const item = document.createElement('li');
    item.className = 'note' + (note.done ? ' done' : '');
    item.dataset.noteId = note.id;
    item.dataset.done = note.done ? 'true' : 'false';
    item.innerHTML = '<button type="button" data-action="complete" aria-pressed="' + note.done + '">Klar</button>' +
      '<strong></strong>' +
      '<button type="button" data-action="open">Öppna</button>';
    item.querySelector('strong').textContent = note.title;
    item.querySelector('[data-action=complete]').addEventListener('click', () => toggleComplete(note.id));
    item.querySelector('[data-action=open]').addEventListener('click', () => {
      state.selectedId = note.id;
      renderDetail();
    });
    list.appendChild(item);
  }
  document.querySelectorAll('[data-filter]').forEach(button => {
    button.classList.toggle('active', button.dataset.filter === state.filter);
  });
  renderDetail();
}

function renderDetail() {
  const panel = document.getElementById('note-detail');
  const note = state.notes.find(item => item.id === state.selectedId);
  if (!note) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  document.getElementById('detail-title').textContent = note.title;
  document.getElementById('detail-body').textContent = note.done ? 'Markerad som klar.' : 'Fortfarande öppen.';
}

document.getElementById('note-form').addEventListener('submit', event => {
  event.preventDefault();
  createNote(document.getElementById('note-title').value);
  document.getElementById('note-title').value = '';
});

document.querySelectorAll('[data-filter]').forEach(button => {
  button.addEventListener('click', () => {
    state.filter = button.dataset.filter;
    render();
  });
});

document.querySelector('[data-action=delete]').addEventListener('click', () => {
  if (state.selectedId) deleteNote(state.selectedId);
});

load();
render();
