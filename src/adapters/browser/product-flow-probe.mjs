/**
 * Bounded product-flow probe for a signed or local web artifact.
 * Uses real clicks, typing, reload and viewport changes. The receipt is
 * observation evidence for the Product Reality Loop; it cannot authorize
 * deployment or invent a quality score.
 */
import {
  extractProductClaims, isolateProductRootCause, judgeProductFidelity,
  observationsFromFlowProbe, runProductSelfAttack, PRODUCT_REALITY_SCHEMA
} from '../../reality/product-reality-loop.mjs';

export const PRODUCT_FLOW_PROBE_SCHEMA = 'nyaninja/product-flow-probe/v1';

export function buildProductFlowProbeCode(artifactUrl) {
  let target;
  try {
    const url = new URL(artifactUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || artifactUrl.length > 4096) {
      throw new Error('invalid');
    }
    target = url.toString();
  } catch {
    throw new Error('PRODUCT_FLOW_PROBE_URL_INVALID');
  }
  return `async (browser) => {
    const target = ${JSON.stringify(target)};
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const evalJson = async expression => {
      const result = await browser.cdp({ method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } });
      const value = result?.result?.value;
      return typeof value === 'string' ? JSON.parse(value) : value;
    };
    const setViewport = async (width, height) => {
      await browser.cdp({ method: 'Emulation.setDeviceMetricsOverride', params: { width, height, deviceScaleFactor: 1, mobile: width < 600 } });
    };
    await browser.cdp({ method: 'Page.enable' });
    await browser.cdp({ method: 'Runtime.enable' });
    await setViewport(1280, 800);
    await browser.cdp({ method: 'Page.navigate', params: { url: target } });
    await sleep(400);
    const pageErrors = [];
    const created = await evalJson(\`JSON.stringify((() => {
      const setValue = (el, value) => { if (!el) return false; el.focus(); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); return true; };
      const notes = () => [...document.querySelectorAll('[data-note-id], [data-testid=note], .note')];
      const title = 'Reality probe ' + Date.now();
      const openTitle = title + ' open';
      const input = document.querySelector('#note-title, [name=title], [data-testid=note-title], input[type=text], textarea');
      const form = document.querySelector('#note-form, form');
      const create = document.querySelector('[data-action=create], button[type=submit], #create-note');
      for (const value of [title, openTitle]) {
        setValue(input, value);
        if (form) form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        else if (create) create.click();
      }
      return {
        title,
        created: notes().some(node => (node.innerText || '').includes(title)),
        overflow: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) > document.documentElement.clientWidth + 2,
        heading: (document.querySelector('h1') || {}).innerText || '',
        landmarks: [...document.querySelectorAll('main,nav,header,footer')].map(el => el.tagName.toLowerCase()),
        controls: [...document.querySelectorAll('button,a,[role=button]')].slice(0, 16).map(el => (el.innerText || el.getAttribute('aria-label') || '').trim()).filter(Boolean),
        tokens: {
          ink: getComputedStyle(document.documentElement).getPropertyValue('--ink').trim(),
          surface: getComputedStyle(document.documentElement).getPropertyValue('--surface').trim(),
          accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()
        }
      };
    })())\`);
    await browser.cdp({ method: 'Page.reload', params: { ignoreCache: true } });
    await sleep(350);
    const afterReload = await evalJson(\`JSON.stringify((() => {
      const stored = Object.keys(localStorage).map(key => localStorage.getItem(key) || '').join('\\\\n');
      const text = document.body ? document.body.innerText : '';
      const visible = [...document.querySelectorAll('[data-note-id], [data-testid=note], .note, li')].some(node => /Reality probe/.test(node.innerText || ''));
      return { storedHasProbe: visible, stored: stored.slice(0, 200), text: text.slice(0, 400) };
    })())\`);
    if (!afterReload?.storedHasProbe) {
      await evalJson(\`JSON.stringify((() => {
        const input = document.querySelector('#note-title, [name=title], [data-testid=note-title], input[type=text], textarea');
        const form = document.querySelector('#note-form, form');
        if (input) { input.value = 'Reality probe restore'; input.dispatchEvent(new Event('input', { bubbles: true })); }
        if (form) form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        return true;
      })())\`);
      await sleep(150);
    }
    const rest = await evalJson(\`JSON.stringify((() => {
      const visible = el => { if (!el) return false; const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden'; };
      const notes = () => [...document.querySelectorAll('[data-note-id], [data-testid=note], .note')];
      const first = notes().find(node => /Reality probe/.test(node.innerText || '')) || notes()[0];
      const completeBtn = first && (first.querySelector('[data-action=complete], [data-testid=complete], input[type=checkbox]'));
      if (completeBtn) completeBtn.click();
      const completedNode = first ? notes().find(node => node.dataset.noteId === first.dataset.noteId) || first : null;
      const completed = completedNode ? (completedNode.dataset.done === 'true' || completedNode.getAttribute('aria-checked') === 'true' || completedNode.classList.contains('done') || !!completedNode.querySelector('[aria-pressed=true], :checked')) : false;
      const filterDone = document.querySelector('[data-filter=done], [data-testid=filter-done], button[data-filter="done"]');
      if (filterDone) filterDone.click();
      const visibleAfterFilter = notes().filter(visible);
      const filterWorked = filterDone ? visibleAfterFilter.every(node => node.dataset.done === 'true' || node.classList.contains('done') || node.getAttribute('aria-checked') === 'true') && visibleAfterFilter.length >= 1 : false;
      const filterAll = document.querySelector('[data-filter=all], [data-testid=filter-all]');
      if (filterAll) filterAll.click();
      const openBtn = first && first.querySelector('[data-action=open], a, button');
      if (openBtn) openBtn.click();
      const detail = document.querySelector('[data-view=detail], [data-testid=note-detail], #note-detail');
      const detailOpen = !!(detail && detail.hidden !== true && /Reality probe/.test(detail.innerText || document.body.innerText || ''));
      const del = document.querySelector('[data-action=delete], [data-testid=delete-note]');
      const beforeDelete = notes().length;
      if (del) del.click();
      const deleted = notes().length < beforeDelete;
      return { completed, filterWorked, detailOpen, deleted };
    })())\`);
    await setViewport(390, 844);
    await sleep(200);
    const phone = await evalJson(\`JSON.stringify((() => ({
      overflow: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) > document.documentElement.clientWidth + 2,
      width: document.documentElement.clientWidth,
      heading: (document.querySelector('h1') || {}).innerText || ''
    }))())\`);
    const desktop = { ...created, ...rest };
    const flows = [
      { id: 'create', status: desktop?.created ? 'proven' : 'failed' },
      { id: 'complete', status: desktop?.completed ? 'proven' : 'failed' },
      { id: 'filter', status: desktop?.filterWorked ? 'proven' : 'failed' },
      { id: 'navigate', status: desktop?.detailOpen ? 'proven' : 'failed' },
      { id: 'delete', status: desktop?.deleted ? 'proven' : 'failed' }
    ];
    return {
      schema: 'nyaninja/product-flow-probe/v1',
      flowsObserved: true,
      screenshotOnly: false,
      pageErrors,
      persistence: { reloadObserved: true, status: afterReload?.storedHasProbe ? 'proven' : 'failed' },
      flows,
      viewports: [
        { width: 390, overflow: typeof phone?.overflow === 'boolean' ? phone.overflow : null, flowsProven: false },
        { width: 1280, overflow: typeof desktop?.overflow === 'boolean' ? desktop.overflow : null, flowsProven: flows.every(flow => flow.status === 'proven') }
      ],
      identity: {
        heading: desktop?.heading || '',
        landmarks: desktop?.landmarks || [],
        controls: desktop?.controls || [],
        tokens: desktop?.tokens || {}
      },
      desktop,
      phone
    };
  }`;
}

export function judgeProductFlowProbe({ goal = '', probe, artifactDigest = null, buildPassed = false } = {}) {
  const observations = observationsFromFlowProbe(probe, { artifactDigest, expectedArtifactDigest: artifactDigest, buildPassed });
  const fidelity = judgeProductFidelity({ goal, claims: extractProductClaims(goal), observations });
  return {
    schema: PRODUCT_FLOW_PROBE_SCHEMA,
    realitySchema: PRODUCT_REALITY_SCHEMA,
    fidelity,
    observations
  };
}

export async function runProductFlowProbe({
  executeBrowser, artifactUrl, artifactDigest = null, goal = '', buildPassed = false, workspaceFiles = []
} = {}) {
  if (typeof executeBrowser !== 'function' || typeof artifactUrl !== 'string') {
    return {
      schema: PRODUCT_REALITY_SCHEMA,
      status: 'not_run',
      reason: 'PRODUCT_FLOW_PROBE_UNAVAILABLE',
      authority: 'advisory_only'
    };
  }
  const browserRun = await executeBrowser(buildProductFlowProbeCode(artifactUrl));
  const probe = browserRun?.status === 'completed' && browserRun.result && typeof browserRun.result === 'object'
    ? browserRun.result
    : null;
  if (!probe || probe.schema !== PRODUCT_FLOW_PROBE_SCHEMA) {
    return {
      schema: PRODUCT_REALITY_SCHEMA,
      status: 'not_run',
      reason: browserRun?.status === 'completed' ? 'PRODUCT_FLOW_PROBE_RESULT_INVALID' : 'PRODUCT_FLOW_PROBE_NOT_COMPLETED',
      authority: 'advisory_only'
    };
  }
  const judged = judgeProductFlowProbe({ goal, probe, artifactDigest, buildPassed });
  const selfAttack = runProductSelfAttack({ goal, claims: extractProductClaims(goal) });
  const causes = isolateProductRootCause({
    findings: (judged.fidelity.unproven || []).map(id => ({ claim: id })),
    files: Array.isArray(workspaceFiles) ? workspaceFiles : []
  });
  return {
    schema: PRODUCT_REALITY_SCHEMA,
    status: judged.fidelity.status,
    reasons: judged.fidelity.reasons,
    proven: judged.fidelity.proven,
    unproven: judged.fidelity.unproven,
    requested: judged.fidelity.requested,
    artifactDigest,
    observations: judged.observations,
    identity: probe.identity ?? null,
    causes,
    selfAttack: {
      schema: selfAttack.schema,
      adversarial: selfAttack.adversarial,
      rejected: selfAttack.rejected,
      positiveAccepted: selfAttack.positiveAccepted,
      gaps: selfAttack.gaps
    },
    authority: 'advisory_only',
    note: 'Product reality is advisory evidence for the same Operator. A screenshot, build success or model statement cannot replace these flow observations. No quality score is produced.'
  };
}
