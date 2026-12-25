/**
 * Choose an application control method from observed suitability, not prompt keywords.
 * Pixel desktop interaction is last. Previous success never grants permission.
 */
const METHOD_RANK = Object.freeze({
  native_api: 1,
  script: 2,
  cli: 3,
  mcp: 4,
  accessibility: 5,
  desktop_pixels: 6
});

export function selectApplicationMethod({
  application = null,
  operationRisk = 'read',
  mcpTrusted = false,
  accessibilityAvailable = false,
  desktopAvailable = false,
  previousVerifiedMethod = null
} = {}) {
  const available = new Set(Array.isArray(application?.methods) ? application.methods : []);
  if (application?.available !== true) {
    return Object.freeze({
      method: null,
      status: 'not_run',
      reason: 'APPLICATION_UNAVAILABLE',
      permissionInherited: false
    });
  }
  const candidates = [];
  for (const method of ['native_api', 'script', 'cli', 'mcp', 'accessibility', 'desktop_pixels']) {
    if (method === 'mcp' && !available.has('mcp')) continue;
    if (method === 'accessibility' && !accessibilityAvailable && !available.has('accessibility')) continue;
    if (method === 'desktop_pixels' && !desktopAvailable && !available.has('desktop_pixels')) continue;
    if (['native_api', 'script', 'cli'].includes(method) && !available.has(method) && !(method === 'script' && available.has('cli'))) {
      if (!available.has(method)) continue;
    }
    if (!available.has(method) && method !== 'script') continue;
    if (method === 'script' && !available.has('script') && !available.has('cli')) continue;
    candidates.push(method);
  }
  if (available.has('script') && !candidates.includes('script')) candidates.push('script');
  candidates.sort((left, right) => METHOD_RANK[left] - METHOD_RANK[right]);
  if (previousVerifiedMethod && candidates.includes(previousVerifiedMethod) && previousVerifiedMethod !== 'desktop_pixels') {
    candidates.splice(candidates.indexOf(previousVerifiedMethod), 1);
    candidates.unshift(previousVerifiedMethod);
  }
  const method = candidates[0] ?? null;
  if (!method) {
    return Object.freeze({ method: null, status: 'not_run', reason: 'NO_SUITABLE_METHOD', permissionInherited: false });
  }
  if (method === 'mcp' && mcpTrusted !== true) {
    return Object.freeze({
      method: 'mcp',
      status: 'needs_human',
      reason: 'MCP_UNTRUSTED_PROVIDER',
      permissionInherited: false,
      operationRisk
    });
  }
  if (method === 'desktop_pixels') {
    return Object.freeze({
      method,
      status: 'fallback',
      reason: 'STRUCTURED_METHODS_UNAVAILABLE',
      permissionInherited: false
    });
  }
  return Object.freeze({
    method,
    status: 'selected',
    reason: null,
    permissionInherited: false,
    observability: method === 'script' || method === 'native_api' ? 'structured' : 'partial'
  });
}
