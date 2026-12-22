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
  const previous = host.querySelector(':scope > .chat-asset');
  previous?._cancelLoad?.();
  viewers.get(host)?.dispose?.();
  viewers.delete(host);
  previous?.remove();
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
  const controller = new AbortController();
  let observer;
  card._cancelLoad = () => { observer?.disconnect(); controller.abort(); };
  meta.textContent = '3D-modell · väntar på visning';
  if (typeof IntersectionObserver === 'function') await new Promise(resolve => {
    observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { observer.disconnect(); resolve(); }
    }, { rootMargin: '160px' });
    controller.signal.addEventListener('abort', resolve, { once: true });
    observer.observe(card);
  });
  if (controller.signal.aborted || !card.isConnected) return;
  meta.textContent = 'Laddar 3D-modell…';
  card.setAttribute('aria-busy', 'true');
  try {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error('ASSET_READ_FAILED');
    const bytes = await response.arrayBuffer();
    if (controller.signal.aborted || !card.isConnected) return;
    if (typeof asset.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(asset.sha256)) {
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      const actual = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
      if (actual !== asset.sha256.toLowerCase()) throw new Error('ASSET_REVISION_MISMATCH');
    }
    if (controller.signal.aborted || !card.isConnected) return;
    const viewport = createViewport(canvas);
    if (!viewport?.available) throw new Error('WEBGL_UNAVAILABLE');
    const loaded = viewport.load(bytes);
    const names = (loaded.clips || []).map(clip => clip.name);
    viewport.setClip(names.includes('Idle') ? 'Idle' : names[0]);
    viewers.get(host)?.dispose?.();
    viewers.set(host, viewport);
    if (typeof IntersectionObserver === 'function') {
      const visibility = new IntersectionObserver(entries => {
        if (!card.isConnected) { visibility.disconnect(); viewport.dispose(); return; }
        viewport.setVisible(entries.some(entry => entry.isIntersecting));
      });
      visibility.observe(canvas);
      const cancel = card._cancelLoad;
      card._cancelLoad = () => { visibility.disconnect(); cancel?.(); };
      const removal = new MutationObserver(() => {
        if (!card.isConnected) { removal.disconnect(); visibility.disconnect(); viewport.dispose(); }
      });
      removal.observe(document.body, { childList: true, subtree: true });
      const cleanup = card._cancelLoad;
      card._cancelLoad = () => { removal.disconnect(); cleanup?.(); };
    }

    for (const name of [...new Set(names)].slice(0, 64)) {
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
    meta.textContent = '3D-modell · version ' + String(asset.version || 1);
  } catch {
    if (!controller.signal.aborted) meta.textContent = '3D-vyn kunde inte visa den sparade modellen';
  } finally { card.removeAttribute('aria-busy'); }
}
