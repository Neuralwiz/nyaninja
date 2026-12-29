/**
 * Discover applications from observed computer state, not user-prompt keywords.
 * Missing observation stays not_run. Discovery is not authorization.
 */
import { blenderApplicationCapability } from './application-capability.mjs';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function executableAvailable(observation, name) {
  const tools = Array.isArray(observation?.toolchain) ? observation.toolchain : [];
  return tools.some(tool => tool?.name === name && tool.available === true);
}

export function discoverApplications({ observation = null, mcpServers = [] } = {}) {
  if (!isRecord(observation) && !Array.isArray(observation?.toolchain)) {
    return Object.freeze({
      schema: 'nyaninja/application-discovery/v1',
      status: 'not_run',
      reason: 'COMPUTER_OBSERVATION_MISSING',
      applications: Object.freeze([]),
      authority: 'reference_only'
    });
  }
  const applications = [];
  if (executableAvailable(observation, 'blender') || observation?.blenderAvailable === true ||
      observation?.capabilitySnapshot?.rendering?.blender === true) {
    const blender = blenderApplicationCapability();
    const version = (observation.toolchain ?? []).find(tool => tool?.name === 'blender')?.version
      ?? observation?.capabilitySnapshot?.rendering?.blenderVersion ?? null;
    applications.push(Object.freeze({
      applicationId: 'blender',
      available: true,
      version,
      methods: blender.methods,
      capabilityDigest: blender.digest,
      controlPortsPublic: false,
      preferredMethod: 'script'
    }));
  } else if (Array.isArray(observation?.toolchain)) {
    applications.push(Object.freeze({
      applicationId: 'blender',
      available: false,
      version: null,
      methods: Object.freeze([]),
      capabilityDigest: null,
      controlPortsPublic: false,
      preferredMethod: null
    }));
  }
  if (executableAvailable(observation, 'python3')) {
    applications.push(Object.freeze({
      applicationId: 'python3',
      available: true,
      version: (observation.toolchain ?? []).find(tool => tool?.name === 'python3')?.version ?? null,
      methods: Object.freeze(['cli', 'script']),
      capabilityDigest: null,
      controlPortsPublic: false,
      preferredMethod: 'cli'
    }));
  }
  const libraries = [];
  for (const [name, use, interpreter] of [
    ['numpy', 'array mathematics, linear algebra and field evaluation', 'python3'],
    ['mujoco', 'rigid-body physics simulation', '/opt/mujoco/bin/python']
  ]) {
    const row = Array.isArray(observation?.toolchain) ? observation.toolchain.find(tool => tool?.name === name) : null;
    libraries.push(Object.freeze({
      name,
      status: row ? (row.available === true ? 'available' : 'unavailable') : 'not_run',
      version: row?.available === true && typeof row.version === 'string' ? row.version : null,
      interpreter: row?.available === true ? interpreter : null,
      use
    }));
  }
  const servers = Array.isArray(mcpServers) ? mcpServers.slice(0, 8) : [];
  for (const server of servers) {
    if (!isRecord(server) || typeof server.id !== 'string') continue;
    applications.push(Object.freeze({
      applicationId: 'mcp.' + server.id.slice(0, 32),
      available: server.reachable === true,
      version: typeof server.version === 'string' ? server.version : null,
      methods: Object.freeze(['mcp']),
      capabilityDigest: null,
      controlPortsPublic: false,
      preferredMethod: 'mcp',
      trust: 'untrusted_external'
    }));
  }
  return Object.freeze({
    schema: 'nyaninja/application-discovery/v1',
    status: 'observed',
    reason: null,
    applications: Object.freeze(applications),
    libraries: Object.freeze(libraries),
    environmentDigest: observation?.digest ?? observation?.capabilitySnapshot?.environmentDigest ?? null,
    authority: 'reference_only'
  });
}
