/**
 * Code that runs inside the persistent Browser Run session.
 *
 * `nyaninjaPage` executes in the page itself (serialized with toString), so it must stay
 * self-contained. The builders below produce the fixed async programs that the existing
 * browserTool sandbox runs; the model never supplies code, only typed action fields.
 *
 * Perception reaches open shadow roots and same-origin frames from inside the page, and
 * cross-origin frames through CDP (an isolated world, or the frame's own target for
 * out-of-process frames). Every element gets a stable ref: `e12` in the top document and
 * `f3a9c1de12` inside a cross-origin frame (`f` + six characters of the frame id).
 */
export async function nyaninjaPage(op, input = {}) {
  const ATTR = 'data-nyaninja-ref';
  const root = document.documentElement;
  const prefix = typeof input.prefix === 'string' ? input.prefix : '';
  const ox = Number(input.offsetX) || 0, oy = Number(input.offsetY) || 0;
  const vw = typeof innerWidth === 'number' ? innerWidth : 0, vh = typeof innerHeight === 'number' ? innerHeight : 0;
  const topHeight = Number(input.topHeight) || vh, topWidth = Number(input.topWidth) || vw;
  const clean = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const styleOf = el => { try { return ((el.ownerDocument && el.ownerDocument.defaultView) || window).getComputedStyle(el); } catch { return {}; } };

  // Every document and open shadow root reachable from this document, with its offset in this viewport.
  let scopeCache = null;
  const scopes = () => {
    if (scopeCache) return scopeCache;
    const out = [];
    const visit = (scope, dx, dy, depth) => {
      if (out.length > 300 || depth > 10) return;
      out.push({ scope, dx, dy });
      let all = [];
      try { all = scope.querySelectorAll('*'); } catch {}
      let seen = 0;
      for (const el of all) {
        if (++seen > 40000) break;
        if (el.shadowRoot) visit(el.shadowRoot, dx, dy, depth + 1);
        if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
          let doc = null;
          try { doc = el.contentDocument; } catch {}
          if (doc && doc.documentElement) {
            const rect = el.getBoundingClientRect();
            visit(doc, dx + rect.left + (el.clientLeft || 0), dy + rect.top + (el.clientTop || 0), depth + 1);
          }
        }
      }
    };
    visit(document, 0, 0, 0);
    scopeCache = out;
    return out;
  };
  const byRef = ref => {
    const safe = String(ref).replace(/[^a-z0-9]/gi, '');
    for (const entry of scopes()) {
      let el = null;
      try { el = entry.scope.querySelector('[' + ATTR + '="' + safe + '"]'); } catch {}
      if (el) return { el, dx: entry.dx, dy: entry.dy };
    }
    return null;
  };
  const implicitRole = el => {
    const tag = el.tagName.toLowerCase();
    const type = String(el.getAttribute('type') || '').toLowerCase();
    if (tag === 'a') return el.hasAttribute('href') ? 'link' : 'generic';
    if (tag === 'button' || tag === 'summary' || (tag === 'input' && ['button', 'submit', 'reset', 'image'].includes(type))) return 'button';
    if (tag === 'input') return ({ checkbox: 'checkbox', radio: 'radio', range: 'slider', search: 'searchbox', number: 'spinbutton' })[type] || 'textbox';
    if (tag === 'textarea' || el.isContentEditable) return 'textbox';
    if (tag === 'select') return el.multiple ? 'listbox' : 'combobox';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'img') return 'img';
    if (tag === 'canvas') return 'canvas';
    if (tag === 'video') return 'video';
    return 'generic';
  };
  const nameOf = el => {
    if (el.getAttribute('aria-label')) return clean(el.getAttribute('aria-label'), 120);
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const owner = el.getRootNode ? el.getRootNode() : document;
      const lookup = id => (owner && owner.getElementById ? owner.getElementById(id) : null) || document.getElementById(id);
      const text = clean(labelledBy.split(/\s+/).map(id => lookup(id)?.innerText || '').join(' '), 120);
      if (text) return text;
    }
    if (el.labels && el.labels.length) {
      // A label that wraps its control would otherwise include the control's own text (all of a select's options).
      const labelText = label => [...label.childNodes].map(child => child === el || (child.contains && child.contains(el)) ? '' : (child.innerText ?? child.textContent ?? '')).join(' ');
      const text = clean([...el.labels].map(labelText).join(' '), 120);
      if (text) return text;
    }
    const tag = el.tagName.toLowerCase();
    if (tag === 'img') return clean(el.getAttribute('alt'), 120);
    if (tag === 'input' && ['button', 'submit', 'reset'].includes(String(el.type).toLowerCase())) return clean(el.value, 120);
    return clean(el.innerText || el.textContent, 120) ||
      clean(el.getAttribute('title') || el.getAttribute('placeholder') || el.getAttribute('name'), 120);
  };
  const isSensitive = el => {
    const hints = [el.type, el.autocomplete, el.name, el.id, el.getAttribute('aria-label'),
      el.getAttribute('placeholder'), nameOf(el),
      ...(el.labels ? Array.from(el.labels, label => label.innerText || label.textContent) : [])]
      .filter(Boolean).join(' ').toLowerCase();
    return String(el.type).toLowerCase() === 'password' ||
      /cc-|one-time-code|current-password|new-password/.test(String(el.autocomplete || '')) ||
      /card|cvc|cvv|iban|bic|swift|routing(?:number)?|account(?:number)?|ssn|social.?security|national.?id|personnummer|samordningsnummer|bankid|tax.?id|passport|passnummer|driver.?s.?license|körkort|födelsedatum|birth.?date|date.?of.?birth|verification.?code|engångskod|säkerhetskod|password|passcode|otp|losenord|lösenord|api.?key|access.?token|secret|recovery.?code/i.test(hints);
  };
  const isVisible = el => {
    const rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    const style = styleOf(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity ?? 1) > 0.02;
  };
  const describe = el => {
    const form = el.form || (el.closest ? el.closest('form') : null);
    const tag = el.tagName.toLowerCase();
    const type = String(el.getAttribute('type') || '').toLowerCase();
    return {
      role: clean(el.getAttribute('role'), 40) || implicitRole(el), name: nameOf(el), tag, type,
      expanded: el.hasAttribute('aria-expanded') ? el.getAttribute('aria-expanded') === 'true' : null,
      hasPopup: clean(el.getAttribute('aria-haspopup'), 24) || null,
      controls: clean(el.getAttribute('aria-controls'), 100) || null,
      selected: el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-checked') === 'true',
      current: clean(el.getAttribute('aria-current'), 24) || null,
      region: (() => {
        const owner = el.closest && el.closest('main,[role="main"],nav,[role="navigation"],header,[role="banner"],footer,[role="contentinfo"],aside,[role="complementary"],[role="dialog"],dialog,[role="menu"],[role="menubar"],form,[role="form"]');
        if (!owner) return null;
        const ownerTag = owner.tagName.toLowerCase();
        const role = clean(owner.getAttribute('role'), 32) || ({ main: 'main', nav: 'navigation', header: 'banner', footer: 'contentinfo', aside: 'complementary', dialog: 'dialog', form: 'form' }[ownerTag] || 'region');
        return { role, label: clean(owner.getAttribute('aria-label') || owner.getAttribute('title') || owner.querySelector?.('legend')?.textContent, 80) || null };
      })(),
      disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
      required: Boolean(el.required || el.getAttribute('aria-required') === 'true'),
      invalid: el.getAttribute('aria-invalid') === 'true' || Boolean(el.validity && el.validity.valid === false),
      minLength: Number.isSafeInteger(el.minLength) && el.minLength >= 0 ? el.minLength : null,
      maxLength: Number.isSafeInteger(el.maxLength) && el.maxLength >= 0 ? el.maxLength : null,
      options: tag === 'select' ? Array.from(el.options || []).slice(0, 20).map(option => clean(option.label || option.textContent, 80)).filter(Boolean) : null,
      sensitive: ['input', 'textarea'].includes(tag) && isSensitive(el),
      href: tag === 'a' ? clean(el.href, 300) : null,
      submitsForm: Boolean(form) && ((tag === 'button' && (!type || type === 'submit')) || (tag === 'input' && ['submit', 'image'].includes(type))),
      form: form ? {
        ref: prefix + 'form' + Math.max(0, Array.from(form.ownerDocument.forms || []).indexOf(form)),
        label: clean(form.getAttribute('aria-label') || form.getAttribute('name') || form.id || form.querySelector('legend')?.textContent, 80) || null,
        method: String(form.getAttribute('method') || 'get').toLowerCase(),
        search: form.getAttribute('role') === 'search' || Boolean(form.querySelector('input[type=search]')),
        password: Boolean(form.querySelector('input[type=password]'))
      } : null
    };
  };
  const fieldState = el => {
    if (!el) return { found: false };
    const out = { found: true };
    if ('value' in el && ['input', 'textarea', 'select'].includes(el.tagName.toLowerCase())) out.value = isSensitive(el) ? '[dold]' : String(el.value).slice(0, 400);
    else if (el.isContentEditable) out.value = clean(el.innerText, 400);
    if (el.type === 'checkbox' || el.type === 'radio') out.checked = el.checked;
    out.expanded = el.getAttribute('aria-expanded');
    return out;
  };
  const digest = text => { let hash = 5381; for (let i = 0; i < text.length; i++) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0; return (hash >>> 0).toString(16); };
  // Rendered text of the document plus every open shadow root and same-origin frame.
  // Keep perception bounded: large pages must not turn every settle poll into a full-page text copy.
  const deepText = (maxChars = 12000) => {
    const limit = Math.max(500, Math.min(20000, Number(maxChars) || 12000));
    const parts = [];
    let remaining = limit;
    for (const entry of scopes()) {
      if (remaining <= 0) break;
      const scope = entry.scope;
      try {
        if ('body' in scope) {
          const value = scope.body ? scope.body.innerText : '';
          if (value) { const chunk = value.slice(0, remaining); parts.push(chunk); remaining -= chunk.length; }
        } else {
          for (const child of scope.children || []) {
            if (remaining <= 0) break;
            if (!child.innerText) continue;
            const chunk = child.innerText.slice(0, remaining);
            parts.push(chunk); remaining -= chunk.length;
          }
        }
      } catch {}
    }
    return clean(parts.join('\n'), limit);
  };
  // Explicit expectations search the complete rendered page; the digest and model context stay bounded.
  const deepIncludesText = query => {
    const needle = clean(query, 300).toLowerCase();
    if (!needle) return false;
    for (const entry of scopes()) {
      const scope = entry.scope;
      try {
        if ('body' in scope) {
          if (scope.body && scope.body.innerText.toLowerCase().includes(needle)) return true;
        } else {
          for (const child of scope.children || []) if (child.innerText && child.innerText.toLowerCase().includes(needle)) return true;
        }
      } catch {}
    }
    return false;
  };
  const deepActive = () => {
    let active = document.activeElement;
    for (let depth = 0; active && depth < 12; depth++) {
      if (active.shadowRoot && active.shadowRoot.activeElement) { active = active.shadowRoot.activeElement; continue; }
      if (active.tagName === 'IFRAME' || active.tagName === 'FRAME') {
        let inner = null;
        try { inner = active.contentDocument && active.contentDocument.activeElement; } catch {}
        if (inner && inner !== active.contentDocument.body) { active = inner; continue; }
      }
      break;
    }
    return active;
  };
  // The page's own game contract (NyaNinja games): real state the agent can read and verify against.
  const gameState = () => {
    if (prefix) return null;
    try {
      const harness = (window.NyaKit && window.NyaKit.harness ? window.NyaKit.harness() : null) || window.__NYANINJA_GAMEPLAY__;
      if (!harness) return null;
      const state = typeof harness.snapshot === 'function' ? harness.snapshot() : typeof harness.getState === 'function' ? harness.getState() : harness.state;
      return state == null ? null : JSON.stringify(state).slice(0, 4000);
    } catch { return null; }
  };
  const boxOf = (el, entry) => {
    const rect = el.getBoundingClientRect();
    return { x: rect.left + entry.dx + ox, y: rect.top + entry.dy + oy, w: rect.width, h: rect.height, local: rect };
  };
  const hitTest = (el, entry) => {
    // Is the element's centre really the element (not a banner or dialog lying over it)?
    try {
      const rect = el.getBoundingClientRect();
      const scope = el.getRootNode && el.getRootNode().elementFromPoint ? el.getRootNode() : el.ownerDocument;
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      if (x < 0 || y < 0 || x > (el.ownerDocument.defaultView?.innerWidth ?? vw) || y > (el.ownerDocument.defaultView?.innerHeight ?? vh)) return null;
      let hit = scope.elementFromPoint(x, y);
      while (hit && hit.shadowRoot && hit !== el) { const inner = hit.shadowRoot.elementFromPoint(x, y); if (!inner || inner === hit) break; hit = inner; }
      if (!hit || hit === el || el.contains(hit) || (hit.contains && hit.contains(el))) return null;
      if (el.labels && [...el.labels].some(label => label === hit || label.contains(hit))) return null;
      if (hit.tagName === 'IFRAME') return { role: 'iframe', name: clean(hit.getAttribute('title') || hit.getAttribute('src'), 60) };
      return describe(hit);
    } catch { return null; }
  };

  // Instrumentation of the page's own main world (top document only): requests in flight, console and page errors,
  // failed requests and dialogs. alert/prompt never block the browser; confirm is cancelled unless the owner-approved
  // action armed it, so a page can never get a "yes" the owner did not give.
  const instrument = () => {
    if (prefix || typeof window !== 'object') return null;
    const w = window;
    if (w.__nyaninjaDiag) return w.__nyaninjaDiag;
    const diag = { since: Date.now(), inflight: new Map(), nextId: 0, console: [], errors: [], failed: [], dialogs: [], dialogSeq: 0, dialogSeen: 0, acceptNext: false };
    try { Object.defineProperty(w, '__nyaninjaDiag', { value: diag, enumerable: false, configurable: true }); } catch { w.__nyaninjaDiag = diag; }
    const push = (list, item) => { list.push({ at: Date.now(), ...item }); if (list.length > 50) list.shift(); };
    const show = value => { try { return typeof value === 'string' ? value : value instanceof Error ? value.name + ': ' + value.message : JSON.stringify(value); } catch { return String(value); } };
    try {
      const original = console.error;
      console.error = function (...args) { push(diag.console, { text: args.map(show).join(' ').slice(0, 300) }); return original.apply(this, args); };
    } catch {}
    w.addEventListener('error', event => {
      const target = event.target;
      if (target && target !== w && (target.src || target.href)) push(diag.failed, { kind: 'resource', status: 0, url: String(target.src || target.href).slice(0, 300) });
      else push(diag.errors, { text: String(event.message || 'Error').slice(0, 300), where: String(event.filename || '').slice(0, 200) + ':' + (event.lineno || 0) });
    }, true);
    w.addEventListener('unhandledrejection', event => push(diag.errors, { text: 'Unhandled rejection: ' + show(event.reason).slice(0, 280) }));
    const track = url => { const id = ++diag.nextId; diag.inflight.set(id, { url, started: Date.now() }); return id; };
    const original = w.fetch;
    if (typeof original === 'function') {
      w.fetch = function (...args) {
        const url = String((args[0] && args[0].url) || args[0]).slice(0, 300);
        const id = track(url);
        let promise;
        try { promise = original.apply(this, args); } catch (error) { diag.inflight.delete(id); throw error; }
        Promise.resolve(promise).then(
          response => { diag.inflight.delete(id); if (response && !response.ok) push(diag.failed, { kind: 'fetch', status: response.status, url }); },
          error => { diag.inflight.delete(id); push(diag.failed, { kind: 'fetch', status: 0, url, error: String((error && error.message) || error).slice(0, 120) }); });
        return promise;
      };
    }
    const XHR = w.XMLHttpRequest;
    if (XHR && XHR.prototype) {
      const open = XHR.prototype.open, send = XHR.prototype.send;
      XHR.prototype.open = function (method, url, ...rest) { this.__nyaninjaUrl = String(url).slice(0, 300); return open.call(this, method, url, ...rest); };
      XHR.prototype.send = function (...args) {
        const id = track(this.__nyaninjaUrl || '');
        this.addEventListener('loadend', () => { diag.inflight.delete(id); if (this.status === 0 || this.status >= 400) push(diag.failed, { kind: 'xhr', status: this.status, url: this.__nyaninjaUrl || '' }); }, { once: true });
        try { return send.apply(this, args); } catch (error) { diag.inflight.delete(id); throw error; }
      };
    }
    const dialog = (type, message, result) => { diag.dialogSeq++; diag.dialogs.push({ seq: diag.dialogSeq, type, message: String(message ?? '').slice(0, 300), result }); if (diag.dialogs.length > 30) diag.dialogs.shift(); };
    w.alert = function (message) { dialog('alert', message, 'dismissed'); };
    w.confirm = function (message) { const accept = diag.acceptNext === true; diag.acceptNext = false; dialog('confirm', message, accept ? 'accepted' : 'cancelled'); return accept; };
    w.prompt = function (message) { dialog('prompt', message, 'cancelled'); return null; };
    return diag;
  };
  const freshDialogs = diag => {
    if (!diag) return [];
    const fresh = diag.dialogs.filter(item => item.seq > diag.dialogSeen).map(({ type, message, result }) => ({ type, message, result }));
    diag.dialogSeen = diag.dialogSeq;
    return fresh;
  };

  if (op === 'instrument') { instrument(); return { ok: true }; }
  if (op === 'ready') return document.readyState;
  if (op === 'quiet') {
    // One sample of how busy the page is: ready state, a digest of its text and requests younger than 3 s.
    const diag = instrument();
    let pending = 0;
    if (diag) for (const request of diag.inflight.values()) if (Date.now() - request.started < 3000) pending++;
    let text = '';
    try { text = deepText(6000); } catch {}
    return { ready: document.readyState, digest: digest(text) + ':' + text.length, pending };
  }
  if (op === 'arm') { const diag = instrument(); if (diag) diag.acceptNext = input.accept === true; return { armed: Boolean(diag && diag.acceptNext) }; }
  if (op === 'devtools') {
    const diag = instrument();
    let entries = [];
    try { entries = performance.getEntriesByType('resource'); } catch {}
    const status = entry => typeof entry.responseStatus === 'number' ? entry.responseStatus : null;
    const api = entries.filter(entry => entry.initiatorType === 'fetch' || entry.initiatorType === 'xmlhttprequest').slice(-30)
      .map(entry => ({ url: String(entry.name).slice(0, 300), status: status(entry), ms: Math.round(entry.duration), bytes: entry.transferSize || 0 }));
    const brokenResources = entries.filter(entry => status(entry) >= 400).slice(-30).map(entry => ({ url: String(entry.name).slice(0, 300), status: status(entry), kind: entry.initiatorType }));
    return {
      url: location.href, instrumentedSince: diag ? diag.since : null,
      consoleErrors: diag ? diag.console.slice(-30) : [], pageErrors: diag ? diag.errors.slice(-30) : [],
      failedRequests: [...(diag ? diag.failed.slice(-30) : []), ...brokenResources.filter(item => !(diag && diag.failed.some(failed => failed.url === item.url)))].slice(-40),
      apiCalls: api, dialogs: diag ? diag.dialogs.slice(-15).map(({ type, message, result }) => ({ type, message, result })) : [],
      pending: diag ? [...diag.inflight.values()].map(request => ({ url: request.url, ms: Date.now() - request.started })).slice(0, 10) : []
    };
  }
  if (op === 'find') {
    // Search the whole page (offscreen too, shadow DOM, same-origin frames) by text and/or role; every match gets a ref.
    const query = clean(input.text, 200).toLowerCase();
    const wantedRole = input.role ? String(input.role).toLowerCase() : null;
    const limit = Math.min(50, Math.max(1, Number(input.limit) || 20));
    const interactive = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role],[contenteditable=""],[contenteditable="true"],[onclick],[tabindex]:not([tabindex="-1"]),h1,h2,h3,h4,img[alt],canvas,video';
    const textual = 'p,li,td,th,label,dt,dd,span,div,strong,em,b,figcaption,caption,legend,small,code';
    const ownText = el => clean([...el.childNodes].filter(child => child.nodeType === 3).map(child => child.textContent).join(' '), 200);
    let seq = Number(root.getAttribute('data-nyaninja-ref-seq')) || 0;
    const found = [];
    let total = 0;
    for (const entry of scopes()) {
      for (const [selector, kind] of [[interactive, 'interactive'], [textual, 'text']]) {
        let list = [];
        try { list = entry.scope.querySelectorAll(selector); } catch {}
        for (const el of list) {
          if (kind === 'text' && el.matches && el.matches(interactive)) continue;
          // Cheap text match first; style and accessible name only for candidates.
          const quick = kind === 'text' ? ownText(el) : clean(el.innerText || el.getAttribute('aria-label') || el.value || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || el.getAttribute('name'), 200);
          if (query && !quick.toLowerCase().includes(query) && kind === 'text') continue;
          if (kind === 'text' && wantedRole) continue;
          const style = styleOf(el);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          const info = describe(el);
          const role = (info.role || '').toLowerCase();
          if (wantedRole && role !== wantedRole) continue;
          const label = kind === 'text' ? quick : info.name || quick;
          if (!label && query) continue;
          const haystack = label.toLowerCase();
          if (query && !haystack.includes(query)) continue;
          const rect = el.getBoundingClientRect();
          if (rect.width < 1 && rect.height < 1) continue;
          total++;
          if (found.length >= 400) continue;
          found.push({ el, entry, role: info.role, label, exact: haystack === query, kind });
        }
      }
    }
    found.sort((a, b) => (b.exact - a.exact) || ((a.kind === 'interactive' ? 0 : 1) - (b.kind === 'interactive' ? 0 : 1)));
    const matches = found.slice(0, limit).map(item => {
      let ref = item.el.getAttribute(ATTR);
      if (!ref || (prefix && !ref.startsWith(prefix))) { ref = prefix + 'e' + (++seq); item.el.setAttribute(ATTR, ref); }
      const box = boxOf(item.el, item.entry);
      const offscreen = !(box.y + box.h > 0 && box.y < topHeight);
      return { ref, role: item.role, name: item.label.slice(0, 160), box: [Math.round(box.x), Math.round(box.y), Math.round(box.w), Math.round(box.h)], ...(offscreen ? { offscreen: true } : {}) };
    });
    if (root) root.setAttribute('data-nyaninja-ref-seq', String(seq));
    return { query: input.text ?? null, role: input.role ?? null, total, matches };
  }
  if (op === 'extract') {
    const cellText = cell => clean(cell.innerText ?? cell.textContent, 500);
    const tableOf = el => {
      const html = el.tagName === 'TABLE' ? el : (el.closest && el.closest('table')) || (el.querySelector && el.querySelector('table'));
      if (html) {
        const rows = [...html.rows].slice(0, 2000).map(row => [...row.cells].slice(0, 40).map(cellText));
        const headerFromThead = html.tHead && html.tHead.rows.length ? html.tHead.rows.length : 0;
        const firstIsHeader = !headerFromThead && html.rows[0] && [...html.rows[0].cells].length > 0 && [...html.rows[0].cells].every(cell => cell.tagName === 'TH');
        const headerRows = headerFromThead || (firstIsHeader ? 1 : 0);
        return { kind: 'table', caption: html.caption ? cellText(html.caption) : null, header: headerRows ? rows[headerRows - 1] : null, rows: rows.slice(headerRows), totalRows: html.rows.length - headerRows };
      }
      const grid = (el.matches && el.matches('[role=table],[role=grid],[role=treegrid]')) ? el : (el.closest && el.closest('[role=table],[role=grid],[role=treegrid]')) || (el.querySelector && el.querySelector('[role=table],[role=grid],[role=treegrid]'));
      if (!grid) return null;
      const rowEls = [...grid.querySelectorAll('[role=row]')].slice(0, 2000);
      const rows = rowEls.map(row => [...row.querySelectorAll('[role=cell],[role=gridcell],[role=columnheader],[role=rowheader]')].slice(0, 40));
      const headerRows = rows.length && rows[0].length && rows[0].every(cell => cell.getAttribute('role') === 'columnheader') ? 1 : 0;
      const text = rows.map(row => row.map(cellText));
      return { kind: 'grid', caption: grid.getAttribute('aria-label') || null, header: headerRows ? text[0] : null, rows: text.slice(headerRows), totalRows: text.length - headerRows };
    };
    const base = input.ref ? byRef(input.ref)?.el : document.body;
    if (!base) return { error: 'REF_NOT_ON_PAGE' };
    if (input.kind === 'links') {
      const seen = new Set();
      const links = [...base.querySelectorAll('a[href]')].map(a => ({ text: clean(a.innerText || a.getAttribute('aria-label') || a.title, 160), href: clean(a.href, 500) }))
        .filter(link => /^https?:/i.test(link.href) && !seen.has(link.href) && seen.add(link.href)).slice(0, 500);
      return { kind: 'links', links, total: links.length };
    }
    if (input.kind === 'list') {
      const list = base.tagName === 'UL' || base.tagName === 'OL' ? base : (base.closest && base.closest('ul,ol')) || base.querySelector('ul,ol');
      if (!list) return { error: 'NO_LIST_FOUND' };
      return { kind: 'list', items: [...list.children].filter(item => item.tagName === 'LI').slice(0, 1000).map(cellText) };
    }
    if (input.ref) { const table = tableOf(base); return table || { error: 'NO_TABLE_FOUND' }; }
    // No ref: every table and grid on the page, each with a ref to extract it by.
    let seq = Number(root.getAttribute('data-nyaninja-ref-seq')) || 0;
    const tables = [...document.querySelectorAll('table,[role=table],[role=grid],[role=treegrid]')].filter(el => !(el.parentElement && el.parentElement.closest('table,[role=table],[role=grid]'))).slice(0, 30).map(el => {
      let ref = el.getAttribute(ATTR);
      if (!ref) { ref = 'e' + (++seq); el.setAttribute(ATTR, ref); }
      const table = tableOf(el);
      return { ref, kind: table ? table.kind : 'table', caption: table ? table.caption : null, header: table ? table.header : null, rows: table ? table.totalRows : 0, sample: table ? table.rows.slice(0, 2) : [] };
    });
    root.setAttribute('data-nyaninja-ref-seq', String(seq));
    return { kind: 'tables', tables };
  }
  if (op === 'snapshot') {
    instrument();
    const seqHolder = root;
    let seq = Number(seqHolder.getAttribute('data-nyaninja-ref-seq')) || 0;
    const selector = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role],[contenteditable=""],[contenteditable="true"],[onclick],[tabindex]:not([tabindex="-1"]),h1,h2,h3,img[alt],canvas,video';
    const candidates = [];
    const chosen = new Set();
    let total = 0;
    for (const entry of scopes()) {
      let matches = [];
      try { matches = entry.scope.querySelectorAll(selector); } catch {}
      for (const el of matches) {
        if (candidates.length > 1500) break;
        if (!isVisible(el)) continue;
        total++; chosen.add(el); candidates.push({ el, entry });
      }
      // Clickable elements that frameworks wire up without semantics (a div with a click handler and a pointer cursor).
      let all = [];
      try { all = entry.scope.querySelectorAll('div,span,li,svg,td,label,p'); } catch {}
      let checked = 0;
      for (const el of all) {
        if (candidates.length > 1500 || ++checked > 4000) break;
        if (chosen.has(el)) continue;
        const owner = el.closest ? el.closest('a[href],button,[role]') : null;
        if (owner && owner !== el) continue;
        const style = styleOf(el);
        if (style.cursor !== 'pointer') continue;
        const parent = el.parentElement;
        if (parent && styleOf(parent).cursor === 'pointer') continue;
        if (!isVisible(el) || !clean(el.innerText || el.getAttribute('aria-label') || el.getAttribute('title'), 40)) continue;
        total++; chosen.add(el); candidates.push({ el, entry, clickable: true });
      }
    }
    const scored = candidates.map(item => {
      const box = boxOf(item.el, item.entry);
      const inView = box.y + box.h > 0 && box.y < topHeight && box.x + box.w > 0 && box.x < topWidth &&
        box.local.bottom > 0 && box.local.top < (item.el.ownerDocument.defaultView?.innerHeight ?? vh);
      const distance = inView ? 0 : Math.min(Math.abs(box.y), Math.abs(box.y - topHeight));
      return { ...item, box, inView, distance };
    });
    // What is on screen first, in reading order; then what is nearest the viewport.
    scored.sort((a, b) => (a.inView === b.inView ? 0 : a.inView ? -1 : 1) || (a.inView ? (Math.round(a.box.y / 8) - Math.round(b.box.y / 8)) || (a.box.x - b.box.x) : a.distance - b.distance));
    const limit = Math.max(1, Number(input.maxNodes) || 150);
    const nodes = [];
    for (const item of scored.slice(0, limit)) {
      const el = item.el;
      let ref = el.getAttribute(ATTR);
      if (!ref || (prefix && !ref.startsWith(prefix))) { ref = prefix + 'e' + (++seq); el.setAttribute(ATTR, ref); }
      const info = describe(el);
      const node = { ref, role: item.clickable && info.role === 'generic' ? 'clickable' : info.role, name: info.name };
      const state = fieldState(el);
      if ('value' in state) node.value = state.value.slice(0, 80);
      if ('checked' in state) node.checked = state.checked;
      if (info.expanded !== null) node.expanded = info.expanded;
      if (info.hasPopup) node.hasPopup = info.hasPopup;
      if (info.controls) node.controls = info.controls;
      if (info.selected) node.selected = true;
      if (info.current) node.current = info.current;
      if (info.region) node.region = info.region;
      if (info.disabled) node.disabled = true;
      if (info.required) node.required = true;
      if (info.invalid) node.invalid = true;
      if (info.minLength !== null) node.minLength = info.minLength;
      if (info.maxLength !== null) node.maxLength = info.maxLength;
      if (info.options?.length) node.options = info.options;
      if (info.sensitive) node.sensitive = true;
      if (info.href) node.href = info.href.slice(0, 160);
      // A nested CTA is not a trusted click. Expose only its actual enclosing link destination.
      if ((info.tag === 'button' || info.role === 'button') && !info.form && !info.disabled) {
        const link = el.closest?.('a[href]');
        if (link && link !== el && !link.hasAttribute('download') &&
            (!link.target || link.target === '_self')) {
          try {
            const url = new URL(link.href), current = new URL(el.ownerDocument.location.href);
            if (['http:', 'https:'].includes(url.protocol) && url.origin === current.origin &&
                !url.username && !url.password && !url.search && !url.hash &&
                url.pathname !== current.pathname && url.href.length <= 300) node.navigationHref = url.href;
          } catch {}
        }
      }
      if (info.tag) node.tag = info.tag;
      if (info.type) node.inputType = info.type;
      if (info.form) node.form = { ref: info.form.ref, label: info.form.label, method: info.form.method, search: info.form.search, password: info.form.password };
      if (info.submitsForm) node.submitsForm = true;
      if (!item.inView) node.offscreen = true;
      else {
        // On screen but under something else (a cookie banner, a dialog): the model must not aim at it.
        const cover = hitTest(el, item.entry);
        if (cover) node.covered = clean((cover.role || 'element') + (cover.name ? ' "' + cover.name.slice(0, 40) + '"' : ''), 60);
      }
      node.box = [Math.round(item.box.x), Math.round(item.box.y), Math.round(item.box.w), Math.round(item.box.h)];
      nodes.push(node);
    }
    seqHolder.setAttribute('data-nyaninja-ref-seq', String(seq));
    const game = gameState();
    let dpr = 1;
    try { dpr = Number(window.devicePixelRatio) || 1; } catch {}
    const diag = instrument();
    return {
      url: location.href, title: clean(document.title, 200), readyState: document.readyState, nodes, totalNodes: total,
      text: deepText(input.maxText), scrollY: Math.round(typeof scrollY === 'number' ? scrollY : 0), scrollHeight: root.scrollHeight,
      viewportHeight: vh, viewport: { width: vw, height: vh, dpr }, ...(game ? { game } : {}),
      diagnostics: diag ? {
        consoleErrors: diag.console.slice(-8).map(item => item.text),
        pageErrors: diag.errors.slice(-8).map(item => item.where ? item.text + ' @ ' + item.where : item.text),
        failedRequests: diag.failed.slice(-8).map(item => (item.status ? item.status + ' ' : '') + item.url)
      } : null
    };
  }
  if (op === 'target') {
    const found = byRef(input.ref);
    if (!found) return { found: false };
    const el = found.el;
    if (input.scroll) el.scrollIntoView({ block: 'center', inline: 'center' });
    scopeCache = null;
    const entry = byRef(input.ref) || found;
    const box = boxOf(el, entry);
    const coveredBy = hitTest(el, entry);
    return {
      found: true, x: Math.round(box.x + box.w / 2), y: Math.round(box.y + box.h / 2), visible: isVisible(el),
      ...(coveredBy ? { coveredBy: { role: coveredBy.role, name: coveredBy.name } } : {}), ...describe(el),
      role: describe(el).role === 'generic' && styleOf(el).cursor === 'pointer' ? 'clickable' : describe(el).role
    };
  }
  if (op === 'point') {
    let x = Number(input.x), y = Number(input.y);
    let el = document.elementFromPoint(x, y);
    for (let depth = 0; el && depth < 12; depth++) {
      if (el.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(x, y); if (inner && inner !== el) { el = inner; continue; } }
      if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
        let doc = null;
        try { doc = el.contentDocument; } catch {}
        if (!doc) return { found: true, crossFrame: true, role: 'iframe', name: clean(el.getAttribute('title') || el.src, 120), tag: 'iframe' };
        const rect = el.getBoundingClientRect();
        x -= rect.left + (el.clientLeft || 0); y -= rect.top + (el.clientTop || 0);
        const inner = doc.elementFromPoint(x, y);
        if (!inner) break;
        el = inner; continue;
      }
      break;
    }
    if (!el) return { found: false };
    // Report what the click activates: the nearest interactive ancestor, not an inner span.
    const active = el.closest ? (el.closest('a[href],button,input,select,textarea,summary,label,[role=button],[role=link],[role=menuitem],[role=tab],[role=checkbox],[onclick]') || el) : el;
    return { found: true, ref: active.getAttribute(ATTR), ...describe(active) };
  }
  if (op === 'active') {
    const el = deepActive();
    if (!el || el === document.body || el === root) return { found: false };
    return { found: true, ref: el.getAttribute(ATTR), ...describe(el) };
  }
  if (op === 'state') {
    const diag = instrument();
    const text = deepText(12000);
    const active = deepActive();
    const target = input.ref ? byRef(input.ref) : null;
    const game = gameState();
    return {
      url: location.href, title: clean(document.title, 200), readyState: document.readyState,
      textDigest: digest(text), textLength: text.length, textPreview: clean(text, 400),
      scrollY: Math.round(typeof scrollY === 'number' ? scrollY : 0),
      activeRef: active && active.getAttribute ? active.getAttribute(ATTR) : null,
      active: active && active !== document.body ? fieldState(active) : null,
      target: input.ref ? fieldState(target ? target.el : null) : null,
      containsText: input.expectText ? deepIncludesText(input.expectText) : null,
      gameDigest: game ? digest(game) : null,
      dialogs: freshDialogs(diag),
      diagnostics: diag ? {
        consoleErrors: diag.console.slice(-8).map(item => item.text),
        pageErrors: diag.errors.slice(-8).map(item => item.where ? item.text + ' @ ' + item.where : item.text),
        failedRequests: diag.failed.slice(-8).map(item => (item.status ? item.status + ' ' : '') + item.url)
      } : null
    };
  }
  if (op === 'focus') {
    const found = byRef(input.ref);
    if (!found) return { found: false };
    const el = found.el;
    el.focus();
    if (input.clear && 'value' in el) {
      // Use the native setter so frameworks that track the value (React) see the change.
      const proto = Object.getPrototypeOf(el);
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, ''); else el.value = '';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else if (input.clear && el.isContentEditable) document.execCommand('selectAll');
    return { found: true };
  }
  if (op === 'select') {
    const found = byRef(input.ref);
    const el = found && found.el;
    if (!el || el.tagName.toLowerCase() !== 'select') return { found: Boolean(el), matched: null };
    const wanted = String(input.option).toLowerCase();
    const option = [...el.options].find(item => item.value.toLowerCase() === wanted || clean(item.text, 200).toLowerCase() === wanted);
    if (!option) return { found: true, matched: null };
    el.value = option.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { found: true, matched: option.value };
  }
  if (op === 'marks') {
    const old = document.getElementById('__nyaninja_marks');
    if (old) old.remove();
    const layer = document.createElement('div');
    layer.id = '__nyaninja_marks';
    layer.setAttribute('aria-hidden', 'true');
    layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;contain:strict;';
    const colors = ['#ff2d95', '#00b3ff', '#ffb000', '#00c853', '#b388ff', '#ff6d00'];
    let drawn = 0;
    for (const mark of (input.marks || []).slice(0, 250)) {
      const [x, y, w, h] = mark.box || [];
      if (!(w > 0 && h > 0) || y + h < 0 || y > vh || x + w < 0 || x > vw) continue;
      const color = colors[drawn % colors.length];
      const box = document.createElement('div');
      box.style.cssText = 'position:absolute;box-sizing:border-box;border:2px solid ' + color + ';border-radius:3px;left:' + x + 'px;top:' + y + 'px;width:' + w + 'px;height:' + h + 'px;';
      const tag = document.createElement('span');
      tag.textContent = mark.ref;
      tag.style.cssText = 'position:absolute;left:-2px;top:' + (y > 14 ? -15 : 0) + 'px;background:' + color + ';color:#000;font:700 11px/13px ui-monospace,monospace;padding:0 3px;border-radius:2px;white-space:nowrap;';
      box.appendChild(tag);
      layer.appendChild(box);
      drawn++;
    }
    (document.body || root).appendChild(layer);
    return { drawn };
  }
  if (op === 'unmarks') { const layer = document.getElementById('__nyaninja_marks'); if (layer) layer.remove(); return { ok: true }; }
  if (op === 'scroll') { scrollBy(0, (input.direction === 'up' ? -1 : 1) * Math.round(innerHeight * 0.8)); return { scrollY: Math.round(scrollY) }; }
  if (op === 'back') { history.back(); return { ok: true }; }
  if (op === 'forward') { history.forward(); return { ok: true }; }
  if (op === 'viewport') { return { width: vw, height: vh, dpr: Number(window.devicePixelRatio) || 1 }; }
  if (op === 'analyzeShot') {
    // Local System 1 pixel summary: decode the already captured screenshot in-page and keep only a
    // coarse luminance grid. The full image is not stored in the observation receipt.
    const data = typeof input.data === 'string' ? input.data : '';
    if (!data || data.length > 900000) return { ok: false, reason: 'SHOT_INVALID' };
    const gridSize = 24;
    try {
      const img = new Image();
      await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = () => reject(new Error('decode')); img.src = 'data:image/jpeg;base64,' + data; });
      const width = img.naturalWidth || img.width, height = img.naturalHeight || img.height;
      if (!(width > 0 && height > 0)) return { ok: false, reason: 'SHOT_EMPTY' };
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return { ok: false, reason: 'CANVAS_UNAVAILABLE' };
      ctx.drawImage(img, 0, 0);
      const pixels = ctx.getImageData(0, 0, width, height).data;
      const grid = [];
      let lumSum = 0, lumSq = 0, count = 0;
      for (let gy = 0; gy < gridSize; gy++) {
        for (let gx = 0; gx < gridSize; gx++) {
          const x0 = Math.floor(gx * width / gridSize), x1 = Math.max(x0 + 1, Math.floor((gx + 1) * width / gridSize));
          const y0 = Math.floor(gy * height / gridSize), y1 = Math.max(y0 + 1, Math.floor((gy + 1) * height / gridSize));
          const stepX = Math.max(1, Math.floor((x1 - x0) / 4)), stepY = Math.max(1, Math.floor((y1 - y0) / 4));
          let cell = 0, n = 0;
          for (let y = y0; y < y1; y += stepY) for (let x = x0; x < x1; x += stepX) {
            const i = (y * width + x) * 4;
            const lum = 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
            cell += lum; n++; lumSum += lum; lumSq += lum * lum; count++;
          }
          grid.push(Math.round(cell / Math.max(1, n)));
        }
      }
      const mean = lumSum / Math.max(1, count);
      const std = Math.sqrt(Math.max(0, lumSq / Math.max(1, count) - mean * mean));
      return {
        ok: true, width, height, gridSize, grid,
        meanLuminance: mean / 255, luminanceStdDev: std / 255,
        blackFrame: mean / 255 < 0.06 && std / 255 < 0.04
      };
    } catch { return { ok: false, reason: 'SHOT_DECODE_FAILED' }; }
  }
  throw new Error('NYANINJA_PAGE_OP_UNKNOWN');
}

const NAMED_KEYS = Object.freeze({
  Enter: { code: 'Enter', keyCode: 13, text: '\r' }, Tab: { code: 'Tab', keyCode: 9 }, Escape: { code: 'Escape', keyCode: 27 },
  Backspace: { code: 'Backspace', keyCode: 8 }, Delete: { code: 'Delete', keyCode: 46 }, Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ArrowUp: { code: 'ArrowUp', keyCode: 38 }, ArrowDown: { code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { code: 'ArrowLeft', keyCode: 37 }, ArrowRight: { code: 'ArrowRight', keyCode: 39 },
  PageDown: { code: 'PageDown', keyCode: 34 }, PageUp: { code: 'PageUp', keyCode: 33 }, Home: { code: 'Home', keyCode: 36 }, End: { code: 'End', keyCode: 35 },
  Shift: { code: 'ShiftLeft', keyCode: 16 }, Control: { code: 'ControlLeft', keyCode: 17 }, Alt: { code: 'AltLeft', keyCode: 18 }
});
/** Single letters and digits (game controls, shortcuts) plus the named keys. */
export const BROWSER_KEYS = Object.freeze([...Object.keys(NAMED_KEYS), ...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')]);
export const BROWSER_MODIFIERS = Object.freeze(['Alt', 'Control', 'Meta', 'Shift']);

/** CDP key-event fields for one validated key name. */
export function keyDefinition(name, table = NAMED_KEYS) {
  if (table[name]) return { key: table[name].key ?? name, ...table[name] };
  if (/^[a-z]$/.test(name)) return { key: name, code: 'Key' + name.toUpperCase(), keyCode: name.toUpperCase().charCodeAt(0), text: name };
  if (/^[0-9]$/.test(name)) return { key: name, code: 'Digit' + name, keyCode: name.charCodeAt(0), text: name };
  return null;
}

/**
 * Largest program executeBrowser accepts. Programs are fixed code built here (the model never writes browser
 * code); the bound mainly covers an upload's embedded file (1 MiB, base64) plus the page engine.
 */
export const MAX_BROWSER_PROGRAM_CHARS = 2_000_000;

/** Placeholder image (a PNG signature) for the payload envelope; never a deliverable screenshot. */
export const CARRIER_IMAGE = 'iVBORw0KGgo=';

const PRELUDE = `
  const __name = target => target;
  const PAGE = ${JSON.stringify(nyaninjaPage.toString())};
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const pick = (response, key) => response?.[key] ?? response?.result?.[key];
  const TOP = { sessionId: 'active', contextId: null, prefix: '', ox: 0, oy: 0 };
  let nativeDialogsDismissed = 0, recoveredBlockedPage = null, pageReady = null;
  // Instrument every document this run's actions open, before the page's own scripts run (needs the Page domain).
  const instrumentNewDocuments = async () => {
    try { await browser.cdp({ method: 'Page.addScriptToEvaluateOnNewDocument', sessionId: 'active', timeoutMs: 5000,
      params: { source: '(function(){const __name=function(target){return target};try{(' + PAGE + ')("instrument",{})}catch(e){}})()' } }); } catch {}
  };
  // A native dialog that opened while no client watched the page freezes the tab for good (even Page.enable hangs).
  // Such a tab is replaced by a fresh, instrumented tab at the same address; the model is told.
  const recoverBlockedTab = async () => {
    const info = pick(await browser.cdp({ method: 'Target.getTargetInfo', sessionId: 'active', timeoutMs: 5000 }), 'targetInfo');
    if (!info?.targetId) throw new Error('PAGE_BLOCKED');
    await browser.cdp({ method: 'Target.createTarget', timeoutMs: 10000, params: { url: 'about:blank' } });
    try { await browser.cdp({ method: 'Target.closeTarget', timeoutMs: 5000, params: { targetId: info.targetId } }); } catch {}
    try { await browser.cdp({ method: 'Page.enable', sessionId: 'active', timeoutMs: 5000 }); } catch {}
    await instrumentNewDocuments();
    if (/^https?:/i.test(info.url || '')) await browser.cdp({ method: 'Page.navigate', sessionId: 'active', timeoutMs: 30000, params: { url: info.url } });
    recoveredBlockedPage = String(info.url || '').slice(0, 300);
    await sleep(600);
  };
  const probePage = () => browser.cdp({ method: 'Runtime.evaluate', sessionId: 'active', timeoutMs: 4000, params: { expression: '1', returnByValue: true } });
  const reattachActivePage = async () => {
    try {
      const info = pick(await browser.cdp({ method: 'Target.getTargetInfo', sessionId: 'active', timeoutMs: 3000 }), 'targetInfo');
      if (info?.targetId) await browser.attachToTarget({ targetId: info.targetId });
    } catch {}
  };
  // A native dialog freezes Page.enable as well as Runtime.evaluate. A navigation, timeout or
  // detached session does not: those must reattach and retry, never destroy a live tab.
  const pageLooksDialogFrozen = async () => {
    try { await browser.cdp({ method: 'Page.enable', sessionId: 'active', timeoutMs: 1500 }); return false; }
    catch { return true; }
  };
  const ensurePage = () => pageReady ??= (async () => {
    try { await probePage(); }
    catch (firstError) {
      if (await pageLooksDialogFrozen()) await recoverBlockedTab();
      else {
        let lastError = firstError;
        for (let attempt = 0; attempt < 2; attempt++) {
          await sleep(120 * (attempt + 1));
          await reattachActivePage();
          try { await probePage(); lastError = null; break; }
          catch (error) { lastError = error; }
        }
        if (lastError) {
          if (await pageLooksDialogFrozen()) await recoverBlockedTab();
          else throw lastError;
        }
      }
    }
    try { await browser.cdp({ method: 'Page.enable', sessionId: 'active', timeoutMs: 5000 }); } catch {}
  })();
  // The Worker bundler (esbuild keepNames) wraps nested functions in __name(); the page has no such helper.
  const evaluate = async (ctx, op, arg = {}) => {
    const params = { expression: '(function(){const __name=function(target){return target};return (' + PAGE + ')(' + JSON.stringify(op) + ',' + JSON.stringify(arg) + ')})()', returnByValue: true, awaitPromise: true };
    if (ctx.contextId) params.contextId = ctx.contextId;
    if (ctx === TOP || ctx.safe) await ensurePage();
    let response;
    try { response = await browser.cdp({ method: 'Runtime.evaluate', sessionId: ctx.sessionId, timeoutMs: 15000, params }); }
    catch (error) {
      // A native dialog that opened before the page was instrumented blocks it: dismiss it (never accept) and retry once.
      try { await browser.cdp({ method: 'Page.handleJavaScriptDialog', sessionId: 'active', timeoutMs: 5000, params: { accept: false } }); } catch { throw error; }
      nativeDialogsDismissed++;
      response = await browser.cdp({ method: 'Runtime.evaluate', sessionId: ctx.sessionId, timeoutMs: 15000, params });
    }
    // Browser Run may wrap the CDP result in a { result } envelope; accept both shapes.
    if (response?.exceptionDetails || response?.result?.exceptionDetails) throw new Error('PAGE_SCRIPT_FAILED');
    return response?.result?.result?.value ?? response?.result?.value ?? null;
  };
  const page = (op, arg = {}) => evaluate(TOP, op, arg);
  // What an action would touch is read in an isolated world: the page's own scripts cannot redefine innerText,
  // getAttribute or labels there, so a hostile page cannot make "Köp nu" look like "Läs mer" to the approval gate.
  let safeCtx = null;
  const SAFE = async () => {
    if (safeCtx) return safeCtx;
    await ensurePage();
    try {
      const tree = pick(await browser.cdp({ method: 'Page.getFrameTree', sessionId: 'active', timeoutMs: 5000 }), 'frameTree');
      const contextId = pick(await browser.cdp({ method: 'Page.createIsolatedWorld', sessionId: 'active', timeoutMs: 5000, params: { frameId: tree.frame.id, worldName: 'nyaninja-gate' } }), 'executionContextId');
      if (contextId) safeCtx = { ...TOP, contextId, safe: true };
    } catch {}
    if (!safeCtx) throw new Error('ISOLATED_WORLD_UNAVAILABLE');
    return safeCtx;
  };
  // A navigation ends the isolated world, so a stale one is recreated once.
  const safe = async (op, arg = {}) => {
    try { return await evaluate(await SAFE(), op, arg); }
    catch (error) { if (error?.message === 'ISOLATED_WORLD_UNAVAILABLE') throw error; safeCtx = null; return evaluate(await SAFE(), op, arg); }
  };
  // Settled = document complete, no request younger than 3 s in flight, and the text unchanged for a moment
  // (a page that keeps changing, like a ticker, counts as settled after 2 s). Cap slow SPA waits at 2.5 s.
  const settle = async ({ quietMs = 450, maxMs = 2500 } = {}) => {
    const started = Date.now();
    let last = null, stableSince = Date.now();
    await sleep(80);
    while (Date.now() - started < maxMs) {
      let probe = null;
      try { probe = await page('quiet'); } catch {}
      const key = probe ? probe.ready + '|' + probe.digest : null;
      if (key !== last) { last = key; stableSince = Date.now(); }
      if (probe && probe.ready === 'complete' && probe.pending === 0 && (Date.now() - stableSince >= quietMs || Date.now() - started >= 1600)) return true;
      await sleep(120);
    }
    return false;
  };
  const safeState = async arg => { for (let i = 0; i < 3; i++) { try { return await page('state', arg); } catch { await sleep(400); } } return null; };
  // Cross-origin frames under the top document, reached through CDP. A raw Target.attachToTarget would make the
  // frame the scope's active tab, so the top tab is re-attached right after; nothing else changes the active tab.
  let frameCache = null;
  const frames = async () => {
    if (frameCache) return frameCache;
    frameCache = [];
    // In-process cross-origin frames appear in the page's frame tree; out-of-process ones (site isolation)
    // only as iframe targets. DOM.getFrameOwner on this tab succeeds only for frames inside this tab.
    const candidates = [];
    let topOrigin = null;
    try {
      const tree = pick(await browser.cdp({ method: 'Page.getFrameTree', sessionId: 'active', timeoutMs: 8000 }), 'frameTree');
      topOrigin = tree?.frame?.securityOrigin ?? null;
      for (const child of Array.isArray(tree?.childFrames) ? tree.childFrames : []) {
        const frame = child?.frame;
        if (frame?.id && /^https?:/i.test(frame.url || '') && frame.securityOrigin !== topOrigin) candidates.push({ id: frame.id, url: frame.url, inProcess: true });
      }
    } catch { return frameCache; }
    if (!topOrigin) return frameCache;
    try {
      const infos = pick(await browser.cdp({ method: 'Target.getTargets', timeoutMs: 5000 }), 'targetInfos') ?? [];
      for (const info of infos) if (info?.type === 'iframe' && /^https?:/i.test(info.url || '') && !candidates.some(item => item.id === info.targetId)) candidates.push({ id: info.targetId, url: info.url, inProcess: false });
    } catch {}
    let topTargetId = null;
    for (const frame of candidates.slice(0, 16)) {
      try {
        const backendNodeId = pick(await browser.cdp({ method: 'DOM.getFrameOwner', sessionId: 'active', timeoutMs: 5000, params: { frameId: frame.id } }), 'backendNodeId');
        if (!backendNodeId) continue;
        const model = pick(await browser.cdp({ method: 'DOM.getBoxModel', sessionId: 'active', timeoutMs: 5000, params: { backendNodeId } }), 'model');
        if (!model?.content || !(model.width > 2 && model.height > 2)) continue;
        const ctx = { frameId: frame.id, url: String(frame.url).slice(0, 300), prefix: 'f' + String(frame.id).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6),
          ox: model.content[0], oy: model.content[1], width: model.width, height: model.height, backendNodeId, sessionId: 'active', contextId: null };
        if (frame.inProcess) {
          try { ctx.contextId = pick(await browser.cdp({ method: 'Page.createIsolatedWorld', sessionId: 'active', timeoutMs: 5000, params: { frameId: frame.id, worldName: 'nyaninja' } }), 'executionContextId') ?? null; } catch {}
          if (!ctx.contextId) continue;
        } else {
          if (!topTargetId) topTargetId = pick(pick(await browser.cdp({ method: 'Target.getTargetInfo', sessionId: 'active', timeoutMs: 5000 }), 'targetInfo') ?? {}, 'targetId');
          if (!topTargetId) continue;
          try {
            ctx.sessionId = pick(await browser.cdp({ method: 'Target.attachToTarget', timeoutMs: 5000, params: { targetId: frame.id, flatten: true } }), 'sessionId');
          } finally { await browser.attachToTarget({ targetId: topTargetId }); }
          if (!ctx.sessionId) continue;
          // An isolated world in the frame too, so the frame's own scripts cannot disguise its buttons.
          try { ctx.contextId = pick(await browser.cdp({ method: 'Page.createIsolatedWorld', sessionId: ctx.sessionId, timeoutMs: 5000, params: { frameId: frame.id, worldName: 'nyaninja' } }), 'executionContextId') ?? null; } catch {}
        }
        if (ctx.prefix.length === 7) frameCache.push(ctx);
      } catch {}
    }
    return frameCache;
  };
  const frameFor = async ref => (await frames()).find(ctx => String(ref).startsWith(ctx.prefix + 'e')) ?? null;
  const stripCtx = value => { if (!value || typeof value !== 'object') return value; const { ctx, ...rest } = value; return rest; };
  // Resolve a ref anywhere (top document, shadow roots, same-origin frames, cross-origin frames).
  const locate = async (ref, scroll) => {
    if (!String(ref).startsWith('f')) { const target = await safe('target', { ref, scroll }); return target?.found ? { ...target, ctx: TOP } : { found: false }; }
    let ctx = await frameFor(ref);
    if (!ctx) return { found: false };
    let target = await evaluate(ctx, 'target', { ref, scroll, offsetX: ctx.ox, offsetY: ctx.oy });
    if (target?.found && scroll) {
      const view = await page('viewport');
      if (target.y < 0 || target.y > (view?.height ?? 0)) {
        try { await browser.cdp({ method: 'DOM.scrollIntoViewIfNeeded', sessionId: 'active', params: { backendNodeId: ctx.backendNodeId } }); } catch {}
        frameCache = null;
        ctx = await frameFor(ref);
        if (!ctx) return { found: false };
        target = await evaluate(ctx, 'target', { ref, scroll: false, offsetX: ctx.ox, offsetY: ctx.oy });
      }
    }
    return target?.found ? { ...target, ctx } : { found: false };
  };
  // What a click at a viewport point would activate, through shadow roots and frames.
  const atPoint = async (x, y) => {
    const hit = await safe('point', { x, y });
    if (hit?.crossFrame) {
      const ctx = (await frames()).find(f => x >= f.ox && x <= f.ox + f.width && y >= f.oy && y <= f.oy + f.height);
      if (ctx) { const inner = await evaluate(ctx, 'point', { x: x - ctx.ox, y: y - ctx.oy }); if (inner?.found) return { ...inner, frameUrl: ctx.url, ctx }; }
      return { ...hit, ctx: TOP };
    }
    return hit?.found ? { ...hit, ctx: TOP } : { found: false };
  };
  const stateIn = async (ctx, arg) => {
    const top = await safeState(ctx === TOP ? arg : { expectText: arg.expectText });
    if (!top || ctx === TOP) return top;
    let sub = null;
    try { sub = await evaluate(ctx, 'state', arg); } catch {}
    if (!sub) return top;
    return { ...top, textDigest: top.textDigest + '/' + sub.textDigest, target: sub.target, active: sub.active ?? top.active,
      activeRef: sub.activeRef ?? top.activeRef, containsText: Boolean(top.containsText || sub.containsText) };
  };
  const screenshot = async () => {
    for (const quality of [55, 30]) {
      try {
        const shot = await browser.cdp({ method: 'Page.captureScreenshot', sessionId: 'active', timeoutMs: 15000,
          params: { format: 'jpeg', quality, captureBeyondViewport: false } });
        const data = shot?.data ?? shot?.result?.data;
        if (typeof data === 'string' && data.length <= 900000) return data;
      } catch {}
    }
    return null;
  };
  // A tiny frame of the viewport, compared before/after pointer actions on canvas and other non-DOM content.
  const thumb = async () => {
    try {
      const shot = await browser.cdp({ method: 'Page.captureScreenshot', sessionId: 'active', timeoutMs: 8000,
        params: { format: 'jpeg', quality: 10, captureBeyondViewport: false } });
      const data = shot?.data ?? shot?.result?.data;
      if (typeof data !== 'string') return null;
      let hash = 5381; for (let i = 0; i < data.length; i++) hash = ((hash << 5) + hash + data.charCodeAt(i)) | 0;
      return (hash >>> 0).toString(16) + ':' + data.length;
    } catch { return null; }
  };
  // Browser Run cuts any result that is not a screenshot to about 24,000 characters (and redacts base64), so large
  // payloads ride on a screenshot-shaped envelope with a placeholder image that the tools never show in chat.
  const carry = payload => ({ type: 'browser_screenshot', mediaType: 'image/png', data: ${JSON.stringify(CARRIER_IMAGE)}, nyaninja: { ...payload, ...(recoveredBlockedPage ? { recoveredBlockedPage } : {}), carrier: true } });
  const visualSummary = async data => {
    if (!data) return null;
    try { return await page('analyzeShot', { data }); } catch { return null; }
  };
  const finish = async raw => {
    const payload = recoveredBlockedPage ? { ...raw, recoveredBlockedPage } : raw;
    const data = await screenshot();
    const pixels = await visualSummary(data);
    const withPixels = pixels ? { ...payload, pixels } : payload;
    return data ? { type: 'browser_screenshot', mediaType: 'image/jpeg', data, nyaninja: withPixels } : carry(withPixels);
  };`;

/** Fixed program: observe the active tab, including shadow DOM and frames, with labelled marks on the screenshot. */
export function buildSnapshotProgram({ maxNodes = 150, maxText = 4000, marks = true } = {}) {
  return `async () => {${PRELUDE}
  let snapshot = null;
  try { snapshot = await page('snapshot', ${JSON.stringify({ maxNodes, maxText })}); } catch (error) { return { type: 'nyaninja_browser_result', nyaninja: { kind: 'snapshot', error: 'PAGE_NOT_READABLE' } }; }
  if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.nodes)) return { type: 'nyaninja_browser_result', nyaninja: { kind: 'snapshot', error: 'PAGE_NOT_READABLE' } };
  snapshot.frames = [];
  for (const ctx of await frames()) {
    try {
      const sub = await evaluate(ctx, 'snapshot', { maxNodes: ${Math.max(20, Math.floor(maxNodes / 3))}, maxText: 1500, prefix: ctx.prefix, offsetX: ctx.ox, offsetY: ctx.oy,
        topHeight: snapshot.viewport?.height, topWidth: snapshot.viewport?.width });
      if (sub && Array.isArray(sub.nodes)) snapshot.frames.push({ prefix: ctx.prefix, url: sub.url, title: sub.title, nodes: sub.nodes, totalNodes: sub.totalNodes, text: sub.text,
        box: [Math.round(ctx.ox), Math.round(ctx.oy), Math.round(ctx.width), Math.round(ctx.height)] });
    } catch {}
  }
  let marked = false;
  if (${marks ? 'true' : 'false'}) {
    const all = [...snapshot.nodes, ...snapshot.frames.flatMap(frame => frame.nodes)].filter(node => !node.offscreen && !node.covered && node.box).map(node => ({ ref: node.ref, box: node.box }));
    try { marked = ((await page('marks', { marks: all }))?.drawn ?? 0) > 0; } catch {}
  }
  let result;
  try { result = await finish({ kind: 'snapshot', snapshot, marked }); }
  finally { if (marked) { try { await page('unmarks'); } catch {} } }
  return result;
}`;
}

/** Fixed program: describe what an action would touch without acting (used by the approval gate). */
export function buildTargetProgram(input) {
  const spec = typeof input === 'string' ? { ref: input } : (input ?? {});
  return `async () => {${PRELUDE}
  const spec = ${JSON.stringify({ ref: spec.ref ?? null, x: spec.x ?? null, y: spec.y ?? null, focused: spec.focused === true })};
  let target = null;
  if (spec.ref) target = stripCtx(await locate(spec.ref, false));
  else if (Number.isFinite(spec.x) && Number.isFinite(spec.y)) target = stripCtx(await atPoint(spec.x, spec.y));
  else if (spec.focused) target = await safe('active');
  const state = await safeState({});
  return { type: 'nyaninja_browser_result', nyaninja: { kind: 'target', target, url: state?.url ?? null } };
}`;
}

/**
 * The action engine shared by one-action and sequence programs. `perform(action, gate)` resolves the
 * target, applies the optional in-program policy gate, acts, settles and returns before/after evidence.
 */
const ENGINE = `
  const NAMED_KEYS_TABLE = ${JSON.stringify(NAMED_KEYS)};
  const KEY = name => (${keyDefinition.toString()})(name, NAMED_KEYS_TABLE);
  const MODIFIER_BITS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
  const mouse = (type, x, y, extra = {}) => browser.cdp({ method: 'Input.dispatchMouseEvent', sessionId: 'active', params: { type, x: Math.round(x), y: Math.round(y), ...extra } });
  const clickAt = async (x, y, count = 1) => {
    await mouse('mouseMoved', x, y);
    for (let i = 1; i <= count; i++) {
      await mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: i });
      await mouse('mouseReleased', x, y, { button: 'left', buttons: 0, clickCount: i });
    }
  };
  // Keyboard input always goes to the active tab; Chrome routes it to the focused element, cross-origin frames included.
  const pressKey = async (name, modifiers = [], holdMs = 0) => {
    let bits = 0;
    for (const modifier of modifiers) {
      bits |= MODIFIER_BITS[modifier] ?? 0;
      const def = KEY(modifier === 'Meta' ? 'Alt' : modifier) ?? {};
      await browser.cdp({ method: 'Input.dispatchKeyEvent', sessionId: 'active', params: { type: 'rawKeyDown', key: modifier, code: modifier === 'Meta' ? 'MetaLeft' : def.code, windowsVirtualKeyCode: modifier === 'Meta' ? 91 : def.keyCode, modifiers: bits } });
    }
    const def = KEY(name);
    const typed = def.text && !(bits & (MODIFIER_BITS.Control | MODIFIER_BITS.Alt | MODIFIER_BITS.Meta));
    const base = { key: def.key, code: def.code, windowsVirtualKeyCode: def.keyCode, nativeVirtualKeyCode: def.keyCode, modifiers: bits };
    await browser.cdp({ method: 'Input.dispatchKeyEvent', sessionId: 'active', params: { type: typed ? 'keyDown' : 'rawKeyDown', ...base, ...(typed ? { text: def.text, unmodifiedText: def.text } : {}) } });
    if (holdMs > 0) await sleep(holdMs);
    await browser.cdp({ method: 'Input.dispatchKeyEvent', sessionId: 'active', params: { type: 'keyUp', ...base } });
    for (const modifier of [...modifiers].reverse()) {
      bits &= ~(MODIFIER_BITS[modifier] ?? 0);
      const def2 = KEY(modifier === 'Meta' ? 'Alt' : modifier) ?? {};
      await browser.cdp({ method: 'Input.dispatchKeyEvent', sessionId: 'active', params: { type: 'keyUp', key: modifier, code: modifier === 'Meta' ? 'MetaLeft' : def2.code, windowsVirtualKeyCode: modifier === 'Meta' ? 91 : def2.keyCode, modifiers: bits } });
    }
  };
  const POINTER = new Set(['hover', 'drag']);
  const pointerish = action => POINTER.has(action.type) || (action.type === 'click' && !action.ref) || (action.type === 'scroll' && (Number.isFinite(action.x) || Boolean(action.ref))) || (action.type === 'press' && !action.ref);
  const resolvePoint = async (ref, x, y, scroll) => {
    if (ref) { const target = await locate(ref, scroll); return target?.found ? target : { found: false, ref }; }
    const hit = await atPoint(x, y);
    return { ...(hit?.found ? hit : { found: true, role: 'unknown', name: '' }), x, y, ctx: hit?.ctx ?? TOP };
  };
  const perform = async (action, gate = null) => {
    const stateArg = { ref: action.ref ?? null, expectText: action.expect?.textIncludes ?? action.text ?? null };
    let target = null, navigation = null, matched = null, ctx = TOP, to = null;
    const pageUrl = (await safeState({}))?.url ?? '';
    if (action.ref || Number.isFinite(action.x)) {
      target = await resolvePoint(action.ref, action.x, action.y, true);
      if (!target?.found) return { kind: 'act', target: { found: false }, before: null, after: await safeState({}) };
      ctx = target.ctx ?? TOP;
      if (target.disabled) return { kind: 'act', target: stripCtx(target), blocked: 'TARGET_DISABLED', before: null, after: await stateIn(ctx, stateArg) };
      if (action.type === 'type' && target.sensitive) return { kind: 'act', target: stripCtx(target), blocked: 'SENSITIVE_FIELD_REQUIRES_HANDOFF', before: null, after: null };
      if (['click', 'drag'].includes(action.type) && action.ref && target.coveredBy) return { kind: 'act', target: stripCtx(target), blocked: 'TARGET_COVERED', before: null, after: await stateIn(ctx, stateArg) };
      if (action.ref) {
        await sleep(120);
        const again = await locate(action.ref, false);
        // Never dispatch at stale coordinates when the referenced element disappeared.
        if (!again?.found) return { kind: 'act', target: { found: false }, blocked: 'TARGET_NOT_FOUND', before: null, after: await safeState({}) };
        target = { ...target, ...again }; ctx = again.ctx ?? ctx;
        if (target.disabled) return { kind: 'act', target: stripCtx(target), blocked: 'TARGET_DISABLED', before: null, after: await stateIn(ctx, stateArg) };
        if (action.type === 'type' && target.sensitive) return { kind: 'act', target: stripCtx(target), blocked: 'SENSITIVE_FIELD_REQUIRES_HANDOFF', before: null, after: null };
        if (['click', 'drag'].includes(action.type) && target.coveredBy) return { kind: 'act', target: stripCtx(target), blocked: 'TARGET_COVERED', before: null, after: await stateIn(ctx, stateArg) };
      }
      if (action.ref && target?.found && target.visible === false) return { kind: 'act', target: stripCtx(target), blocked: 'TARGET_NOT_VISIBLE', before: null, after: await stateIn(ctx, stateArg) };
    } else if (action.type === 'type' || (action.type === 'press' && ['Enter', 'Space'].includes(action.key))) {
      const focused = await safe('active');
      if (focused?.found) target = { ...focused, ctx: TOP };
      if (action.type === 'type' && focused?.sensitive) return { kind: 'act', target: focused, blocked: 'SENSITIVE_FIELD_REQUIRES_HANDOFF', before: null, after: null };
      // Keyboard text and activation must never fall through to an uninspected focus target.
      if (action.type === 'type' && !focused?.found) return { kind: 'act', target: { found: false }, blocked: 'FOCUSED_TARGET_UNREADABLE', before: null, after: await safeState({}) };
      if (action.type === 'press' && ['Enter', 'Space'].includes(action.key) && !focused?.found) return { kind: 'act', target: { found: false }, blocked: 'FOCUSED_TARGET_UNREADABLE', before: null, after: await safeState({}) };
    }
    if (action.type === 'drag') {
      to = await resolvePoint(action.toRef, action.toX, action.toY, false);
      if (!to?.found) return { kind: 'act', target: stripCtx(target), blocked: 'DRAG_DESTINATION_NOT_FOUND', before: null, after: await safeState({}) };
    }
    if (gate) {
      const verdict = gate({ action, target: stripCtx(target), pageUrl });
      if (verdict) return { kind: 'act', target: stripCtx(target), gated: verdict, before: null, after: null };
    }
    await instrumentNewDocuments();
    const before = await stateIn(ctx, stateArg);
    if (action.acceptDialog) { try { await page('arm', { accept: true }); } catch {} }
    let visualBefore = null, animated = false;
    if (pointerish(action)) { const first = await thumb(); await sleep(120); visualBefore = await thumb(); animated = Boolean(first && visualBefore && first !== visualBefore); }
    if (action.type === 'navigate') {
      const result = await browser.cdp({ method: 'Page.navigate', sessionId: 'active', timeoutMs: 30000, params: { url: action.url } });
      navigation = { errorText: result?.errorText ?? result?.result?.errorText ?? null };
    } else if (action.type === 'click') {
      await clickAt(target.x, target.y, action.clicks === 2 ? 2 : 1);
    } else if (action.type === 'hover') {
      await mouse('mouseMoved', target.x, target.y);
      await sleep(250);
    } else if (action.type === 'drag') {
      await mouse('mouseMoved', target.x, target.y);
      await mouse('mousePressed', target.x, target.y, { button: 'left', buttons: 1, clickCount: 1 });
      for (let i = 1; i <= 12; i++) { await mouse('mouseMoved', target.x + (to.x - target.x) * i / 12, target.y + (to.y - target.y) * i / 12, { button: 'left', buttons: 1 }); await sleep(16); }
      await mouse('mouseReleased', to.x, to.y, { button: 'left', buttons: 0, clickCount: 1 });
    } else if (action.type === 'type') {
      if (action.ref) await evaluate(ctx, 'focus', { ref: action.ref, clear: action.clear !== false });
      await browser.cdp({ method: 'Input.insertText', sessionId: 'active', params: { text: action.text } });
    } else if (action.type === 'press') {
      if (action.ref) await evaluate(ctx, 'focus', { ref: action.ref, clear: false });
      await pressKey(action.key, action.modifiers ?? [], action.holdMs ?? 0);
    } else if (action.type === 'select') {
      matched = (await evaluate(ctx, 'select', { ref: action.ref, option: action.option }))?.matched ?? null;
    } else if (action.type === 'scroll') {
      if (Number.isFinite(action.x) || target) {
        const view = await page('viewport');
        const x = Number.isFinite(action.x) ? action.x : target.x;
        const y = Number.isFinite(action.y) ? action.y : target.y;
        const amount = Number.isFinite(action.amount) ? action.amount : Math.round((view?.height ?? 600) * 0.8);
        await mouse('mouseMoved', x, y);
        await mouse('mouseWheel', x, y, { deltaX: 0, deltaY: action.direction === 'up' ? -amount : amount });
        await sleep(300);
      } else await page('scroll', { direction: action.direction ?? 'down' });
    } else if (action.type === 'back') {
      await page('back');
    } else if (action.type === 'forward') {
      await page('forward');
    } else if (action.type === 'reload') {
      await browser.cdp({ method: 'Page.reload', sessionId: 'active', timeoutMs: 30000, params: {} });
    } else if (action.type === 'wait') {
      const deadline = Date.now() + action.timeoutMs;
      while (Date.now() < deadline) { const probe = await safeState(stateArg); if (!action.expect?.textIncludes || probe?.containsText) break; await sleep(400); }
    }
    if (action.type !== 'wait') await settle({ quietMs: action.type === 'navigate' ? 350 : 220, maxMs: action.type === 'navigate' ? 3500 : 1800 });
    if (action.acceptDialog) { try { await page('arm', { accept: false }); } catch {} }
    const after = await stateIn(ctx, stateArg);
    let visual = null;
    if (pointerish(action) && !animated) { const now = await thumb(); visual = now && visualBefore ? now !== visualBefore : null; }
    return { kind: 'act', target: stripCtx(target), to: stripCtx(to), before, after, navigation, matched, visual, animated, frame: ctx === TOP ? null : ctx.url,
      ...(nativeDialogsDismissed ? { nativeDialogsDismissed } : {}) };
  };`;

/** Fixed program: perform one validated action and capture before/after evidence. */
export function buildActProgram(action) {
  return `async () => {${PRELUDE}${ENGINE}
  const action = ${JSON.stringify(action)};
  return finish(await perform(action));
}`;
}

/**
 * Fixed program: perform up to eight validated actions in order, stopping at the first that does not
 * demonstrably work. The risk policy and the verifier run inside the program, below the model:
 * an action the policy would pause or block is not performed and ends the sequence.
 */
export function buildSequenceProgram(actions, { classify, verify, consequential, harmless, chrome = null, observedHttpError = null }) {
  const chromeSource = chrome?.source ?? '(?!)';
  const chromeFlags = chrome?.flags ?? 'u';
  return `async () => {${PRELUDE}${ENGINE}
  const RISK_LABELS = { consequential: new RegExp(${JSON.stringify(consequential.source)}, ${JSON.stringify(consequential.flags)}), harmless: new RegExp(${JSON.stringify(harmless.source)}, ${JSON.stringify(harmless.flags)}), chrome: new RegExp(${JSON.stringify(chromeSource)}, ${JSON.stringify(chromeFlags)}) };
  const classify = ${classify.toString()};
  ${observedHttpError ? 'const observedNavigationHttpError = ' + observedHttpError.toString() + ';' : 'const observedNavigationHttpError = () => null;'}
  const verify = ${verify.toString()};
  const actions = ${JSON.stringify(actions)};
  const gate = ({ action, target, pageUrl }) => {
    if (action.type === 'navigate' || !target) return null;
    const risk = classify({ action, target, pageUrl, labels: RISK_LABELS });
    return risk.level === 'routine' ? null : { level: risk.level, reasons: risk.reasons, summary: risk.summary };
  };
  const steps = [];
  for (let index = 0; index < actions.length; index++) {
    const action = actions[index];
    let evidence;
    try { evidence = await perform(action, gate); } catch (error) { steps.push({ index, type: action.type, status: 'failed', reason: 'BROWSER_STEP_FAILED' }); break; }
    if (evidence.gated) { steps.push({ index, type: action.type, status: evidence.gated.level === 'blocked' ? 'blocked' : 'needs_approval', reason: evidence.gated.reasons[0] ?? null, summary: evidence.gated.summary }); break; }
    const verdict = verify({ action, evidence });
    steps.push({ index, type: action.type, status: verdict.status, reason: verdict.reason ?? null, url: evidence.after?.url ?? null, changes: verdict.changes ?? null });
    if (verdict.status !== 'ok') break;
  }
  const after = await safeState({});
  return finish({ kind: 'sequence', steps, total: actions.length, url: after?.url ?? null, title: after?.title ?? null });
}`;
}

/** Fixed program: search the whole page (and cross-origin frames) by text and/or role; matches get refs. */
export function buildFindProgram({ text = null, role = null, limit = 20 } = {}) {
  return `async () => {${PRELUDE}
  const spec = ${JSON.stringify({ text, role, limit })};
  const view = await page('viewport');
  const top = await page('find', { ...spec, topHeight: view?.height });
  const matches = [...(top?.matches ?? [])];
  let total = top?.total ?? 0;
  for (const ctx of await frames()) {
    try {
      const sub = await evaluate(ctx, 'find', { ...spec, prefix: ctx.prefix, offsetX: ctx.ox, offsetY: ctx.oy, topHeight: view?.height });
      if (sub?.matches) { matches.push(...sub.matches.map(match => ({ ...match, frame: ctx.url }))); total += sub.total ?? 0; }
    } catch {}
  }
  const state = await safeState({});
  return carry({ kind: 'find', query: spec.text, role: spec.role, total, matches: matches.slice(0, spec.limit), url: state?.url ?? null });
}`;
}

/** Fixed program: structured data from the page: one table/grid by ref, every table (no ref), links or a list. */
export function buildExtractProgram({ ref = null, kind = 'table' } = {}) {
  return `async () => {${PRELUDE}
  const spec = ${JSON.stringify({ ref, kind })};
  let ctx = TOP;
  if (spec.ref && String(spec.ref).startsWith('f')) ctx = (await frameFor(spec.ref)) ?? null;
  if (!ctx) return carry({ kind: 'extract', error: 'REF_NOT_ON_PAGE' });
  const value = await evaluate(ctx, 'extract', { ref: spec.ref, kind: spec.kind, prefix: ctx.prefix ?? '' });
  const state = await safeState({});
  return carry({ kind: 'extract', url: state?.url ?? null, ...(value || { error: 'EXTRACT_FAILED' }) });
}`;
}

/** Fixed program: what the page's own console, errors, requests and dialogs say (for debugging what the agent builds). */
export function buildDevtoolsProgram() {
  return `async () => {${PRELUDE}
  const value = await page('devtools');
  return carry({ kind: 'devtools', ...(value || { error: 'PAGE_NOT_READABLE' }) });
}`;
}

/** Fixed program: list, switch or open tabs inside this Browser Run's trusted tab tree. */
export function buildTabsProgram({ op, targetId = null, url = null, scope = null, quick = false }) {
  return `async () => {${PRELUDE}
  const op = ${JSON.stringify(op)}, targetId = ${JSON.stringify(targetId)}, url = ${JSON.stringify(url)}, quick = ${quick ? 'true' : 'false'};
  let scope = ${JSON.stringify(scope)};
  const inspect = async () => {
    const infos = pick(await browser.cdp({ method: 'Target.getTargets' }), 'targetInfos') ?? [];
    const pages = infos.filter(info => info.type === 'page');
    let active = null;
    try { active = pick(pick(await browser.cdp({ method: 'Target.getTargetInfo', sessionId: 'active' }), 'targetInfo') ?? {}, 'targetId'); } catch {}
    // Browser Run can expose an active session whose Target.getTargetInfo identity lags a tab recovery.
    // Prefer the unique page target actually attached to this CDP session when the reported ID is absent.
    if (!pages.some(info => info.targetId === active)) {
      const attachedPages = pages.filter(info => info.attached === true);
      if (attachedPages.length === 1) active = attachedPages[0].targetId;
    }
    const rootTargetId = scope?.rootTargetId ?? active;
    if (!rootTargetId) return { error: 'BROWSER_TAB_SCOPE_UNAVAILABLE', tabs: [], scope: null };
    if (!pages.some(info => info.targetId === rootTargetId)) return { error: 'BROWSER_TAB_SCOPE_LOST', tabs: [], scope };
    const allowed = new Set(Array.isArray(scope?.allowedTargetIds) ? scope.allowedTargetIds : []);
    allowed.add(rootTargetId);
    for (let pass = 0; pass < 64; pass += 1) {
      let changed = false;
      for (const info of pages) if (info.openerId && allowed.has(info.openerId) && !allowed.has(info.targetId)) {
        allowed.add(info.targetId); changed = true;
      }
      if (!changed) break;
    }
    const liveAllowed = [...allowed].filter(id => id !== rootTargetId && pages.some(info => info.targetId === id));
    // The run root is the security anchor: never let page ordering or a crowded popup tree evict it.
    const activeAllowed = active && active !== rootTargetId && allowed.has(active) && pages.some(info => info.targetId === active) ? [active] : [];
    const allowedTargetIds = [...new Set([rootTargetId, ...activeAllowed, ...liveAllowed])].slice(0, 64);
    const activeTargetId = active && allowedTargetIds.includes(active) ? active : rootTargetId;
    scope = { rootTargetId, allowedTargetIds, activeTargetId };
    const visiblePages = pages.filter(info => allowed.has(info.targetId));
    const rootPage = visiblePages.find(info => info.targetId === rootTargetId);
    const activePage = visiblePages.find(info => info.targetId === active && info.targetId !== rootTargetId);
    const orderedPages = [...(rootPage ? [rootPage] : []), ...(activePage ? [activePage] : []), ...visiblePages.filter(info => info.targetId !== rootTargetId && info.targetId !== active)];
    const tabs = orderedPages.slice(0, 64).map(info => ({
      targetId: info.targetId, url: String(info.url ?? '').slice(0, 300), title: String(info.title ?? '').slice(0, 160),
      active: info.targetId === active, openedByActive: Boolean(active) && info.openerId === active
    }));
    return { tabs, scope, activeTargetId: active };
  };
  if (op === 'adopt_root') {
    const activeInfo = pick(await browser.cdp({ method: 'Target.getTargetInfo', sessionId: 'active' }), 'targetInfo');
    const activeTargetId = activeInfo?.targetId ?? null;
    if (!activeTargetId) return { type: 'nyaninja_browser_result', nyaninja: { kind: 'tabs', error: 'BROWSER_TAB_ROOT_ADOPT_UNVERIFIED', tabs: [], scope: null } };
    scope = { rootTargetId: activeTargetId, allowedTargetIds: [activeTargetId] };
    const adopted = await inspect();
    if (adopted.error) return { type: 'nyaninja_browser_result', nyaninja: { kind: 'tabs', error: adopted.error, tabs: [], scope: null } };
    if (adopted.activeTargetId !== activeTargetId) return { type: 'nyaninja_browser_result', nyaninja: { kind: 'tabs', error: 'BROWSER_TAB_ROOT_ADOPT_UNVERIFIED', tabs: [], scope: null } };
    const state = await safeState({});
    if (recoveredBlockedPage) {
      scope = null;
      const recovered = await inspect();
      if (!recovered.error) return finish({ kind: 'tabs', tabs: recovered.tabs, scope: recovered.scope, url: state?.url ?? null, title: state?.title ?? null });
    }
    return finish({ kind: 'tabs', tabs: adopted.tabs, scope: adopted.scope, url: state?.url ?? null, title: state?.title ?? null });
  }
  if (op === 'new_root') {
    const created = await browser.cdp({ method: 'Target.createTarget', params: { url: 'about:blank' } });
    const openedTargetId = created?.result?.targetId ?? created?.targetId ?? null;
    if (!openedTargetId) return { type: 'nyaninja_browser_result', nyaninja: { kind: 'tabs', error: 'BROWSER_TAB_ROOT_CREATE_UNVERIFIED', tabs: [], scope: null } };
    scope = { rootTargetId: openedTargetId, allowedTargetIds: [openedTargetId] };
    await browser.attachToTarget({ targetId: openedTargetId });
    if (!quick) await settle();
    const rooted = await inspect();
    if (rooted.error) return { type: 'nyaninja_browser_result', nyaninja: { kind: 'tabs', error: rooted.error, tabs: [], scope: null } };
    if (rooted.activeTargetId !== openedTargetId) return { type: 'nyaninja_browser_result', nyaninja: { kind: 'tabs', error: 'BROWSER_TAB_ROOT_ATTACH_UNVERIFIED', tabs: [], scope: null } };
    const state = await safeState({});
    if (recoveredBlockedPage) {
      scope = null;
      const recovered = await inspect();
      if (!recovered.error) return finish({ kind: 'tabs', tabs: recovered.tabs, scope: recovered.scope, url: state?.url ?? null, title: state?.title ?? null });
    }
    return finish({ kind: 'tabs', tabs: rooted.tabs, scope: rooted.scope, url: state?.url ?? null, title: state?.title ?? null });
  }
  const initial = await inspect();
  if (initial.error) return { type: 'nyaninja_browser_result', nyaninja: { kind: 'tabs', error: initial.error, tabs: [], scope: initial.scope } };
  if (op === 'list') return { type: 'nyaninja_browser_result', nyaninja: { kind: 'tabs', tabs: initial.tabs, scope: initial.scope } };
  let openedTargetId = null, restoreTargetId = targetId;
  if (op === 'switch' || op === 'restore') {
    restoreTargetId = op === 'restore' && !initial.scope.allowedTargetIds.includes(targetId)
      ? initial.scope.rootTargetId : targetId;
    if (!initial.scope.allowedTargetIds.includes(restoreTargetId)) return { type: 'nyaninja_browser_result', nyaninja: { kind: 'tabs', error: 'TAB_OUTSIDE_RUN_SCOPE', tabs: initial.tabs, scope: initial.scope } };
    await browser.attachToTarget({ targetId: restoreTargetId });
  } else if (op === 'open') {
    const created = await browser.cdp({ method: 'Target.createTarget', params: { url } });
    openedTargetId = created?.result?.targetId ?? created?.targetId ?? null;
    if (!openedTargetId) return { type: 'nyaninja_browser_result', nyaninja: { kind: 'tabs', error: 'BROWSER_TAB_OPEN_UNVERIFIED', tabs: initial.tabs, scope: initial.scope } };
    const activeId = initial.tabs.find(tab => tab.active)?.targetId ?? null;
    const retained = initial.scope.allowedTargetIds.filter(id => id !== initial.scope.rootTargetId && id !== activeId && id !== openedTargetId).slice(-61);
    initial.scope.allowedTargetIds = [...new Set([initial.scope.rootTargetId, ...(activeId && activeId !== initial.scope.rootTargetId ? [activeId] : []), ...retained, openedTargetId])].slice(0, 64);
    scope = initial.scope;
    await browser.attachToTarget({ targetId: openedTargetId });
  }
  if (!(quick && (op === 'restore' || op === 'switch'))) await settle();
  const final = await inspect();
  if (final.error) return { type: 'nyaninja_browser_result', nyaninja: { kind: 'tabs', error: final.error, tabs: [], scope: final.scope } };
  if (op === 'switch' && final.activeTargetId !== targetId) return { type: 'nyaninja_browser_result', nyaninja: { kind: 'tabs', error: 'BROWSER_TAB_SWITCH_UNVERIFIED', tabs: final.tabs, scope: final.scope } };
  if (op === 'restore' && final.activeTargetId !== restoreTargetId) return { type: 'nyaninja_browser_result', nyaninja: { kind: 'tabs', error: 'BROWSER_TAB_RESTORE_UNVERIFIED', tabs: final.tabs, scope: final.scope } };
  if (op === 'open' && final.activeTargetId !== openedTargetId) return { type: 'nyaninja_browser_result', nyaninja: { kind: 'tabs', error: 'BROWSER_TAB_OPEN_UNVERIFIED', tabs: final.tabs, scope: final.scope } };
  const state = await safeState({});
  if (recoveredBlockedPage) {
    scope = null;
    const recovered = await inspect();
    if (!recovered.error) return finish({ kind: 'tabs', tabs: recovered.tabs, scope: recovered.scope, url: state?.url ?? null, title: state?.title ?? null });
  }
  return finish({ kind: 'tabs', tabs: final.tabs, scope: final.scope, url: state?.url ?? null, title: state?.title ?? null });
}`;
}

/**
 * Run Mission tab restore/create and the typed tool program in one Browser Run execution.
 * A new browserTool instance starts on about:blank, so attachToTarget must happen in the
 * same program as the snapshot/read/act that follows.
 */
export function buildScopedBrowserProgram({ preflight, tool }) {
  if (typeof preflight !== 'string' || !preflight.trim() || typeof tool !== 'string' || !tool.trim()) {
    throw new Error('BROWSER_SCOPED_PROGRAM_INVALID');
  }
  const adopt = buildTabsProgram({ op: 'adopt_root', quick: true });
  return `async () => {
    const preflightResult = await (${preflight})();
    let preflightPayload = preflightResult?.nyaninja ?? null;
    if (!preflightPayload || preflightPayload.error || !preflightPayload.scope) return preflightResult;
    if (preflightPayload.recoveredBlockedPage) {
      const adopted = await (${adopt})();
      const adoptedPayload = adopted?.nyaninja ?? null;
      if (adoptedPayload?.scope && !adoptedPayload.error) preflightPayload = { ...preflightPayload, scope: adoptedPayload.scope, adoptedRoot: true };
    }
    let toolResult = await (${tool})();
    if (toolResult?.nyaninja?.recoveredBlockedPage || preflightPayload.recoveredBlockedPage) {
      const adopted = await (${adopt})();
      const adoptedPayload = adopted?.nyaninja ?? null;
      if (toolResult && typeof toolResult === 'object') {
        const nyaninja = toolResult.nyaninja && typeof toolResult.nyaninja === 'object' ? { ...toolResult.nyaninja } : {};
        nyaninja.scope = adoptedPayload?.scope && !adoptedPayload.error ? adoptedPayload.scope : preflightPayload.scope;
        nyaninja.scoped = true;
        nyaninja.adoptedRoot = Boolean(adoptedPayload?.scope && !adoptedPayload.error);
        if (preflightPayload.recoveredBlockedPage && !nyaninja.recoveredBlockedPage) nyaninja.recoveredBlockedPage = preflightPayload.recoveredBlockedPage;
        toolResult = { ...toolResult, nyaninja };
      }
      return toolResult;
    }
    if (toolResult && typeof toolResult === 'object') {
      const nyaninja = toolResult.nyaninja && typeof toolResult.nyaninja === 'object' ? { ...toolResult.nyaninja } : {};
      nyaninja.scope = nyaninja.scope ?? preflightPayload.scope;
      nyaninja.scoped = true;
      toolResult = { ...toolResult, nyaninja };
    }
    return toolResult;
  }`;
}
/** Fixed program: capture the rendered HTML of the active tab for server-side reading (no screenshot). */
export function buildReadProgram({ maxHtmlChars = 2_000_000 } = {}) {
  const limit = Math.max(10_000, Math.min(2_000_000, Number.isInteger(maxHtmlChars) ? maxHtmlChars : 2_000_000));
  return `async () => {${PRELUDE}
  await settle();
  const response = await browser.cdp({ method: 'Runtime.evaluate', sessionId: 'active', timeoutMs: 15000,
    params: { expression: '({ url: location.href, title: document.title, html: document.documentElement.outerHTML.slice(0, ${limit}) })', returnByValue: true } });
  const value = response?.result?.result?.value ?? response?.result?.value ?? null;
  if (!value || typeof value.html !== 'string') return { type: 'nyaninja_browser_result', nyaninja: { kind: 'read', error: 'PAGE_NOT_READABLE' } };
  return carry({ kind: 'read', url: String(value.url).slice(0, 2000), title: String(value.title).slice(0, 300), html: value.html });
}`;
}

/**
 * Fixed program: download a URL (or a link ref's href) with the page's own session (cookies, login) and return
 * one chunk of its bytes. The whole response is kept in the tab between chunk calls, keyed by the request.
 */
export function buildDownloadProgram({ url = null, ref = null, offset = 0, chunkBytes = 2 * 1024 * 1024, maxBytes = 8 * 1024 * 1024 }) {
  return `async () => {${PRELUDE}
  const spec = ${JSON.stringify({ url, ref, offset, chunkBytes, maxBytes })};
  let href = spec.url;
  if (spec.ref) {
    const target = stripCtx(await locate(spec.ref, false));
    if (!target?.found) return carry({ kind: 'download', error: 'REF_NOT_ON_PAGE' });
    if (!target.href) return carry({ kind: 'download', error: 'REF_IS_NOT_A_LINK' });
    href = target.href;
  }
  const expression = '(' + (async (href, offset, chunkBytes, maxBytes) => {
    const store = window.__nyaninjaDownloads || (window.__nyaninjaDownloads = new Map());
    const absolute = new URL(href, location.href);
    if (!/^https?:$/.test(absolute.protocol)) return { error: 'DOWNLOAD_URL_INVALID' };
    const key = absolute.href;
    let entry = offset > 0 ? store.get(key) : null;
    if (!entry) {
      let response;
      try { response = await fetch(absolute.href, { credentials: 'include', redirect: 'follow' }); }
      catch (error) { return { error: 'DOWNLOAD_FETCH_FAILED', detail: String(error && error.message || error).slice(0, 160) }; }
      if (!response.ok) return { error: 'DOWNLOAD_HTTP_' + response.status };
      const length = Number(response.headers.get('content-length') || 0);
      if (length > maxBytes) return { error: 'DOWNLOAD_TOO_LARGE', size: length };
      const blob = await response.blob();
      if (blob.size > maxBytes) return { error: 'DOWNLOAD_TOO_LARGE', size: blob.size };
      const disposition = response.headers.get('content-disposition') || '';
      const named = /filename\\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
      entry = { blob, url: response.url, contentType: blob.type || response.headers.get('content-type') || '', filename: named ? decodeURIComponent(named[1]) : decodeURIComponent(new URL(response.url).pathname.split('/').pop() || '') };
      store.set(key, entry);
    }
    const slice = entry.blob.slice(offset, offset + chunkBytes);
    const dataUrl = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(reader.error); reader.readAsDataURL(slice); });
    const next = offset + slice.size < entry.blob.size ? offset + slice.size : null;
    if (next === null) store.delete(key);
    return { url: entry.url, contentType: entry.contentType, filename: entry.filename, size: entry.blob.size, offset, next, chunk: String(dataUrl).split(',')[1] || '' };
  }).toString() + ')(' + JSON.stringify(href) + ',' + spec.offset + ',' + spec.chunkBytes + ',' + spec.maxBytes + ')';
  const response = await browser.cdp({ method: 'Runtime.evaluate', sessionId: 'active', timeoutMs: 90000, params: { expression, returnByValue: true, awaitPromise: true } });
  if (response?.exceptionDetails || response?.result?.exceptionDetails) return carry({ kind: 'download', error: 'DOWNLOAD_SCRIPT_FAILED' });
  const value = response?.result?.result?.value ?? response?.result?.value ?? null;
  return carry({ kind: 'download', ...(value || { error: 'DOWNLOAD_FAILED' }) });
}`;
}

/** Fixed program: put a file (bytes from the Linux computer) into a file input, like a person choosing it. */
export function buildUploadProgram({ ref, filename, mediaType, contentBase64 }) {
  return `async () => {${PRELUDE}
  const spec = ${JSON.stringify({ ref, filename, mediaType })};
  const content = ${JSON.stringify(contentBase64)};
  const target = await locate(spec.ref, true);
  if (!target?.found) return carry({ kind: 'upload', error: 'REF_NOT_ON_PAGE' });
  if (target.tag !== 'input' || target.type !== 'file') return carry({ kind: 'upload', error: 'REF_IS_NOT_A_FILE_INPUT', target: stripCtx(target) });
  const ctx = target.ctx ?? TOP;
  const expression = '(' + ((ref, name, type, base64) => {
    const find = root => { let hit = root.querySelector('[data-nyaninja-ref="' + ref + '"]'); if (hit) return hit; for (const el of root.querySelectorAll('*')) { if (el.shadowRoot) { hit = find(el.shadowRoot); if (hit) return hit; } } return null; };
    const input = find(document);
    if (!input) return { error: 'REF_NOT_ON_PAGE' };
    const raw = atob(base64); const bytes = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], name, { type }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return { files: input.files.length, name: input.files[0] ? input.files[0].name : null, size: input.files[0] ? input.files[0].size : 0 };
  }).toString() + ')(' + JSON.stringify(spec.ref) + ',' + JSON.stringify(spec.filename) + ',' + JSON.stringify(spec.mediaType) + ',' + JSON.stringify(content) + ')';
  const params = { expression, returnByValue: true };
  if (ctx.contextId) params.contextId = ctx.contextId;
  const response = await browser.cdp({ method: 'Runtime.evaluate', sessionId: ctx.sessionId, timeoutMs: 30000, params });
  const value = response?.result?.result?.value ?? response?.result?.value ?? null;
  await settle();
  return finish({ kind: 'upload', ...(value || { error: 'UPLOAD_FAILED' }) });
}`;
}
