/**
 * Code that runs inside the persistent Browser Run session.
 *
 * `nyaninjaPage` executes in the page itself (serialized with toString), so it must stay
 * self-contained. The builders below produce the fixed async programs that the existing
 * browserTool sandbox runs; the model never supplies code, only typed action fields.
 */
export function nyaninjaPage(op, input = {}) {
  const ATTR = 'data-nyaninja-ref';
  const root = document.documentElement;
  const clean = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const byRef = ref => document.querySelector('[' + ATTR + '="' + String(ref).replace(/[^a-z0-9]/gi, '') + '"]');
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
    return 'generic';
  };
  const nameOf = el => {
    if (el.getAttribute('aria-label')) return clean(el.getAttribute('aria-label'), 120);
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const text = clean(labelledBy.split(/\s+/).map(id => document.getElementById(id)?.innerText || '').join(' '), 120);
      if (text) return text;
    }
    if (el.labels && el.labels.length) return clean([...el.labels].map(label => label.innerText).join(' '), 120);
    const tag = el.tagName.toLowerCase();
    if (tag === 'img') return clean(el.getAttribute('alt'), 120);
    if (tag === 'input' && ['button', 'submit', 'reset'].includes(String(el.type).toLowerCase())) return clean(el.value, 120);
    return clean(el.innerText || el.textContent, 120) ||
      clean(el.getAttribute('title') || el.getAttribute('placeholder') || el.getAttribute('name'), 120);
  };
  const isSensitive = el => String(el.type).toLowerCase() === 'password' ||
    /cc-|one-time-code|current-password|new-password/.test(String(el.autocomplete || '')) ||
    /card|cvc|cvv|iban|ssn|personnummer|password|losenord|lösenord/i.test(String(el.name || el.id || ''));
  const isVisible = el => {
    const rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.02;
  };
  const describe = el => {
    const form = el.form || el.closest('form');
    const tag = el.tagName.toLowerCase();
    const type = String(el.getAttribute('type') || '').toLowerCase();
    return {
      role: clean(el.getAttribute('role'), 40) || implicitRole(el), name: nameOf(el), tag, type,
      disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
      sensitive: ['input', 'textarea'].includes(tag) && isSensitive(el),
      href: tag === 'a' ? clean(el.href, 300) : null,
      submitsForm: Boolean(form) && ((tag === 'button' && (!type || type === 'submit')) || (tag === 'input' && ['submit', 'image'].includes(type))),
      form: form ? {
        method: String(form.getAttribute('method') || 'get').toLowerCase(), action: clean(form.action, 300),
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

  if (op === 'ready') return document.readyState;
  if (op === 'snapshot') {
    let seq = Number(root.getAttribute('data-nyaninja-ref-seq')) || 0;
    const nodes = [];
    let total = 0;
    const selector = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role],[contenteditable=""],[contenteditable="true"],[onclick],[tabindex]:not([tabindex="-1"]),h1,h2,h3,img[alt]';
    for (const el of document.querySelectorAll(selector)) {
      if (!isVisible(el)) continue;
      total++;
      if (nodes.length >= input.maxNodes) continue;
      let ref = el.getAttribute(ATTR);
      if (!ref) { ref = 'e' + (++seq); el.setAttribute(ATTR, ref); }
      const info = describe(el);
      const rect = el.getBoundingClientRect();
      const node = { ref, role: info.role, name: info.name };
      const state = fieldState(el);
      if ('value' in state) node.value = state.value.slice(0, 80);
      if ('checked' in state) node.checked = state.checked;
      if (info.disabled) node.disabled = true;
      if (info.sensitive) node.sensitive = true;
      if (info.href) node.href = info.href.slice(0, 160);
      if (rect.bottom < 0 || rect.top > innerHeight) node.offscreen = true;
      nodes.push(node);
    }
    root.setAttribute('data-nyaninja-ref-seq', String(seq));
    return {
      url: location.href, title: clean(document.title, 200), readyState: document.readyState, nodes, totalNodes: total,
      text: clean(document.body ? document.body.innerText : '', input.maxText),
      scrollY: Math.round(scrollY), scrollHeight: root.scrollHeight, viewportHeight: innerHeight
    };
  }
  if (op === 'target') {
    const el = byRef(input.ref);
    if (!el) return { found: false };
    if (input.scroll) el.scrollIntoView({ block: 'center', inline: 'center' });
    const rect = el.getBoundingClientRect();
    return { found: true, x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), visible: isVisible(el), ...describe(el) };
  }
  if (op === 'state') {
    const text = document.body ? document.body.innerText : '';
    const active = document.activeElement;
    return {
      url: location.href, title: clean(document.title, 200), readyState: document.readyState,
      textDigest: digest(text), textLength: text.length, scrollY: Math.round(scrollY),
      activeRef: active && active.getAttribute ? active.getAttribute(ATTR) : null,
      target: input.ref ? fieldState(byRef(input.ref)) : null,
      containsText: input.expectText ? text.toLowerCase().includes(String(input.expectText).toLowerCase()) : null
    };
  }
  if (op === 'focus') {
    const el = byRef(input.ref);
    if (!el) return { found: false };
    el.focus();
    if (input.clear && 'value' in el) { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); }
    else if (input.clear && el.isContentEditable) document.execCommand('selectAll');
    return { found: true };
  }
  if (op === 'select') {
    const el = byRef(input.ref);
    if (!el || el.tagName.toLowerCase() !== 'select') return { found: Boolean(el), matched: null };
    const wanted = String(input.option).toLowerCase();
    const option = [...el.options].find(item => item.value.toLowerCase() === wanted || clean(item.text, 200).toLowerCase() === wanted);
    if (!option) return { found: true, matched: null };
    el.value = option.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { found: true, matched: option.value };
  }
  if (op === 'scroll') { scrollBy(0, (input.direction === 'up' ? -1 : 1) * Math.round(innerHeight * 0.8)); return { scrollY: Math.round(scrollY) }; }
  if (op === 'back') { history.back(); return { ok: true }; }
  throw new Error('NYANINJA_PAGE_OP_UNKNOWN');
}

const KEYS = Object.freeze({
  Enter: { code: 'Enter', keyCode: 13, text: '\r' }, Tab: { code: 'Tab', keyCode: 9 }, Escape: { code: 'Escape', keyCode: 27 },
  Backspace: { code: 'Backspace', keyCode: 8 }, Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ArrowUp: { code: 'ArrowUp', keyCode: 38 }, ArrowDown: { code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { code: 'ArrowLeft', keyCode: 37 }, ArrowRight: { code: 'ArrowRight', keyCode: 39 },
  PageDown: { code: 'PageDown', keyCode: 34 }, PageUp: { code: 'PageUp', keyCode: 33 }
});
export const BROWSER_KEYS = Object.freeze(Object.keys(KEYS));

const PRELUDE = `
  const PAGE = ${JSON.stringify(nyaninjaPage.toString())};
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  // The Worker bundler (esbuild keepNames) wraps nested functions in __name(); the page has no such helper.
  const page = async (op, arg = {}) => {
    const response = await browser.cdp({ method: 'Runtime.evaluate', sessionId: 'active', timeoutMs: 15000,
      params: { expression: '(function(){const __name=function(target){return target};return (' + PAGE + ')(' + JSON.stringify(op) + ',' + JSON.stringify(arg) + ')})()', returnByValue: true, awaitPromise: true } });
    // Browser Run may wrap the CDP result in a { result } envelope; accept both shapes.
    if (response?.exceptionDetails || response?.result?.exceptionDetails) throw new Error('PAGE_SCRIPT_FAILED');
    return response?.result?.result?.value ?? response?.result?.value ?? null;
  };
  const settle = async () => {
    for (let attempt = 0; attempt < 24; attempt++) {
      await sleep(250);
      try { if (attempt >= 2 && await page('ready') === 'complete') return true; } catch {}
    }
    return false;
  };
  const safeState = async arg => { for (let i = 0; i < 3; i++) { try { return await page('state', arg); } catch { await sleep(400); } } return null; };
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
  const finish = async payload => {
    const data = await screenshot();
    return data ? { type: 'browser_screenshot', mediaType: 'image/jpeg', data, nyaninja: payload } : { type: 'nyaninja_browser_result', nyaninja: payload };
  };`;

/** Fixed program: observe the active tab. */
export function buildSnapshotProgram({ maxNodes = 150, maxText = 4000 } = {}) {
  return `async () => {${PRELUDE}
  let snapshot = null;
  try { snapshot = await page('snapshot', ${JSON.stringify({ maxNodes, maxText })}); } catch (error) { return { type: 'nyaninja_browser_result', nyaninja: { kind: 'snapshot', error: 'PAGE_NOT_READABLE' } }; }
  return finish({ kind: 'snapshot', snapshot });
}`;
}

/** Fixed program: describe one ref without acting (used by the approval gate). */
export function buildTargetProgram(ref) {
  return `async () => {${PRELUDE}
  const target = await page('target', { ref: ${JSON.stringify(ref)}, scroll: false });
  const state = await safeState({});
  return { type: 'nyaninja_browser_result', nyaninja: { kind: 'target', target, url: state?.url ?? null } };
}`;
}

/** Fixed program: perform one validated action and capture before/after evidence. */
export function buildActProgram(action) {
  const key = action.key ? { key: action.key, ...KEYS[action.key] } : null;
  return `async () => {${PRELUDE}
  const action = ${JSON.stringify(action)};
  const key = ${JSON.stringify(key)};
  const stateArg = { ref: action.ref ?? null, expectText: action.expect?.textIncludes ?? action.text ?? null };
  let target = null, navigation = null, matched = null;
  if (action.ref) {
    target = await page('target', { ref: action.ref, scroll: true });
    if (!target?.found) return finish({ kind: 'act', target: { found: false }, before: null, after: await safeState({}) });
    if (target.disabled) return finish({ kind: 'act', target, blocked: 'TARGET_DISABLED', before: null, after: await safeState(stateArg) });
    if (action.type === 'type' && target.sensitive) return finish({ kind: 'act', target, blocked: 'SENSITIVE_FIELD_REQUIRES_HANDOFF', before: null, after: null });
    await sleep(150);
    target = { ...target, ...(await page('target', { ref: action.ref, scroll: false })) };
  }
  const before = await safeState(stateArg);
  if (action.type === 'navigate') {
    const result = await browser.cdp({ method: 'Page.navigate', sessionId: 'active', timeoutMs: 30000, params: { url: action.url } });
    navigation = { errorText: result?.errorText ?? result?.result?.errorText ?? null };
  } else if (action.type === 'click') {
    const point = { x: target.x, y: target.y };
    await browser.cdp({ method: 'Input.dispatchMouseEvent', sessionId: 'active', params: { type: 'mouseMoved', ...point } });
    await browser.cdp({ method: 'Input.dispatchMouseEvent', sessionId: 'active', params: { type: 'mousePressed', button: 'left', clickCount: 1, ...point } });
    await browser.cdp({ method: 'Input.dispatchMouseEvent', sessionId: 'active', params: { type: 'mouseReleased', button: 'left', clickCount: 1, ...point } });
  } else if (action.type === 'type') {
    await page('focus', { ref: action.ref, clear: action.clear !== false });
    await browser.cdp({ method: 'Input.insertText', sessionId: 'active', params: { text: action.text } });
  } else if (action.type === 'press') {
    if (action.ref) await page('focus', { ref: action.ref, clear: false });
    const base = { key: key.key, code: key.code, windowsVirtualKeyCode: key.keyCode, nativeVirtualKeyCode: key.keyCode };
    await browser.cdp({ method: 'Input.dispatchKeyEvent', sessionId: 'active', params: { type: 'keyDown', ...base, ...(key.text ? { text: key.text } : {}) } });
    await browser.cdp({ method: 'Input.dispatchKeyEvent', sessionId: 'active', params: { type: 'keyUp', ...base } });
  } else if (action.type === 'select') {
    matched = (await page('select', { ref: action.ref, option: action.option }))?.matched ?? null;
  } else if (action.type === 'scroll') {
    if (!action.ref) await page('scroll', { direction: action.direction ?? 'down' });
  } else if (action.type === 'back') {
    await page('back');
  } else if (action.type === 'wait') {
    const deadline = Date.now() + action.timeoutMs;
    while (Date.now() < deadline) { const probe = await safeState(stateArg); if (!action.expect?.textIncludes || probe?.containsText) break; await sleep(400); }
  }
  await settle();
  const after = await safeState(stateArg);
  return finish({ kind: 'act', target, before, after, navigation, matched });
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
  return { type: 'nyaninja_browser_result', nyaninja: { kind: 'read', url: String(value.url).slice(0, 2000), title: String(value.title).slice(0, 300), html: value.html } };
}`;
}
