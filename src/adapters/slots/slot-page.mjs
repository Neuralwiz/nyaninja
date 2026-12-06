/**
 * Slot Intelligence: code that runs inside the web agent's Browser Run tab.
 *
 * `slotPage` is serialized with toString and executed in the page, so it is
 * self-contained; `parseMoney` and the wallet factory are injected next to it.
 * It finds a slot's spin control, balance, bet and win readouts, installs a
 * play-money test lobby on the game's own origin, and measures the UI. It
 * never reads cookies/storage and never types into fields.
 */
export function slotPage(op, input, parseMoney) {
  const vis = el => {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) return false;
    return r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  };
  const S = window.__slotFloor || null;
  const frame = document.getElementById('nyaninja-slot-game');
  const gdoc = (() => { try { return frame && frame.contentDocument ? frame.contentDocument : document; } catch { return document; } })();
  const gwin = gdoc.defaultView || window;
  const off = () => { if (!frame || gdoc === document) return { x: 0, y: 0 }; const r = frame.getBoundingClientRect(); return { x: r.left, y: r.top }; };
  const clean = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
  const label = el => clean(el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('title')) || '', 60);
  const box = el => { const r = el.getBoundingClientRect(); const o = off(); return { x: Math.round(o.x + r.left + r.width / 2), y: Math.round(o.y + r.top + r.height / 2), width: Math.round(r.width), height: Math.round(r.height) }; };
  const SKIP = /auto|lock|free ?spins?|turbo|bonus|buy|menu|info|sound|settings|rules|paytable|history/i;

  function findSpin() {
    let best = null;
    for (const el of gdoc.querySelectorAll('button,[role=button],[aria-label],[id*=spin i],[class*=spin i]')) {
      if (!vis(el)) continue;
      const aria = label(el); const id = String(el.id || ''); const cls = String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || '');
      const text = clean(el.innerText, 40);
      if (/^spin$/i.test(aria) === false && SKIP.test(aria + ' ' + id)) continue;
      let score = 0;
      if (/^(spin|snurra)$/i.test(aria)) score += 50; else if (/\bspin|snurra/i.test(aria)) score += 30;
      if (/spin/i.test(id)) score += 20;
      if (/(^|[\s_-])spin([\s_-]|$)/i.test(cls)) score += 10;
      if (/^(spin|snurra|play|spela)$/i.test(text)) score += 25;
      if (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button') score += 5;
      const r = el.getBoundingClientRect(); score += Math.min(10, (r.width * r.height) / 1000);
      if (score >= 15 && (!best || score > best.score)) best = { el, score };
    }
    if (!best) return null;
    best.el.setAttribute('data-nyaninja-slot', 'spin');
    return { ...box(best.el), name: label(best.el) || clean(best.el.innerText, 40) || best.el.id || best.el.tagName, score: Math.round(best.score) };
  }
  function moneyNear(re) {
    for (const el of gdoc.querySelectorAll('[id],[class],[aria-label]')) {
      const key = String(el.id || '') + ' ' + String(typeof el.className === 'string' ? el.className : '') + ' ' + label(el);
      if (!re.test(key) || !vis(el)) continue;
      const text = clean(el.innerText, 40);
      if (!text || text.length > 30) continue;
      const v = parseMoney(text);
      if (v !== null) return { value: v, text, el };
    }
    for (const el of gdoc.querySelectorAll('div,span,p,b,strong,small,label,dt')) {
      if (el.children.length || !vis(el) || !re.test(clean(el.textContent, 20))) continue;
      const host = el.parentElement; const text = host ? clean(host.innerText, 60).replace(new RegExp(clean(el.textContent, 20), 'i'), '') : '';
      const v = parseMoney(text);
      if (v !== null) return { value: v, text: clean(text, 30), el: host };
    }
    return null;
  }
  const readouts = () => {
    const bal = moneyNear(/credit|balance|saldo|wallet|cash/i);
    const bet = moneyNear(/(^|\W)(bet|stake|insats)(\W|$)|betvalue|bet-value|total-?bet/i);
    const win = moneyNear(/(^|\W)(win|vinst)(\W|$)|win-?value|last-?win/i);
    return { balance: bal ? { value: bal.value, text: bal.text } : null, bet: bet ? { value: bet.value, text: bet.text } : null, win: win ? { value: win.value, text: win.text } : null };
  };
  const visibleButtons = re => [...gdoc.querySelectorAll('button,[role=button]')].filter(el => vis(el) && re.test(clean(el.innerText, 40)));

  if (op === 'install') {
    const html = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>NyaNinja slot floor</title>' +
      '<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}iframe{border:0;width:100vw;height:100vh;display:block}</style></head><body>' +
      '<iframe id="nyaninja-slot-game" allow="autoplay" src="' + String(input.gameUrl).replace(/"/g, '&quot;') + '"></iframe><script>(function(){' +
      'const __name=function(t){return t};const factory=(' + input.walletSource + ');' +
      'const S=window.__slotFloor={wallet:factory({cashSek:' + Number(input.cashSek) + '}),errors:[],viewport:"desktop",installedAt:Date.now()};' +
      'const frame=document.getElementById("nyaninja-slot-game");' +
      'addEventListener("message",function(e){if(e.origin!==location.origin||e.source!==frame.contentWindow)return;let d=null;try{d=JSON.parse(JSON.stringify(e.data))}catch(x){return}' +
      'const reply=S.wallet.receive(d,{viewport:S.viewport,at:Date.now()});if(reply)frame.contentWindow.postMessage(reply,location.origin);});' +
      'frame.addEventListener("load",function(){try{const w=frame.contentWindow;w.addEventListener("error",function(ev){S.errors.push({message:String(ev.message||"error").slice(0,300)})});' +
      'w.addEventListener("unhandledrejection",function(ev){S.errors.push({message:("unhandled rejection: "+String(ev.reason&&ev.reason.message||ev.reason)).slice(0,300)})});' +
      'const ce=w.console.error.bind(w.console);w.console.error=function(){S.errors.push({message:[].map.call(arguments,String).join(" ").slice(0,300)});return ce.apply(null,arguments)};}catch(x){}});' +
      '})()<\/script></body></html>';
    document.open(); document.write(html); document.close();
    return { installed: true };
  }
  if (op === 'state') {
    if (!S) return { lobby: false, errors: [] };
    const snap = S.wallet.snapshot();
    return { lobby: true, ready: S.wallet.ready, gameId: S.wallet.gameId, cash: S.wallet.cash, counts: S.wallet.counts(), errors: S.errors.slice(0, 40), ...(input.full ? { spins: snap.spins, logs: snap.logs, signals: snap.signals } : {}) };
  }
  if (op === 'counts') return S ? { ready: S.wallet.ready, cash: S.wallet.cash, ...S.wallet.counts() } : null;
  if (op === 'setCash') { if (!S || !frame) return null; const msg = S.wallet.setCash(input.value); frame.contentWindow.postMessage(msg, location.origin); return { cash: S.wallet.cash }; }
  if (op === 'setViewport') { if (S) S.viewport = String(input.name); return true; }
  if (op === 'annotate') { if (S) S.wallet.annotateLastSpin(input.fields || {}); return true; }
  if (op === 'detect') {
    const spin = findSpin();
    const boot = visibleButtons(/^(connect|enter|start|play|spela|tap to (start|play)|click to (start|play)|continue)$/i)[0] || null;
    const text = clean(gdoc.body ? gdoc.body.innerText : '', 4000);
    return {
      url: gwin.location.href, title: clean(gdoc.title, 120), inLobby: gdoc !== document,
      spin, boot: boot ? { ...box(boot), text: clean(boot.innerText, 30) } : null,
      readouts: readouts(), canvases: [...gdoc.querySelectorAll('canvas')].filter(vis).length,
      playMoneyMarker: (/\b(demo|play money|fun ?mode|fun play|practice|free play|lekpengar|övningsläge)\b/i.exec(text) || [null])[0]
    };
  }
  if (op === 'readouts') return readouts();
  if (op === 'continue') {
    const b = visibleButtons(/^(continue|let[’']?s go|collect|ok|got it|close|keep\b.*|start\b.*as is|fortsätt|stäng)$/i)[0];
    if (!b) return null; const t = clean(b.innerText, 30); b.click(); return t;
  }
  if (op === 'control') {
    const el = gdoc.querySelector('[data-nyaninja-slot="spin"]'); if (!el) return null;
    const cs = gwin.getComputedStyle(el);
    return { disabled: el.disabled === true, ariaDisabled: el.getAttribute('aria-disabled') === 'true', opacity: Number(cs.opacity), filter: cs.filter, pointerEvents: cs.pointerEvents, cursor: cs.cursor, className: String(typeof el.className === 'string' ? el.className : ''), visible: vis(el) };
  }
  if (op === 'text') {
    const lines = new Set(); const w = gdoc.createTreeWalker(gdoc.body, 4); let n;
    while ((n = w.nextNode())) { const t = clean(n.textContent, 120); if (t.length >= 2 && n.parentElement && vis(n.parentElement)) lines.add(t); }
    return [...lines].slice(0, 200);
  }
  if (op === 'ui') {
    const controls = [];
    for (const el of gdoc.querySelectorAll('button,[role=button],a[href],input:not([type=hidden]),select')) {
      if (!vis(el)) continue; const r = el.getBoundingClientRect();
      controls.push({ name: (label(el) || el.id || clean(el.innerText, 40) || el.tagName).slice(0, 40), width: r.width, height: r.height });
    }
    const texts = new Map(); const w = gdoc.createTreeWalker(gdoc.body, 4); let n;
    while ((n = w.nextNode())) {
      const t = clean(n.textContent, 60); const el = n.parentElement;
      if (t.length < 2 || !/[\p{L}\p{N}]/u.test(t) || !el || el.closest('svg') || !vis(el)) continue;
      const r = el.getBoundingClientRect();
      const scale = el.offsetWidth > 0 ? r.width / el.offsetWidth : 1;
      const px = parseFloat(gwin.getComputedStyle(el).fontSize) * (Number.isFinite(scale) && scale > 0 ? scale : 1);
      if (!texts.has(t) || texts.get(t).px > px) texts.set(t, { text: t, px });
    }
    return { controls, texts: [...texts.values()], canvases: [...gdoc.querySelectorAll('canvas')].filter(vis).length };
  }
  return null;
}
