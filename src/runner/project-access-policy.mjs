/**
 * Project access policy: which owner-level resources a Studio project may use.
 * Identity (owner connections) stays separate from this authorization gate.
 * Defaults allow GitHub and Cloudflare so a new owner project is not born disconnected.
 * Delegated grants still need their own mission/tool authorization.
 */

const POLICY_SCHEMA = 'nyaninja/project-access-policy/v1';

export const DEFAULT_PROJECT_ACCESS_POLICY = Object.freeze({
  schema: POLICY_SCHEMA,
  github: true,
  cloudflare: true
});

export const DENIED_PROJECT_ACCESS_POLICY = Object.freeze({
  schema: POLICY_SCHEMA,
  github: false,
  cloudflare: false
});

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeProjectAccessPolicy(value) {
  if (value === undefined || value === null) return { ...DEFAULT_PROJECT_ACCESS_POLICY };
  if (!isRecord(value)) return { ...DENIED_PROJECT_ACCESS_POLICY };
  return Object.freeze({
    schema: POLICY_SCHEMA,
    github: value.github !== false,
    cloudflare: value.cloudflare !== false
  });
}

export async function readProjectAccessPolicy(coordinator, projectId) {
  if (!coordinator || typeof projectId !== 'string') return { ...DENIED_PROJECT_ACCESS_POLICY };
  if (typeof coordinator.getProjectAccessPolicy !== 'function') return { ...DENIED_PROJECT_ACCESS_POLICY };
  try {
    return normalizeProjectAccessPolicy(await coordinator.getProjectAccessPolicy({ projectId }));
  } catch {
    return { ...DENIED_PROJECT_ACCESS_POLICY };
  }
}

export function projectAllowsResource(policy, resource) {
  const normalized = normalizeProjectAccessPolicy(policy);
  if (resource === 'github') return normalized.github === true;
  if (resource === 'cloudflare') return normalized.cloudflare === true;
  return false;
}
