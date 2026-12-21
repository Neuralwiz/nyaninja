import { createViewport } from './asset/asset-viewport.js';

const viewers = new WeakMap();

function assetUrl(path) {
  const ctx = window.nyaNinjaProjectContext;
  if (!ctx?.projectId || typeof path !== 'string') return null;
  const clean = path.replace(/^public\//, '');
  if (!/^assets\/[A-Za-z0-9_./-]+\.glb$/i.test(clean) || clean.includes('..')) return null;
  return '/v1/projects/' + encodeURIComponent(ctx.projectId) + '/asset?path=' + encodeURIComponent(clean);
}

function clipLabel(name) {
  return name === 'Idle' ? 'Idle' : name === 'Attack' ? 'Attack' : name === 'HeavyAttack' ? 'Tung attack' : name === 'Walk' ? 'Gång' : name;
}

export async function renderChatAsset(host, asset) {
  if (!host || !asset || typeof asset.path !== 'string') return;
  host.querySelector(':scope > .chat-asset')?.remove();
  const card = document.createElement('section');
  card.className = 'chat-asset';
  card.setAttribute('aria-label', String(asset.name || '3D-modell'));
  const head = document.createElement('div');
  head.className = 'chat-asset-head';
  const title = document.createElement('strong');
  title.textContent = String(asset.name || '3D-modell');
  const meta = document.createElement('span');
  meta.textContent = '3D-modell · version ' + String(asset.version || 1);
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'chat-asset-open';
  open.textContent = 'Öppna';
  head.append(title, meta, open);
  const canvas = document.createElement('canvas');
  canvas.className = 'chat-asset-canvas';
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', 'Rotera, zooma och inspektera modellen');
  const clips = document.createElement('div');
  clips.className = 'chat-asset-clips';
  card.append(head, canvas, clips);
  host.append(card);

  const setOpen = expanded => {
    card.classList.toggle('is-open', expanded);
    open.textContent = expanded ? 'Stäng' : 'Öppna';
    open.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  };
  open.setAttribute('aria-expanded', 'false');
  open.addEventListener('click', () => setOpen(!card.classList.contains('is-open')));

  const url = assetUrl(asset.path);
  if (!url) { meta.textContent = 'Modellen kunde inte öppnas'; return; }
  try {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) throw new Error('ASSET_READ_FAILED');
    const bytes = await response.arrayBuffer();
    const viewport = createViewport(canvas);
    if (!viewport?.available) throw new Error('WEBGL_UNAVAILABLE');
    const loaded = viewport.load(bytes);
    const names = (loaded.clips || []).map(clip => clip.name);
    viewport.setClip(names.includes('Idle') ? 'Idle' : names[0]);
    viewers.get(host)?.dispose?.();
    viewers.set(host, viewport);
    for (const name of names.filter(item => ['Idle', 'Walk', 'Attack', 'HeavyAttack', 'Hit', 'Death'].includes(item)).slice(0, 6)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chat-asset-clip';
      button.textContent = clipLabel(name);
      button.addEventListener('click', () => {
        viewport.setClip(name);
        for (const other of clips.querySelectorAll('button')) other.setAttribute('aria-pressed', other === button ? 'true' : 'false');
      });
      if (name === 'Idle' || (!names.includes('Idle') && name === names[0])) button.setAttribute('aria-pressed', 'true');
      clips.append(button);
    }
  } catch {
    meta.textContent = '3D-vyn kunde inte visa den sparade modellen';
  }
}
