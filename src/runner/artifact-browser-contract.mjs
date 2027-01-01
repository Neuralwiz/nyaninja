import { createHash } from 'node:crypto';
import { isProjectResourceError } from '../adapters/game/artifact-gameplay-probe.mjs';
import { WEB_DESIGN_AUDIT_EXPRESSION, WEB_PERF_PROBE, webDesignFindings } from '../core/web-design-audit.mjs';
import { evaluateDesignQuality } from '../core/design-quality-engine.mjs';

export function artifactPathWithoutCapability(pathname) {
  const parts = String(pathname ?? '').split('/');
  if (parts[1] === 'v1' && parts[2] === 'projects' && parts[4] === 'artifacts' &&
      /^[a-f0-9]{64}$/.test(parts[5] ?? '') && typeof parts[6] === 'string' && parts[6].includes('.')) {
    return parts.slice(0, 6).concat(parts.slice(7)).join('/');
  }
  return String(pathname ?? '');
}

export function artifactObservationUrlDigest(value) {
  if (typeof value !== 'string' || !value || value.length > 4096) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return createHash('sha256').update(url.origin + url.pathname).digest('hex');
  } catch { return null; }
}

function redactRuntimeSecrets(value) {
  return String(value ?? '')
    .replace(/(^|[?&])((?:code|grant|grantId|token)=)[^&\s#]+/gi, '$1$2[redacted]')
    .replace(/(__Host-nyaninja_(?:artifact|preview)=)[^;\s]+/gi, '$1[redacted]');
}

export function redactArtifactObservationUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 4096) return null;
  let url;
  try { url = new URL(value, 'https://nyaninja.invalid'); }
  catch { return null; }
  const parts = url.pathname.split('/');
  if (parts[1] === 'v1' && parts[2] === 'projects' && parts[3] && parts[4] === 'artifacts' &&
      /^[a-f0-9]{64}$/.test(parts[5] ?? '') && parts.length >= 7 && parts[6]) {
    const route = parts.slice(1, 6).join('/');
    const rest = parts.slice(7).filter(Boolean);
    const filePath = rest.join('/');
    if (rest.length >= 2 && /\.[A-Za-z0-9]{1,8}$/.test(rest[rest.length - 1])) return route + '/' + filePath;
    return route;
  }
  if (parts[1] === 'v1' && parts[2] === 'projects' && parts[3] &&
      (parts[4] === 'artifact-launch' || parts[4] === 'preview-launch')) {
    const route = parts.slice(1, 5).join('/');
    return url.origin === 'https://nyaninja.invalid' ? route : url.origin + '/' + route;
  }
  const path = url.pathname.replace(/^\/+/, '');
  if (!path) return null;
  return url.origin === 'https://nyaninja.invalid' ? path : url.origin + url.pathname;
}

function cookieNamesOnly(cookieHeader) {
  if (typeof cookieHeader !== 'string' || !cookieHeader.trim()) return [];
  const names = [];
  for (const part of cookieHeader.split(';')) {
    const index = part.indexOf('=');
    const name = (index < 0 ? part : part.slice(0, index)).trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

export function redactArtifactLoggedRequest(input) {
  const source = typeof input === 'string' ? { url: input } : (input && typeof input === 'object' ? input : {});
  const url = typeof source.url === 'string' ? redactArtifactObservationUrl(source.url) : null;
  const cookieNames = cookieNamesOnly(source.cookie);
  const body = typeof source.body === 'string' ? redactRuntimeSecrets(source.body) : null;
  return {
    url,
    cookiePresent: cookieNames.length > 0,
    cookieNames,
    body
  };
}

export function logRedactedArtifactRequest(request) {
  const redacted = redactArtifactLoggedRequest({
    url: request?.url,
    cookie: request?.headers?.get?.('cookie') ?? ''
  });
  console.info('artifact-request', redacted);
  return redacted;
}

export function projectPreviewUrl(requestUrl, projectId) {
  const url = new URL(requestUrl);
  url.pathname = '/v1/projects/' + encodeURIComponent(projectId) + '/preview';
  url.search = '';
  url.hash = '';
  return url.toString();
}

function isSafeArtifactPath(path) {
  return typeof path === 'string' && path.length > 0 && path.length <= 240 &&
    !path.startsWith('/') && !path.includes('\\') &&
    !path.split('/').some(part => !part || part === '.' || part === '..' || part.startsWith('.'));
}

/** Resolve one HTML entrypoint. Ambiguous or unsafe manifests fail closed. */
export function resolveBuildHtmlEntrypoint(manifest) {
  const files = Array.isArray(manifest?.files) ? manifest.files : [];
  const paths = files.map(file => file?.path).filter(isSafeArtifactPath);
  const preferred = paths.filter(path => /(?:^|\/)(?:dist|build)\/index\.html$/i.test(path));
  if (preferred.length === 1) return preferred[0];
  if (preferred.length > 1) return null;
  const nestedIndex = paths.filter(path =>
    /^(?:dist|build)\//i.test(path) && /(?:^|\/)index\.html$/i.test(path)
  );
  return nestedIndex.length === 1 ? nestedIndex[0] : null;
}

export function buildArtifactPreviewUrl(requestUrl, {
  projectId, manifest, capability
} = {}) {
  const entrypoint = resolveBuildHtmlEntrypoint(manifest);
  if (!entrypoint || typeof projectId !== 'string' || !projectId ||
      !/^[a-f0-9]{64}$/.test(manifest?.artifactDigest ?? '') ||
      typeof capability?.token !== 'string' || !Number.isSafeInteger(capability.expiresAt)) {
    return null;
  }
  const url = new URL(requestUrl);
  if (typeof capability?.artifactOrigin !== 'string' || !capability.artifactOrigin) return null;
  const artifactOrigin = new URL(capability.artifactOrigin);
  if (artifactOrigin.username || artifactOrigin.password || artifactOrigin.origin === url.origin) return null;
  url.protocol = artifactOrigin.protocol;
  url.host = artifactOrigin.host;
  url.pathname = '/v1/projects/' + encodeURIComponent(projectId) + '/artifacts/' +
    manifest.artifactDigest + '/' +
    entrypoint.split('/').map(encodeURIComponent).join('/');
  url.search = '';
  url.hash = '';
  return { url: url.toString(), entrypoint, expiresAt: capability.expiresAt };
}

export function buildArtifactBrowserRunCode(artifactUrl) {
  let target;
  try {
    const url = new URL(artifactUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        artifactUrl.length > 4096) throw new Error('invalid');
    target = url.toString();
  } catch {
    throw new Error('BUILD_ARTIFACT_BROWSER_URL_INVALID');
  }
  const probe = `(() => {
    if (window.__nyaninjaBuildProbeInstalled) return;
    window.__nyaninjaBuildProbeInstalled = true;
    const state = window.__nyaninjaBuildProbe = { pageErrors: [], consoleErrors: [], resourceErrors: [] };
    const push = (list, value) => { if (list.length < 20) list.push(String(value || 'unknown').slice(0, 400)); };
    const printable = value => { try { return typeof value === 'string' ? value : JSON.stringify(value); } catch { return String(value); } };
    addEventListener('error', event => {
      if (event.target && event.target !== window) {
        push(state.resourceErrors, event.target.src || event.target.href || event.target.tagName);
      } else {
        push(state.pageErrors, [event.message, event.filename, event.lineno].filter(Boolean).join(' @ '));
      }
    }, true);
    addEventListener('unhandledrejection', event => push(state.pageErrors, event.reason?.stack || event.reason));
    const originalError = console.error;
    console.error = function(...args) {
      push(state.consoleErrors, args.map(printable).join(' '));
      return originalError.apply(this, args);
    };
  })();`;
  const expression = `JSON.stringify((() => {
    const probe = window.__nyaninjaBuildProbe || {};
    const canvases = [...document.querySelectorAll('canvas')].slice(0, 8).map(canvas => {
      const rect = canvas.getBoundingClientRect();
      return { width: canvas.width, height: canvas.height, visible: rect.width > 0 && rect.height > 0 };
    });
    const images = [...document.images];
    return {
      url: location.href,
      readyState: document.readyState,
      title: document.title || '',
      bodyText: (document.body?.innerText || '').slice(0, 1400),
      viewport: {
        width: innerWidth, height: innerHeight,
        documentWidth: Math.max(document.documentElement?.scrollWidth || 0, document.body?.scrollWidth || 0),
        horizontalOverflow: Math.max(document.documentElement?.scrollWidth || 0, document.body?.scrollWidth || 0) > innerWidth + 2
      },
      semantics: (() => {
        const visible = el => { const rect = el.getBoundingClientRect(); const style = getComputedStyle(el); return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'; };
        const controls = [...document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=link]')].filter(visible);
        const named = el => Boolean(
          el.getAttribute('aria-label') ||
          (el.getAttribute('aria-labelledby') && el.getAttribute('aria-labelledby').split(/\\s+/).some(id => document.getElementById(id)?.textContent?.trim())) ||
          (el.labels && [...el.labels].some(label => label.textContent.trim())) ||
          el.getAttribute('title') || el.getAttribute('placeholder') ||
          (['A','BUTTON'].includes(el.tagName) && el.textContent.trim()) ||
          (['INPUT','TEXTAREA'].includes(el.tagName) && el.value)
        );
        return {
          h1Count: document.querySelectorAll('h1').length,
          headingCount: document.querySelectorAll('h1,h2,h3,h4,h5,h6').length,
          landmarkCount: document.querySelectorAll('main,nav,header,footer,aside,article,[role=main],[role=navigation],[role=banner],[role=contentinfo]').length,
          formCount: document.forms.length,
          interactiveCount: controls.length,
          unnamedControlCount: controls.filter(el => !named(el)).length,
          imageCount: images.length,
          imagesMissingAlt: images.filter(image => !image.hasAttribute('alt')).length,
          viewportMetaPresent: Boolean(document.querySelector('meta[name=viewport]')),
          titlePresent: Boolean(document.title.trim()),
          descriptionMetaPresent: Boolean(document.querySelector('meta[name=description]'))
        };
      })(),
      canvasCount: document.querySelectorAll('canvas').length,
      canvases,
      imageCount: images.length,
      failedImages: images.filter(image => image.complete && image.naturalWidth === 0).slice(0, 12).map(image => image.currentSrc || image.src),
      resourceCount: performance.getEntriesByType('resource').length,
      assetResources: performance.getEntriesByType('resource')
        .filter(entry => ['img','image','media','font'].includes(entry.initiatorType) ||
          /\\.(?:png|jpe?g|webp|avif|glb|mp3|ogg|wav|mp4|woff2)(?:[?#]|$)/i.test(entry.name))
        .slice(0, 100).map(entry => entry.name),
      responsiveBreakpoints: (() => {
        const values = new Set();
        const visit = rules => {
          for (const rule of rules || []) {
            if (rule.type === 4 && typeof rule.conditionText === 'string') {
              const matches = rule.conditionText.matchAll(/(?:min|max)-width\\s*:\\s*([\\d.]+)(px|rem|em)\\b/gi);
              for (const match of matches) {
                const amount = Number(match[1]);
                const width = Math.round(amount * (match[2].toLowerCase() === 'px' ? 1 : 16));
                if (Number.isFinite(width) && width >= 320 && width <= 1920) values.add(width);
              }
            }
            try { if (rule.cssRules) visit(rule.cssRules); } catch {}
          }
        };
        let inaccessibleStylesheets = 0;
        for (const sheet of [...document.styleSheets]) {
          try { visit(sheet.cssRules); } catch { inaccessibleStylesheets++; }
        }
        return { widths: [...values].sort((a, b) => a - b).slice(0, 40), inaccessibleStylesheets };
      })(),
      pageErrors: probe.pageErrors || [],
      consoleErrors: probe.consoleErrors || [],
      resourceErrors: probe.resourceErrors || []
    };
  })())`;
  return `async () => {
    await browser.cdp({ method: 'Page.enable', sessionId: 'active' });
    await browser.cdp({ method: 'Runtime.enable', sessionId: 'active' });
    await browser.cdp({
      method: 'Page.addScriptToEvaluateOnNewDocument',
      params: { source: ${JSON.stringify(probe)} },
      sessionId: 'active'
    });
    await browser.cdp({ method: 'Page.addScriptToEvaluateOnNewDocument', params: { source: ${JSON.stringify(WEB_PERF_PROBE)} }, sessionId: 'active' });
    const designAudit = async () => {
      try {
        const evaluated = await browser.cdp({ method: 'Runtime.evaluate', params: { expression: ${JSON.stringify(WEB_DESIGN_AUDIT_EXPRESSION)}, returnByValue: true }, sessionId: 'active' });
        const raw = evaluated?.result?.result?.value ?? evaluated?.result?.value ?? null;
        return typeof raw === 'string' ? JSON.parse(raw) : null;
      } catch { return null; }
    };
    await browser.cdp({ method: 'Page.navigate', params: { url: ${JSON.stringify(target)} }, sessionId: 'active', timeoutMs: 30_000 });
    await new Promise(resolve => setTimeout(resolve, 1400));
    const inspect = async () => {
      const evaluated = await browser.cdp({
        method: 'Runtime.evaluate',
        params: { expression: ${JSON.stringify(expression)}, returnByValue: true },
        sessionId: 'active'
      });
      const raw = evaluated?.result?.result?.value ?? evaluated?.result?.value ?? null;
      if (typeof raw === 'string') { try { return JSON.parse(raw); } catch { return null; } }
      return raw && typeof raw === 'object' ? raw : null;
    };
    const viewportAudits = [];
    const baseline = await inspect();
    const discoveredBreakpoints = baseline?.responsiveBreakpoints?.widths ?? [];
    const selectedBreakpoints = discoveredBreakpoints.length <= 3
      ? discoveredBreakpoints
      : [discoveredBreakpoints[0], discoveredBreakpoints[Math.floor((discoveredBreakpoints.length - 1) / 2)], discoveredBreakpoints[discoveredBreakpoints.length - 1]];
    const candidates = [
      { name: 'mobile', width: 390 },
      { name: 'tablet', width: 768 },
      { name: 'desktop', width: 1440 },
      ...selectedBreakpoints.flatMap(width => [
        { name: 'breakpoint-below-' + width, width: width - 1, breakpoint: width, edge: 'below' },
        { name: 'breakpoint-above-' + width, width: width + 1, breakpoint: width, edge: 'above' }
      ])
    ];
    const viewportProfiles = [...new Map(candidates
      .filter(profile => profile.width >= 320 && profile.width <= 1920)
      .map(profile => [profile.width, profile])).values()]
      .sort((a, b) => a.width - b.width)
      .map(profile => ({
        ...profile,
        height: profile.width <= 600 ? 844 : profile.width <= 1024 ? 1024 : 900,
        mobile: profile.width <= 600
      }));
    try {
      for (const profile of viewportProfiles) {
        await browser.cdp({
          method: 'Emulation.setDeviceMetricsOverride',
          params: { width: profile.width, height: profile.height, deviceScaleFactor: 1, mobile: profile.mobile },
          sessionId: 'active'
        });
        await new Promise(resolve => setTimeout(resolve, 120));
        const sample = await inspect();
        // Design checks at the two reference sizes only: phone and desktop.
        const design = profile.name === 'mobile' || profile.name === 'desktop' ? await designAudit() : null;
        viewportAudits.push({
          ...(design ? { design } : {}),
          profile: profile.name, width: profile.width, height: profile.height,
          breakpoint: profile.breakpoint ?? null, edge: profile.edge ?? null,
          horizontalOverflow: sample?.viewport?.horizontalOverflow ?? null,
          documentWidth: sample?.viewport?.documentWidth ?? null,
          semantics: sample?.semantics ?? null
        });
      }
    } finally {
      try { await browser.cdp({ method: 'Emulation.clearDeviceMetricsOverride', sessionId: 'active' }); } catch {}
    }
    const inspection = await inspect();
    if (inspection) {
      inspection.viewportAudits = viewportAudits;
      inspection.responsiveProbe = {
        source: 'rendered-stylesheet-media-queries',
        discoveredBreakpoints: discoveredBreakpoints,
        testedWidths: viewportProfiles.map(profile => profile.width),
        inaccessibleStylesheets: baseline?.responsiveBreakpoints?.inaccessibleStylesheets ?? null
      };
    }
    return { type: 'build_artifact_browser_run', inspection };
  }`;
}

export function summarizeBuildArtifactBrowserRun(result, artifactDigest, inspectedAt = Date.now(), expectedArtifactUrl = null) {
  const inspection = result?.status === 'completed' && result.result?.type === 'build_artifact_browser_run'
    ? result.result.inspection : null;
  if (!inspection || typeof inspection !== 'object') {
    return {
      status: 'inconclusive', artifactDigest,
      reason: result?.error ? String(result.error).slice(0, 180) : 'BROWSER_INSPECTION_UNAVAILABLE',
      inspectedAt
    };
  }
  if (expectedArtifactUrl !== null) {
    let expected, observed;
    try {
      expected = new URL(expectedArtifactUrl);
      observed = new URL(inspection.url);
    } catch {
      return { status: 'inconclusive', artifactDigest, inspectedAt,
        reason: 'BROWSER_ARTIFACT_URL_UNVERIFIABLE', observedUrl: null };
    }
    if (expected.origin !== observed.origin ||
        artifactPathWithoutCapability(expected.pathname) !== artifactPathWithoutCapability(observed.pathname)) {
      return { status: 'inconclusive', artifactDigest, inspectedAt,
        reason: 'BROWSER_ARTIFACT_URL_MISMATCH',
        observedUrl: redactArtifactObservationUrl(observed.origin + observed.pathname) };
    }
  }
  const pageErrors = Array.isArray(inspection.pageErrors) ? inspection.pageErrors.slice(0, 20) : [];
  const consoleErrors = Array.isArray(inspection.consoleErrors) ? inspection.consoleErrors.slice(0, 20) : [];
  const resourceErrors = Array.isArray(inspection.resourceErrors)
    ? inspection.resourceErrors.filter(isProjectResourceError).slice(0, 20).map(value => redactArtifactObservationUrl(value)).filter(Boolean)
    : [];
  const screenshot = result.result.screenshot;
  const screenshotCaptured = screenshot?.type === 'browser_screenshot' &&
    ['image/jpeg', 'image/png', 'image/webp'].includes(screenshot.mediaType) &&
    typeof screenshot.data === 'string' && screenshot.data.length > 0 &&
    screenshot.data.length <= 3_000_000;
  const status = pageErrors.length || consoleErrors.length || resourceErrors.length || inspection.failedImages?.length
    ? 'failed'
    : inspection.readyState === 'complete' && screenshotCaptured ? 'inspected' : 'inconclusive';
  return {
    status,
    artifactDigest,
    inspectedAt,
    readyState: String(inspection.readyState ?? 'unknown'),
    url: redactArtifactObservationUrl(inspection.url),
    urlDigest: artifactObservationUrlDigest(inspection.url),
    reason: status === 'inconclusive' ? 'BROWSER_RENDER_OR_SCREENSHOT_INCOMPLETE' : null,
    errorCount: pageErrors.length + consoleErrors.length + resourceErrors.length + (inspection.failedImages?.length ?? 0),
    title: String(inspection.title ?? '').slice(0, 180),
    bodyText: String(inspection.bodyText ?? '').slice(0, 1400),
    canvasCount: Number.isSafeInteger(inspection.canvasCount) ? inspection.canvasCount : 0,
    canvases: Array.isArray(inspection.canvases) ? inspection.canvases.slice(0, 8) : [],
    imageCount: Number.isSafeInteger(inspection.imageCount) ? inspection.imageCount : 0,
    failedImages: Array.isArray(inspection.failedImages)
      ? inspection.failedImages.slice(0, 12).map(value => redactArtifactObservationUrl(value)).filter(Boolean)
      : [],
    resourceCount: Number.isSafeInteger(inspection.resourceCount) ? inspection.resourceCount : 0,
    assetResources: Array.isArray(inspection.assetResources)
      ? inspection.assetResources.map(value => redactArtifactObservationUrl(value)).filter(Boolean).slice(0, 100)
      : [],
    semantics: inspection.semantics && typeof inspection.semantics === 'object' ? {
      h1Count: Number.isSafeInteger(inspection.semantics.h1Count) ? inspection.semantics.h1Count : 0,
      headingCount: Number.isSafeInteger(inspection.semantics.headingCount) ? inspection.semantics.headingCount : 0,
      landmarkCount: Number.isSafeInteger(inspection.semantics.landmarkCount) ? inspection.semantics.landmarkCount : 0,
      formCount: Number.isSafeInteger(inspection.semantics.formCount) ? inspection.semantics.formCount : 0,
      interactiveCount: Number.isSafeInteger(inspection.semantics.interactiveCount) ? inspection.semantics.interactiveCount : 0,
      unnamedControlCount: Number.isSafeInteger(inspection.semantics.unnamedControlCount) ? inspection.semantics.unnamedControlCount : 0,
      imagesMissingAlt: Number.isSafeInteger(inspection.semantics.imagesMissingAlt) ? inspection.semantics.imagesMissingAlt : 0,
      viewportMetaPresent: inspection.semantics.viewportMetaPresent === true,
      titlePresent: inspection.semantics.titlePresent === true,
      descriptionMetaPresent: inspection.semantics.descriptionMetaPresent === true
    } : null,
    viewportAudits: Array.isArray(inspection.viewportAudits) ? inspection.viewportAudits.slice(0, 9) : [],
    // Things premium products never get wrong, measured in the built page: contrast, touch size, type, overflow, CLS/LCP, placeholders.
    designAudit: (() => {
      const audits = (Array.isArray(inspection.viewportAudits) ? inspection.viewportAudits : []).filter(item => item?.design && typeof item.design === 'object').map(item => ({ profile: item.profile, design: item.design }));
      if (!audits.length) return { status: 'not_run', issues: [], fixes: [] };
      const findings = webDesignFindings(audits);
      return { status: findings.ok ? 'passed' : 'issues_found', summary: findings.summary, issues: findings.issues.slice(0, 12), fixes: findings.fixes.slice(0, 10),
        metrics: audits.map(({ profile, design }) => ({ profile, contrastChecked: design.contrast?.checked ?? 0, contrastFailures: design.contrast?.failures ?? 0, smallTouchTargets: design.touch?.small ?? 0,
          minFontPx: design.type?.minFontPx ?? null, bodyFontPx: design.type?.bodyFontPx ?? null, fontFamilies: design.type?.families ?? [], fontSizes: design.type?.sizeCount ?? 0, lcpMs: design.perf?.lcpMs ?? null, cls: design.perf?.cls ?? null,
          contrastUnknown: design.contrast?.unknownBackground ?? design.contrast?.unmeasured ?? 0, observationCount: Array.isArray(design.observations) ? design.observations.length : 0 })) };
    })(),
    designQuality: (() => {
      const audits = (Array.isArray(inspection.viewportAudits) ? inspection.viewportAudits : []).filter(item => item?.design && typeof item.design === 'object').map(item => ({ profile: item.profile, design: item.design }));
      const screenshotDigest = screenshotCaptured
        ? createHash('sha256').update(screenshot.mediaType + ':' + screenshot.data).digest('hex')
        : null;
      return evaluateDesignQuality({
        files: [],
        renderedAudits: audits,
        screenshotDigest,
        artifactDigest
      });
    })(),
    responsiveProbe: inspection.responsiveProbe && typeof inspection.responsiveProbe === 'object' ? {
      source: inspection.responsiveProbe.source === 'rendered-stylesheet-media-queries' ? inspection.responsiveProbe.source : 'unknown',
      discoveredBreakpoints: Array.isArray(inspection.responsiveProbe.discoveredBreakpoints) ? inspection.responsiveProbe.discoveredBreakpoints.filter(Number.isSafeInteger).slice(0, 40) : [],
      testedWidths: Array.isArray(inspection.responsiveProbe.testedWidths) ? inspection.responsiveProbe.testedWidths.filter(Number.isSafeInteger).slice(0, 9) : [],
      inaccessibleStylesheets: Number.isSafeInteger(inspection.responsiveProbe.inaccessibleStylesheets) ? inspection.responsiveProbe.inaccessibleStylesheets : null
    } : null,
    responsiveStatus: Array.isArray(inspection.viewportAudits) && inspection.viewportAudits.length >= 3
      ? inspection.viewportAudits.some(item => item.horizontalOverflow === true) ? 'issues_found'
        : inspection.viewportAudits.every(item => item.horizontalOverflow === false) ? 'no_overflow_observed'
        : 'inconclusive'
      : 'inconclusive',
    responsiveCoverage: inspection.responsiveProbe && inspection.responsiveProbe.source === 'rendered-stylesheet-media-queries'
      ? {
          status: (inspection.responsiveProbe.inaccessibleStylesheets ?? 0) > 0 ||
            (inspection.responsiveProbe.discoveredBreakpoints?.length ?? 0) > 3 ? 'partial' : 'observed',
          discoveredBreakpointCount: Array.isArray(inspection.responsiveProbe.discoveredBreakpoints)
            ? inspection.responsiveProbe.discoveredBreakpoints.length : 0,
          testedWidthCount: Array.isArray(inspection.responsiveProbe.testedWidths)
            ? inspection.responsiveProbe.testedWidths.length : 0,
          inaccessibleStylesheets: Number.isSafeInteger(inspection.responsiveProbe.inaccessibleStylesheets)
            ? inspection.responsiveProbe.inaccessibleStylesheets : null
        }
      : { status: 'unavailable', discoveredBreakpointCount: 0, testedWidthCount: 0, inaccessibleStylesheets: null },
    accessibilityStatus: inspection.semantics && typeof inspection.semantics === 'object'
      ? (inspection.semantics.unnamedControlCount > 0 || inspection.semantics.imagesMissingAlt > 0 ||
          inspection.semantics.h1Count === 0 || !inspection.semantics.viewportMetaPresent)
        ? 'issues_found' : 'no_obvious_issues'
      : 'inconclusive',
    visualReviewStatus: 'model_review_required',
    pageErrors,
    consoleErrors,
    resourceErrors,
    screenshotCaptured,
    screenshotDigest: screenshotCaptured
      ? createHash('sha256').update(screenshot.mediaType + ':' + screenshot.data).digest('hex')
      : null
  };
}


/** Owner-facing launch event for the exact signed build artifact. Never expose an arbitrary external URL. */

export function buildPlayableArtifactEvent(build, requestUrl) {
  const preview = build?.artifactPreview;
  const digest = build?.artifactManifest?.artifactDigest ?? build?.artifactDigest;
  if (preview?.status !== 'available' || typeof preview.url !== 'string' ||
      !/^[a-f0-9]{64}$/.test(digest ?? '')) return null;
  let base, target;
  try { base = new URL(requestUrl); target = new URL(preview.url, base); }
  catch { return null; }
  const segments = target.pathname.split('/');
  const entrypoint = typeof preview.entrypoint === 'string' ? preview.entrypoint : '';
  const servedPath = segments.slice(6).map(part => {
    try { return decodeURIComponent(part); } catch { return ''; }
  }).join('/');
  if (target.username || target.password ||
      target.search || target.hash ||
      segments.length < 8 || segments[1] !== 'v1' || segments[2] !== 'projects' ||
      !segments[3] || segments[4] !== 'artifacts' || segments[5] !== digest ||
      !isSafeArtifactPath(entrypoint) ||
      !/(?:^|\/)index\.html$/i.test(entrypoint) ||
      servedPath !== entrypoint) return null;
  return {
    artifactUrl: target.toString(), artifactDigest: digest,
    entrypoint,
    expiresAt: Number.isSafeInteger(preview.expiresAt) ? preview.expiresAt : null
  };
}

export function buildArtifactStreamEvents(event) {
  if (!event || typeof event.type !== 'string') return [];
  const status = (phase, tone, label, extra = {}) => ({
    name: 'status', data: { phase, tone, label, ...extra }
  });
  switch (event.type) {
    case 'build.plan_ready':
      return [status('build_plan_ready', 'success', 'Byggplan klar · ' + (Array.isArray(event.commands) ? event.commands.length : 0) + ' steg', {
        planDigest: event.planDigest ?? null,
        dependencyInstallMode: event.dependencyInstallMode ?? 'unknown',
        stages: Array.isArray(event.commands) ? event.commands.slice(0, 8) : []
      })];
    case 'build.command_started': {
      const labels = {
        install: 'Installerar paket',
        build: 'Kompilerar projektet',
        standalone_html: 'Kontrollerar spelfilen',
        test: 'Kör projektets tester',
        typecheck: 'Kontrollerar typer'
      };
      return [status('build_stage_started', 'working',
        labels[event.command] ?? 'Kör byggsteg: ' + String(event.command ?? 'unknown'),
        { stage: event.command ?? 'unknown' })];
    }
    case 'build.command_completed': {
      const tone = event.status === 'passed' ? 'success'
        : event.status === 'failed' ? 'error' : 'warning';
      return [status('build_stage_completed', tone,
        event.status === 'passed' ? 'Byggsteg klart: ' + String(event.command ?? 'unknown')
          : event.status === 'failed' ? 'Byggsteg misslyckades: ' + String(event.command ?? 'unknown')
          : 'Byggsteg saknar fullständigt verifieringsunderlag: ' + String(event.command ?? 'unknown'),
        {
          stage: event.command ?? 'unknown',
          stageStatus: event.status ?? 'unknown',
          exitCode: Number.isInteger(event.exitCode) ? event.exitCode : null,
          sourceMutationCount: Number.isSafeInteger(event.sourceMutationCount) ? event.sourceMutationCount : 0
        })];
    }
    case 'build.project_build_reused':
      return [status('project_build_reused', event.status === 'commands_passed' ? 'success' : 'warning',
        event.status === 'commands_passed' ? 'Inget har ändrats sedan förra bygget · återanvänder resultatet'
          : 'Samma misslyckade byggförsök upprepas inte utan en kodändring',
        { workspaceRevision: event.revision ?? null, buildStatus: event.status ?? 'unknown' })];
    case 'build.project_build_limit_reached':
      return [status('project_build_limit_reached', 'error',
        'Inga fler byggen i den här körningen',
        { workspaceRevision: event.revision ?? null, attempts: event.attempts ?? 0 })];
    case 'build.genre_gate_blocked':
      return [status('game_design_blocked', 'warning', 'Spelets design behöver förtydligas innan byggstart',
        { reason: event.reason ?? 'GAME_DESIGN_CONTRACT_REQUIRED', question: event.question ?? null,
          buildStatus: 'not_run', artifactStatus: 'not_captured', gameplayStatus: 'not_run' })];
    case 'build.genre_gate_passed':
      return [status('game_design_ready', 'success', 'Spelriktningen är fastställd · byggkedjan kan starta',
        { genre: event.design?.genre ?? null, semanticConformance: 'not_run' })];
    case 'build.plan_started':
      return [status('build_started', 'working', 'Bygger spelet')];
    case 'build.plan_completed': {
      const passed = event.status === 'commands_passed' && event.workspaceIntegrityStatus === 'verified';
      const tone = passed ? 'success' : event.status === 'failed' ? 'error' : 'warning';
      return [status('build_completed', tone,
        passed ? 'Bygget och testerna gick igenom'
          : event.status === 'failed' ? 'Byggkontrollen misslyckades'
          : 'Bygget kunde inte kontrolleras helt',
        {
          buildStatus: event.status ?? 'unknown',
          workspaceIntegrityStatus: event.workspaceIntegrityStatus ?? 'unknown',
          planDigest: event.planDigest ?? null
        })];
    }
    case 'build.artifact_capture_started':
      return [status('artifact_capture_started', 'working', 'Sparar det byggda spelet')];
    case 'build.artifact_capture_completed':
      return [status('artifact_capture_completed',
        event.status === 'captured' ? 'success' : 'warning',
        event.status === 'captured' ? 'Det byggda spelet är sparat'
          : event.status === 'not_captured' ? 'Bygget gav inga filer att spara'
          : 'Det byggda spelet kunde inte sparas helt',
        { artifactStatus: event.status, artifactDigest: event.artifactDigest ?? null })];
    case 'build.artifact_preview_completed':
      return [status('artifact_preview_completed',
        event.status === 'available' ? 'success' : 'warning',
        event.status === 'available' ? 'Förhandsvisningen är klar'
          : 'Förhandsvisningen kunde inte skapas',
        {
          artifactPreviewStatus: event.status,
          artifactPreviewReason: event.reason ?? null,
          entrypoint: event.entrypoint ?? null,
          filePaths: Array.isArray(event.filePaths) ? event.filePaths.slice(0, 10) : []
        })];
    case 'build.project_build_completed': {
      const complete = event.buildStatus === 'commands_passed' &&
        event.workspaceIntegrityStatus === 'verified' &&
        event.artifactStatus === 'captured' &&
        event.artifactPreviewStatus === 'available' &&
        event.browserStatus === 'inspected' &&
        ['verified', 'not_applicable'].includes(event.assetAuditStatus);
      const tone = complete ? 'success'
        : event.buildStatus === 'failed' || event.browserStatus === 'failed' ? 'error' : 'warning';
      return [status('project_build_completed', tone,
        complete ? 'Spelet är byggt och öppnat i webbläsaren'
          : 'Bygget blev klart men kunde inte kontrolleras helt',
        {
          buildStatus: event.buildStatus ?? 'unknown',
          workspaceIntegrityStatus: event.workspaceIntegrityStatus ?? 'unknown',
          artifactStatus: event.artifactStatus ?? 'unknown',
          artifactPreviewStatus: event.artifactPreviewStatus ?? 'unavailable',
          browserStatus: event.browserStatus ?? 'not_run',
          assetAuditStatus: event.assetAuditStatus ?? 'not_run',
          artifactDigest: event.artifactDigest ?? null
        })];
    }
    case 'repair.context_ready':
      return [status('repair_context_ready', 'working', 'Samlar felinformation för lagning', {
        diagnosticCount: Number.isSafeInteger(event.diagnosticCount) ? event.diagnosticCount : 0,
        workspaceDigest: event.workspaceDigest ?? null,
        workspaceRevision: event.workspaceRevision ?? null,
        sandboxBoundaryStatus: event.sandboxBoundaryStatus ?? 'not_run',
        suggestedInspectPaths: Array.isArray(event.suggestedInspectPaths) ? event.suggestedInspectPaths.slice(0, 8) : []
      })];
    case 'repair.action_decided':
      return [status('repair_action_decided', event.action === 'chat_agent_repair' ? 'working' : 'warning',
        event.action === 'chat_agent_repair' ? 'Felet är hittat · lagar det' : 'Ingen automatisk lagning behövs',
        { action: event.action ?? 'unknown', reason: event.reason ?? null })];
    case 'build.browser_started':
      return [status('browser_started', 'working', 'Öppnar spelet i webbläsaren',
        { artifactDigest: event.artifactDigest ?? null })];
    case 'build.project_asset_audit_completed': {
      const tone = event.status === 'verified' || event.status === 'not_applicable' ? 'success'
        : event.status === 'failed' ? 'error' : 'warning';
      const animationNotObserved = Number.isSafeInteger(event.auditSummary?.animationNotObservedCount)
        ? event.auditSummary.animationNotObservedCount : 0;
      const animationProvenanceMismatch = Number.isSafeInteger(event.auditSummary?.animationProvenanceMismatchCount)
        ? event.auditSummary.animationProvenanceMismatchCount : 0;
      const spriteNotObserved = Number.isSafeInteger(event.auditSummary?.spriteNotObservedCount)
        ? event.auditSummary.spriteNotObservedCount : 0;
      const spriteQualityFailure = Number.isSafeInteger(event.auditSummary?.spriteQualityFailureCount)
        ? event.auditSummary.spriteQualityFailureCount : 0;
      const spriteProvenanceMismatch = Number.isSafeInteger(event.auditSummary?.spriteProvenanceMismatchCount)
        ? event.auditSummary.spriteProvenanceMismatchCount : 0;
      const label = event.status === 'verified' ? 'Grafik och eventuella spritebakgrunder verifierade'
        : event.status === 'failed' ? spriteQualityFailure > 0 ? 'En sprite behöll sin bakgrund eller hade ogiltig beskärning'
          : spriteProvenanceMismatch > 0 ? 'Spritegrafikens hash stämmer inte med projektets asset'
          : 'Viss grafik eller animationsidentitet stämmer inte'
        : event.status === 'not_applicable' ? 'Ingen grafik att kontrollera'
        : spriteNotObserved > 0 ? 'Spritebakgrund och skala kunde inte bekräftas i speltestet'
        : animationProvenanceMismatch > 0 ? 'Animationsgrafikens hash stämmer inte med projektets asset'
        : animationNotObserved > 0 ? 'Animationsbildrutor kunde inte bekräftas i speltestet'
        : 'Grafikkontrollen blev inte klar';
      return [status('project_asset_audit_completed', tone, label, {
        auditStatus: event.status ?? 'unknown',
        checked: Number.isSafeInteger(event.checked) ? event.checked : 0,
        verified: Number.isSafeInteger(event.verified) ? event.verified : 0,
        failed: Number.isSafeInteger(event.failed) ? event.failed : 0,
        animationNotObservedCount: animationNotObserved,
        animationProvenanceMismatchCount: animationProvenanceMismatch,
        spriteNotObservedCount: spriteNotObserved,
        spriteQualityFailureCount: spriteQualityFailure,
        spriteProvenanceMismatchCount: spriteProvenanceMismatch,
        items: Array.isArray(event.items) ? event.items.slice(0, 12) : []
      })];
    }
    case 'build.browser_completed': {
      const tone = event.status === 'inspected' ? 'success'
        : event.status === 'failed' ? 'error' : 'warning';
      const label = event.status === 'inspected' ? 'Kompilerad version renderad · skärmbild och runtime-data insamlade'
        : event.status === 'failed' ? 'Browser Run hittade renderings- eller runtimefel'
        : 'Browser Run kunde inte ge ett säkert inspektionsresultat';
      const events = [status('browser_completed', tone, label, {
        browserStatus: event.status,
        artifactDigest: event.artifactDigest ?? null,
        screenshotCaptured: event.screenshotCaptured === true,
        screenshotDigest: /^[a-f0-9]{64}$/.test(event.screenshotDigest ?? '') ? event.screenshotDigest : null,
        title: event.title ?? null,
        readyState: event.readyState ?? 'unknown',
        canvasCount: Number.isSafeInteger(event.canvasCount) ? event.canvasCount : 0,
        errorCount: Number.isSafeInteger(event.errorCount) ? event.errorCount : 0,
        responsiveStatus: event.responsiveStatus ?? 'inconclusive',
        responsiveCoverage: event.responsiveCoverage ?? { status: 'unavailable' },
        accessibilityStatus: event.accessibilityStatus ?? 'inconclusive',
        visualReviewStatus: event.visualReviewStatus ?? 'model_review_required',
        viewportAudits: Array.isArray(event.viewportAudits) ? event.viewportAudits.slice(0, 9) : [],
        responsiveProbe: event.responsiveProbe ?? null,
        semantics: event.semantics ?? null,
        reason: event.reason ?? null,
        diagnostics: {
          pageErrors: Array.isArray(event.pageErrors) ? event.pageErrors.slice(0, 3) : [],
          consoleErrors: Array.isArray(event.consoleErrors) ? event.consoleErrors.slice(0, 3) : [],
          resourceErrors: Array.isArray(event.resourceErrors) ? event.resourceErrors.slice(0, 3) : [],
          failedImages: Array.isArray(event.failedImages) ? event.failedImages.slice(0, 3) : []
        }
      })];
      const screenshot = event.screenshot;
      if (screenshot?.type === 'browser_screenshot' &&
          ['image/jpeg', 'image/png', 'image/webp'].includes(screenshot.mediaType) &&
          typeof screenshot.data === 'string' && screenshot.data.length > 0 &&
          screenshot.data.length <= 3_000_000 &&
          /^[A-Za-z0-9+/]*={0,2}$/.test(screenshot.data)) {
        events.push({
          name: 'screenshot',
          data: {
            data: screenshot.data,
            mediaType: screenshot.mediaType,
            source: 'compiled_artifact',
            artifactDigest: event.artifactDigest ?? null
          }
        });
      }
      return events;
    }
    default:
      return [];
  }
}

/** Would decideRepairAction start a repair if the sandbox boundary were verified? (No cold start otherwise.) */
