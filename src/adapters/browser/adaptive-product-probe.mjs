/**
 * Generic product probe. Discovers forms, credentials, collections and APIs
 * from the live page and source understanding. It does not hardcode a notes
 * or tasks selector catalogue. Observations feed the fail-closed adaptive judge.
 */
import {
  understandProduct, deriveProductInvariants, freezeApprovalContract,
  planProductExperiments, judgeProductInvariants, runAdaptiveProductSelfAttack,
  collectProductKnowledgeGaps, isolateAdaptiveRootCause, observationsFromAdaptiveProbe,
  compileProductResearchMemory, rememberProductStrategy, ADAPTIVE_PRODUCT_SCHEMA
} from '../../reality/adaptive-product-intelligence.mjs';
import { PRODUCT_REALITY_SCHEMA } from '../../reality/product-reality-loop.mjs';

export const ADAPTIVE_PRODUCT_PROBE_SCHEMA = 'nyaninja/adaptive-product-probe/v1';

export function buildAdaptiveProductProbeCode(artifactUrl, options = {}) {
  let target;
  try {
    const url = new URL(artifactUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || artifactUrl.length > 4096) {
      throw new Error('invalid');
    }
    target = url.toString();
  } catch {
    throw new Error('ADAPTIVE_PRODUCT_PROBE_URL_INVALID');
  }
  const stamp = String(options.stamp || Date.now());
  const userA = options.userA || ('probe-a-' + stamp + '@example.test');
  const userB = options.userB || ('probe-b-' + stamp + '@example.test');
  const password = options.password || ('Probe-' + stamp + '-ok');
  const recordTitle = options.recordTitle || ('Adaptive probe ' + stamp);
  const apiPaths = Array.isArray(options.apiPaths) ? options.apiPaths.slice(0, 12) : [];
  return `async (browser) => {
    const target = ${JSON.stringify(target)};
    const userA = ${JSON.stringify(userA)};
    const userB = ${JSON.stringify(userB)};
    const password = ${JSON.stringify(password)};
    const recordTitle = ${JSON.stringify(recordTitle)};
    const apiPaths = ${JSON.stringify(apiPaths)};
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const evalJson = async expression => {
      const result = await browser.cdp({ method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } });
      if (result?.exceptionDetails) return null;
      const value = result?.result?.value;
      return typeof value === 'string' ? JSON.parse(value) : value;
    };
    const setViewport = async (width, height) => {
      await browser.cdp({ method: 'Emulation.setDeviceMetricsOverride', params: { width, height, deviceScaleFactor: 1, mobile: width < 600 } });
    };
    const navigate = async () => {
      await browser.cdp({ method: 'Page.navigate', params: { url: target } });
      await sleep(350);
    };
    await browser.cdp({ method: 'Page.enable' });
    await browser.cdp({ method: 'Runtime.enable' });
    await setViewport(1280, 800);
    await navigate();
    const pageErrors = [];
    const helpers = \`
      const visible = el => !!(el && el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none');
      const labelOf = el => ((el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.name || el.id || el.value || '') + '').trim();
      const setValue = (el, value) => { if (!el) return false; el.focus(); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; };
      const fields = () => [...document.querySelectorAll('input,textarea,select')].filter(visible);
      const buttons = () => [...document.querySelectorAll('button,[role=button],input[type=submit]')].filter(visible);
      const passwordField = () => fields().find(el => (el.type || '').toLowerCase() === 'password');
      const identityField = () => fields().find(el => ['email','text'].includes((el.type || 'text').toLowerCase()) && /mail|user|name|konto|login/i.test(labelOf(el) + el.type + el.name + el.id)) || fields().find(el => (el.type || '').toLowerCase() === 'email');
      const recordField = () => fields().find(el => el !== passwordField() && el !== identityField() && (el.tagName === 'TEXTAREA' || ['text','search',''].includes((el.type || 'text').toLowerCase())));
      const clickNamed = names => { const btn = buttons().find(el => names.some(name => labelOf(el).toLowerCase().includes(name))); if (btn) btn.click(); return !!btn; };
      const submitNear = el => { const form = el && el.form; if (form) { form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); return true; } return clickNamed(['log in','login','sign in','register','skapa konto','create','add','save','spara','lägg']); };
      const bodyText = () => document.body ? document.body.innerText || '' : '';
      const overflow = () => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) > document.documentElement.clientWidth + 2;
    \`;
    const surface = await evalJson(\`JSON.stringify((() => { \${helpers}
      return {
        hasPassword: !!passwordField(),
        hasIdentity: !!identityField(),
        heading: (document.querySelector('h1') || {}).innerText || '',
        landmarks: [...document.querySelectorAll('main,nav,header,footer')].map(el => el.tagName.toLowerCase()),
        controls: buttons().map(labelOf).filter(Boolean).slice(0, 16),
        overflow: overflow()
      };
    })())\`);
    const auth = { sessionObserved: false, login: 'not_run', rejectInvalid: 'not_run', sessionPersist: 'not_run' };
    if (surface?.hasPassword) {
      await evalJson(\`(async () => { \${helpers}
        const id = identityField(); const pw = passwordField();
        setValue(id, ${JSON.stringify(userA)}); setValue(pw, ${JSON.stringify(password)});
        clickNamed(['register','skapa konto','create account','sign up']) || submitNear(pw);
        await new Promise(r => setTimeout(r, 250));
        return true;
      })()\`);
      await sleep(200);
      await evalJson(\`(async () => { \${helpers}
        setValue(identityField(), ${JSON.stringify(userA)}); setValue(passwordField(), 'wrong-password');
        clickNamed(['log in','login','sign in','logga in']) || submitNear(passwordField());
        await new Promise(r => setTimeout(r, 250));
        return true;
      })()\`);
      await sleep(200);
      const afterInvalid = await evalJson(\`JSON.stringify((() => { \${helpers}
        return { stillAuth: !!passwordField(), text: bodyText().slice(0, 200) };
      })())\`);
      auth.rejectInvalid = !afterInvalid ? 'not_run' : afterInvalid.stillAuth ? 'proven' : 'failed';
      await evalJson(\`(async () => { \${helpers}
        setValue(identityField(), ${JSON.stringify(userA)}); setValue(passwordField(), ${JSON.stringify(password)});
        clickNamed(['log in','login','sign in','logga in']) || submitNear(passwordField());
        await new Promise(r => setTimeout(r, 250));
        return true;
      })()\`);
      await sleep(350);
      const afterLogin = await evalJson(\`JSON.stringify((() => { \${helpers}
        return { passwordGone: !passwordField(), text: bodyText().slice(0, 240) };
      })())\`);
      auth.login = !afterLogin ? 'not_run' : afterLogin.passwordGone || /log out|logout|logga ut/i.test(afterLogin.text || '') ? 'proven' : 'failed';
      auth.sessionObserved = auth.login === 'proven';
    }
    const created = await evalJson(\`(async () => { \${helpers}
      const field = recordField();
      if (!field) return { created: false, reason: 'NO_RECORD_FIELD' };
      setValue(field, ${JSON.stringify(recordTitle)});
      submitNear(field) || clickNamed(['add','create','save','spara','lägg','ny']);
      await new Promise(r => setTimeout(r, 250));
      return { created: bodyText().includes(${JSON.stringify(recordTitle)}), overflow: overflow() };
    })()\`);
    await browser.cdp({ method: 'Page.reload', params: { ignoreCache: true } });
    await sleep(400);
    if (surface?.hasPassword) {
      const session = await evalJson(\`JSON.stringify((() => { \${helpers}
        return { stillAuthed: !passwordField() || /log out|logout|logga ut/i.test(bodyText()), visible: bodyText().includes(${JSON.stringify(recordTitle)}) };
      })())\`);
      auth.sessionPersist = !session ? 'not_run' : session.stillAuthed ? 'proven' : 'failed';
      if (!session?.visible && session?.stillAuthed !== true) {
        await evalJson(\`(async () => { \${helpers}
          setValue(identityField(), ${JSON.stringify(userA)}); setValue(passwordField(), ${JSON.stringify(password)});
          clickNamed(['log in','login','sign in','logga in']) || submitNear(passwordField());
          await new Promise(r => setTimeout(r, 250));
          return true;
        })()\`);
        await sleep(250);
      }
    }
    const afterReload = await evalJson(\`JSON.stringify((() => { \${helpers}
      return { visible: bodyText().includes(${JSON.stringify(recordTitle)}), overflow: overflow() };
    })())\`);
    const mutations = await evalJson(\`(async () => { \${helpers}
      const recordNode = () => [...document.querySelectorAll('li,article,[data-task-id],[data-id]')].find(el => (el.innerText || '').includes(${JSON.stringify(recordTitle)}));
      const item = recordNode();
      const completeBtn = (item ? [...item.querySelectorAll('button,[role=button]')].find(el => /complete|done|klar|bocka/i.test(labelOf(el))) : null)
        || buttons().find(el => /complete|done|klar|bocka/i.test(labelOf(el)));
      const beforeComplete = item ? item.innerText : '';
      if (completeBtn) completeBtn.click();
      let afterComplete = beforeComplete;
      for (let i = 0; i < 12; i++) {
        await new Promise(r => setTimeout(r, 80));
        const afterItem = recordNode();
        afterComplete = afterItem ? afterItem.innerText : '';
        if (afterComplete !== beforeComplete) break;
      }
      const titleLine = value => String(value || '').split('\\\\n')[0];
      const completed = !completeBtn ? 'not_run' : (titleLine(afterComplete) !== titleLine(beforeComplete) && /klar|done|completed/i.test(titleLine(afterComplete)));
      const openFilter = buttons().find(el => /^(öppna|open|active)$/i.test(labelOf(el).trim()));
      const doneFilter = buttons().find(el => /^(klara|done|completed)$/i.test(labelOf(el).trim()));
      const allFilter = buttons().find(el => /^(alla|all)$/i.test(labelOf(el).trim()));
      let filterWorked = 'not_run';
      if (openFilter && doneFilter) {
        doneFilter.click();
        await new Promise(r => setTimeout(r, 120));
        const visibleWhenDone = bodyText().includes(${JSON.stringify(recordTitle)});
        openFilter.click();
        await new Promise(r => setTimeout(r, 120));
        const visibleWhenOpen = bodyText().includes(${JSON.stringify(recordTitle)});
        filterWorked = completed === true ? (visibleWhenDone && !visibleWhenOpen) : (!visibleWhenDone && visibleWhenOpen);
        if (allFilter) { allFilter.click(); await new Promise(r => setTimeout(r, 80)); }
      }
      const listHasRecord = () => [...document.querySelectorAll('li,article,[data-task-id],[data-id]')].some(el => visible(el) && (el.innerText || '').includes(${JSON.stringify(recordTitle)}));
      const detailSurface = () => [...document.querySelectorAll('[data-detail],#detail-view,[aria-label*=detail i],main h2,dialog')].find(el => visible(el) && (el.innerText || '').includes(${JSON.stringify(recordTitle)}));
      const beforeNav = { url: location.href, list: listHasRecord(), detail: !!detailSurface() };
      const openBtn = [...document.querySelectorAll('a,button')].find(el => visible(el) && (el.innerText || '').includes(${JSON.stringify(recordTitle)}));
      if (openBtn) openBtn.click();
      await new Promise(r => setTimeout(r, 180));
      const afterNav = { url: location.href, list: listHasRecord(), detail: !!detailSurface() };
      const detailOpen = afterNav.url !== beforeNav.url || (afterNav.detail && !beforeNav.detail) || (beforeNav.list && !afterNav.list && bodyText().includes(${JSON.stringify(recordTitle)}));
      clickNamed(['tillbaka','back','alla','all']);
      await new Promise(r => setTimeout(r, 120));
      return { completed, filterWorked, detailOpen };
    })()\`);
    let serverRead = { authenticated: false, status: 'not_run', unauthenticatedDenied: 'not_run' };
    const api = await evalJson(\`(async () => {
      const paths = ${JSON.stringify(apiPaths)}.length ? ${JSON.stringify(apiPaths)} : ['/api/tasks','/api/items','/api/notes'];
      const reads = [];
      for (const path of paths) {
        try {
          const unauth = await fetch(path, { credentials: 'omit' });
          const authed = await fetch(path, { credentials: 'include' });
          const body = authed.ok ? await authed.text() : '';
          reads.push({ path, unauth: unauth.status, authed: authed.status, body: body.slice(0, 400) });
        } catch (error) { reads.push({ path, error: String(error) }); }
      }
      return reads;
    })()\`);
    const reads = Array.isArray(api) ? api : [];
    const usefulApi = reads.find(row => row.authed === 200 && String(row.body || '').includes(${JSON.stringify(recordTitle)}))
      || reads.find(row => ['tasks','notes','items','records','todos'].some(name => String(row.path || '').includes('/' + name)) && (row.authed === 200 || row.unauth === 401 || row.unauth === 403))
      || reads.find(row => row.authed === 200 || row.unauth === 401 || row.unauth === 403);
    if (usefulApi) {
      serverRead = {
        authenticated: usefulApi.authed === 200,
        status: usefulApi.authed === 200 && String(usefulApi.body || '').includes(${JSON.stringify(recordTitle)}) ? 'proven' : (usefulApi.authed === 200 ? 'failed' : 'not_run'),
        unauthenticatedDenied: usefulApi.unauth === 401 || usefulApi.unauth === 403 ? 'proven' : 'failed',
        path: usefulApi.path
      };
    }
    let isolation = { secondUserObserved: false, status: 'not_run' };
    if (surface?.hasPassword) {
      await evalJson(\`(async () => { \${helpers}
        clickNamed(['log out','logout','logga ut']);
        await new Promise(r => setTimeout(r, 200));
        clickNamed(['register','skapa konto','create account','sign up']);
        setValue(identityField(), ${JSON.stringify(userB)}); setValue(passwordField(), ${JSON.stringify(password)});
        clickNamed(['register','skapa konto','create account','sign up']) || submitNear(passwordField());
        await new Promise(r => setTimeout(r, 250));
        setValue(identityField(), ${JSON.stringify(userB)}); setValue(passwordField(), ${JSON.stringify(password)});
        clickNamed(['log in','login','sign in','logga in']) || submitNear(passwordField());
        await new Promise(r => setTimeout(r, 250));
        return true;
      })()\`);
      await sleep(300);
      const isolationPath = (usefulApi && usefulApi.path) || apiPaths[0] || '';
      const isolated = await evalJson(\`(async () => {
        const text = document.body ? document.body.innerText || '' : '';
        let apiHas = false;
        let apiRead = false;
        try {
          const isolationPath = \${JSON.stringify(isolationPath)};
          if (isolationPath) {
            const response = await fetch(isolationPath, { credentials: 'include' });
            apiRead = response.ok;
            apiHas = response.ok && (await response.text()).includes(${JSON.stringify(recordTitle)});
          }
        } catch {}
        const passwordVisible = !!document.querySelector('input[type=password]') && document.querySelector('input[type=password]').offsetParent !== null;
        return { visible: text.includes(${JSON.stringify(recordTitle)}), apiHas, apiRead, authenticated: !passwordVisible };
      })()\`);
      isolation = {
        secondUserObserved: isolated?.authenticated === true,
        status: isolated?.authenticated !== true ? 'not_run'
          : (isolated?.visible || isolated?.apiHas) ? 'failed'
          : isolated?.apiRead === true ? 'proven'
          : 'not_run'
      };
      await evalJson(\`(async () => { \${helpers}
        clickNamed(['log out','logout','logga ut']);
        await new Promise(r => setTimeout(r, 150));
        setValue(identityField(), ${JSON.stringify(userA)}); setValue(passwordField(), ${JSON.stringify(password)});
        clickNamed(['log in','login','sign in','logga in']) || submitNear(passwordField());
        await new Promise(r => setTimeout(r, 250));
        return true;
      })()\`);
      await sleep(250);
    }
    const deleted = await evalJson(\`(async () => { \${helpers}
      const before = bodyText().includes(${JSON.stringify(recordTitle)});
      const del = buttons().find(el => /delete|remove|ta bort|radera/i.test(labelOf(el)));
      if (del) del.click();
      await new Promise(r => setTimeout(r, 200));
      return { attempted: !!del, deleted: before && !bodyText().includes(${JSON.stringify(recordTitle)}) };
    })()\`);
    await setViewport(390, 844);
    await sleep(200);
    const phone = await evalJson(\`JSON.stringify((() => { \${helpers}
      return { overflow: overflow(), width: document.documentElement.clientWidth, heading: (document.querySelector('h1') || {}).innerText || '' };
    })())\`);
    await setViewport(1280, 800);
    const flows = [];
    const push = (id, status) => {
      if (status === true || status === 'proven') flows.push({ id, status: 'proven' });
      else if (status === false || status === 'failed') flows.push({ id, status: 'failed' });
      else flows.push({ id, status: 'not_run' });
    };
    if (surface?.hasPassword) {
      push('auth_login', auth.login);
      push('auth_reject_invalid', auth.rejectInvalid);
      push('session_persist', auth.sessionPersist);
      push('api_unauthenticated_denied', serverRead.unauthenticatedDenied);
    }
    push('create', created?.created ? 'proven' : 'failed');
    push('persist', afterReload?.visible ? 'proven' : 'failed');
    if (mutations?.completed !== 'not_run') push('complete', mutations?.completed);
    if (mutations?.filterWorked !== 'not_run') push('filter', mutations?.filterWorked);
    push('navigate', mutations?.detailOpen ? 'proven' : 'failed');
    if (deleted?.attempted) push('delete', deleted.deleted ? 'proven' : 'failed');
    return {
      schema: 'nyaninja/adaptive-product-probe/v1',
      flowsObserved: true,
      screenshotOnly: false,
      pageErrors,
      persistence: { reloadObserved: true, status: afterReload?.visible ? 'proven' : 'failed' },
      serverRead,
      isolation,
      auth: { sessionObserved: auth.sessionObserved === true, ...auth },
      flows,
      viewports: [
        { width: 390, overflow: phone?.overflow === true, flowsProven: phone?.overflow !== true },
        { width: 1280, overflow: created?.overflow === true, flowsProven: created?.created === true }
      ],
      identity: {
        heading: surface?.heading || '',
        landmarks: surface?.landmarks || [],
        controls: surface?.controls || [],
        tokens: {},
        overflow: created?.overflow === true
      },
      recordTitle,
      surface
    };
  }`;
}

function scopeFromUnderstanding(understanding) {
  return understanding?.auth && understanding?.serverPersistence ? 'auth-server-persist'
    : understanding?.serverPersistence ? 'server-persist'
    : understanding?.auth ? 'auth-client'
    : 'client-ui';
}

async function priorStrategiesFromPatternEngine(patternEngine, scope) {
  if (!patternEngine || typeof patternEngine.retrieve !== 'function') return [];
  try {
    const found = await patternEngine.retrieve({
      query: scope + ' product test strategy',
      domain: scope,
      includeCandidates: true,
      limit: 8
    });
    return (Array.isArray(found) ? found : []).map(pattern => ({
      id: pattern.title,
      scope: Array.isArray(pattern.applicability) ? pattern.applicability[0] : scope,
      outcome: pattern.maturity === 'falsified' ? 'falsified'
        : ['supported', 'proven_in_scope'].includes(pattern.maturity) ? 'proven_in_scope'
        : 'inconclusive'
    }));
  } catch {
    return [];
  }
}

export async function runAdaptiveProductProbe({
  executeBrowser, artifactUrl, artifactDigest = null, goal = '', buildPassed = false,
  workspaceFiles = [], experience = null, websiteMap = null, priorStrategies = [],
  modelProposal = null, patternEngine = null, runtimeObservation = 'signed_artifact'
} = {}) {
  if (typeof executeBrowser !== 'function' || typeof artifactUrl !== 'string') {
    return {
      schema: PRODUCT_REALITY_SCHEMA,
      adaptiveSchema: ADAPTIVE_PRODUCT_SCHEMA,
      status: 'not_run',
      reason: 'ADAPTIVE_PRODUCT_PROBE_UNAVAILABLE',
      authority: 'advisory_only'
    };
  }
  const understanding = understandProduct({ goal, files: workspaceFiles, experience, websiteMap });
  const invariants = deriveProductInvariants({ understanding, goal });
  const approvalContract = freezeApprovalContract(invariants);
  const scope = scopeFromUnderstanding(understanding);
  const remembered = priorStrategies.length ? priorStrategies : await priorStrategiesFromPatternEngine(patternEngine, scope);
  const plan = planProductExperiments({
    invariants, priorStrategies: remembered, modelProposal, approvalContract, understanding
  });
  const browserRun = await executeBrowser(buildAdaptiveProductProbeCode(artifactUrl, {
    apiPaths: understanding.apiContracts.map(item => item.path)
  }));
  const probe = browserRun?.status === 'completed' && browserRun.result && typeof browserRun.result === 'object'
    ? browserRun.result
    : null;
  if (!probe || probe.schema !== ADAPTIVE_PRODUCT_PROBE_SCHEMA) {
    return {
      schema: PRODUCT_REALITY_SCHEMA,
      adaptiveSchema: ADAPTIVE_PRODUCT_SCHEMA,
      status: 'not_run',
      reason: browserRun?.status === 'completed' ? 'ADAPTIVE_PRODUCT_PROBE_RESULT_INVALID' : 'ADAPTIVE_PRODUCT_PROBE_NOT_COMPLETED',
      understanding,
      invariants,
      plan,
      authority: 'advisory_only'
    };
  }
  const observations = observationsFromAdaptiveProbe(probe, {
    artifactDigest, expectedArtifactDigest: artifactDigest, buildPassed
  });
  const judgement = judgeProductInvariants({ invariants, observations, approvalContract });
  const selfAttack = runAdaptiveProductSelfAttack({ invariants });
  const gaps = collectProductKnowledgeGaps({ judgement, understanding, observations });
  const causes = isolateAdaptiveRootCause({
    findings: (judgement.unproven || []).map(id => ({ claim: id })),
    files: Array.isArray(workspaceFiles) ? workspaceFiles : []
  });
  let research = null;
  try {
    research = compileProductResearchMemory({
      question: 'Which invariants of this product remain unverified?',
      judgement, gaps, observations
    });
  } catch (error) {
    research = { status: 'not_run', reason: String(error?.message || 'RESEARCH_MEMORY_FAILED').slice(0, 120) };
  }
  const strategyMemory = [];
  if (patternEngine) {
    for (const strategy of plan.selected) {
      const proven = strategy.invariants.length > 0 && strategy.invariants.every(id => (judgement.proven || []).includes(id));
      const failed = strategy.invariants.some(id => (judgement.reasons || []).includes('INVARIANT_FAILED:' + id));
      if (!proven && !failed) continue;
      try {
        strategyMemory.push(await rememberProductStrategy({
          engine: patternEngine,
          strategy,
          scope,
          outcome: proven ? 'proven_in_scope' : 'falsified',
          evidenceRefs: ['product-observation:' + (artifactDigest || 'unbound')],
          observation: strategy.id + ' ' + (proven ? 'proven' : 'falsified') + ' in ' + scope
        }));
      } catch (error) {
        strategyMemory.push({ status: 'not_run', reason: String(error?.message || 'PATTERN_RECORD_FAILED').slice(0, 80) });
      }
    }
  }
  return {
    schema: PRODUCT_REALITY_SCHEMA,
    adaptiveSchema: ADAPTIVE_PRODUCT_SCHEMA,
    status: selfAttack.gaps.length ? 'failed' : judgement.status,
    reasons: selfAttack.gaps.length ? [...judgement.reasons, 'VERIFIER_SELF_ATTACK_GAP'] : judgement.reasons,
    proven: judgement.proven,
    unproven: judgement.unproven,
    requested: judgement.requested,
    artifactDigest,
    observations,
    identity: probe.identity ?? null,
    understanding,
    invariants,
    approvalContract,
    plan,
    runtimeObservation,
    causes,
    knowledgeGaps: gaps,
    strategyMemory,
    researchMemory: research?.memory ? {
      schema: research.memory.schema,
      memorySha256: research.memory.memorySha256,
      unresolvedGaps: research.memory.knowledgeGaps?.length ?? 0,
      selected: research.memory.nextIteration?.selected ?? []
    } : research,
    selfAttack: {
      schema: selfAttack.schema,
      adversarial: selfAttack.adversarial,
      rejected: selfAttack.rejected,
      positiveAccepted: selfAttack.positiveAccepted,
      candidateWeakeningRejected: selfAttack.candidateWeakeningRejected,
      gaps: selfAttack.gaps
    },
    authority: 'advisory_only',
    note: 'Adaptive product intelligence understands the product, derives invariants and judges independent observations. A screenshot, build success or model statement cannot replace those observations. No quality score is produced.'
  };
}
