import { createHash } from 'node:crypto';

/**
 * Select the Live View link for the page that is actually active in Browser Run.
 * A multi-tab session must never silently hand the owner an arbitrary first tab.
 */
function pageIdentity(value) {
  try {
    const url = new URL(String(value ?? ''));
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return url.origin + url.pathname + url.search;
  } catch {
    return null;
  }
}

/**
 * Restrict Live View candidates to the active tab owned by the current Mission.
 * Prefer an exact CDP target ID when the provider exposes one; otherwise use the
 * normalized active page URL. An unknown active page must never fall back to all tabs.
 */
export function filterBrowserLiveViewTargets(targets, activePageUrl, activeTargetId = null) {
  const active = pageIdentity(activePageUrl);
  if (!active || !Array.isArray(targets)) return [];
  return targets.filter(target => {
    if (!target || typeof target !== 'object' ||
        typeof target.pageUrl !== 'string' || pageIdentity(target.pageUrl) !== active ||
        typeof target.url !== 'string' || !target.url.startsWith('https://live.browser.run/')) return false;
    if (typeof activeTargetId === 'string' && typeof target.targetId === 'string') {
      return target.targetId === activeTargetId;
    }
    return true;
  });
}

export function selectBrowserHandoffTarget(targets, activePageUrl) {
  if (!Array.isArray(targets)) return null;
  const candidates = targets.filter(target =>
    target && typeof target === 'object' &&
    typeof target.pageUrl === 'string' &&
    pageIdentity(target.pageUrl) !== null &&
    typeof target.url === 'string' &&
    target.url.startsWith('https://live.browser.run/')
  );
  if (!candidates.length) return null;
  const active = pageIdentity(activePageUrl);
  if (active) {
    const matches = candidates.filter(target => pageIdentity(target.pageUrl) === active);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return null;
  }
  return candidates.length === 1 ? candidates[0] : null;
}


/**
 * Browser Run may lazily create its Live View only after the first browser program.
 * Observe the active tab first, then resolve the matching owner handoff target.
 */
export async function resolveBrowserHandoff({ snapshot, liveView } = {}) {
  if (typeof snapshot !== 'function' || typeof liveView !== 'function') {
    throw new Error('BROWSER_HANDOFF_RESOLVER_INVALID');
  }
  const activeSnapshot = await snapshot();
  const view = await liveView();
  return {
    view,
    target: selectBrowserHandoffTarget(view?.targets, activeSnapshot?.snapshot?.url ?? null)
  };
}

const HANDOFF_ID_PATTERN = /^handoff_[a-f0-9]{32}$/;

export function resolveBrowserHandoffId({ requestedHandoffId, runId, step, toolCallIndex } = {}) {
  if (requestedHandoffId !== undefined && requestedHandoffId !== null) {
    if (typeof requestedHandoffId !== 'string' || !HANDOFF_ID_PATTERN.test(requestedHandoffId)) {
      throw new Error('BROWSER_HANDOFF_ID_INVALID');
    }
    return requestedHandoffId;
  }
  const seed = [String(runId ?? ''), String(step ?? 0), String(toolCallIndex ?? 0)].join(':');
  return 'handoff_' + createHash('sha256').update(seed).digest('hex').slice(0, 32);
}
