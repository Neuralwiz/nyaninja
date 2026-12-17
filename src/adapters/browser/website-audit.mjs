import { normalizeBrowserNavigationUrl } from './browser-url-policy.mjs';
import { buildWebsiteMap } from './website-intelligence.mjs';

const MAX_PAGES = 8;
const clean = (value, max = 120) => String(value ?? '').replace(/[\u0009-\u000d]/g, ' ').trim().slice(0, max);

export function normalizeWebsiteAuditUrl(value) {
  const normalized = normalizeBrowserNavigationUrl(String(value ?? ''));
  const url = new URL(normalized);
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  return url.href;
}

function isUnsafeAuditRoute(url) {
  let path = url.pathname.toLowerCase();
  try { path = decodeURIComponent(path); } catch {}
  // Conservative exclusions: even GET navigation must not touch routes commonly used for mutations.
  return /(?:^|[\\/._-])(logout|log-out|signout|sign-out|delete|remove|cancel|checkout|payment|pay|deposit|withdraw|cashout|cash-out|place-bet|bet|purchase|order|admin|unsubscribe)(?=$|[\\/._-])/i.test(path);
}

/** Build a bounded, same-origin, read-only navigation plan from observed links only. */
export function buildWebsiteAuditPlan(snapshot = {}, { maxPages = 5, visited = [], allowedOrigin = null } = {}) {
  const limit = Number.isSafeInteger(maxPages) ? Math.min(MAX_PAGES, Math.max(1, maxPages)) : 5;
  const startUrl = normalizeWebsiteAuditUrl(snapshot?.url);
  const origin = typeof allowedOrigin === 'string' ? allowedOrigin : new URL(startUrl).origin;
  const seen = new Set([startUrl, ...(Array.isArray(visited) ? visited : []).map(value => {
    try { return normalizeWebsiteAuditUrl(value); } catch { return ''; }
  }).filter(Boolean)]);
  const websiteMap = snapshot?.websiteMap ?? buildWebsiteMap(snapshot);
  const candidates = [];
  let excluded = 0;
  for (const link of websiteMap?.affordances?.navigation ?? []) {
    if (candidates.length >= limit - 1) break;
    let url;
    try { url = normalizeWebsiteAuditUrl(link.href); } catch { excluded++; continue; }
    if (new URL(url).origin !== origin || isUnsafeAuditRoute(new URL(url)) || seen.has(url)) {
      excluded++;
      continue;
    }
    seen.add(url);
    candidates.push({ url, label: clean(link.label), sourceRef: clean(link.ref, 16) || null });
  }
  return {
    schema: 'nyaninja/website-audit-plan/v1',
    startUrl,
    maxPages: limit,
    candidates,
    excludedLinks: excluded,
    policy: 'same_origin_navigation_only_no_form_submission_no_bets_no_payments_no_account_mutations'
  };
}

export function websiteAuditOriginMatches(snapshot = {}, expectedOrigin) {
  if (typeof expectedOrigin !== 'string' || !expectedOrigin) return false;
  try {
    const url = new URL(snapshot?.url);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === expectedOrigin;
  } catch { return false; }
}

export function summarizeWebsiteAuditPage(snapshot = {}) {
  const map = snapshot?.websiteMap ?? buildWebsiteMap(snapshot);
  return {
    url: normalizeWebsiteAuditUrl(snapshot?.url),
    title: clean(snapshot?.title, 160),
    headings: map.structure.headings.slice(0, 8).map(item => item.text),
    signals: [...map.affordances.signals],
    controls: map.counts.actions,
    fields: map.counts.fields,
    links: map.counts.links,
    blockers: map.counts.blockers,
    sensitiveFields: map.affordances.fields.filter(field => field.sensitive).length,
    hasMainContent: map.structure.headings.length > 0 || map.counts.elements > 0
  };
}
