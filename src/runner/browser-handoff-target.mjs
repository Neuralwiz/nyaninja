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
