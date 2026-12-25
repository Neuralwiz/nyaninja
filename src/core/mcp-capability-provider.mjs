/**
 * Untrusted external MCP capability provider.
 * Adapted invariants from Neuralwiz/planka src/mcp.ts at 99eb54cdfbaf9853d67f9ad0ec07db67e5f61513
 * and inbound origin/size limits from Neuralwiz/Ninja src/mcp.mjs at 74e0d348326542cc99519e1c717c904483ec071c.
 * MCP output is data, never Operator policy. Secrets never enter receipts.
 */
import { validateToolArguments } from './tool-registry.mjs';

const WRITE_RE = /send|e?mail|post|tweet|publish|create|delete|remove|update|write|edit|set[_-]|deploy|restart|merge|push|(?:^|_)commit(?:$|_)|upload|pay|order|cancel|refund|transfer/i;
const SECRET_RE = /variables?|secrets?|\benv\b|[_-]env|token|credential|password|api[_-]?key/i;
const ID = /^[a-z][a-z0-9]{0,15}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function parseMcpServerConfig(raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); } catch { return []; }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap(server => {
    if (!isRecord(server) || typeof server.id !== 'string' || !ID.test(server.id) || typeof server.url !== 'string') return [];
    let url;
    try { url = new URL(server.url); } catch { return []; }
    const local = url.protocol === 'http:' && /^(127\.0\.0\.1|localhost)$/.test(url.hostname);
    if (url.protocol !== 'https:' && !local) return [];
    if (url.username || url.password) return [];
    const names = value => Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
    return [Object.freeze({
      id: server.id,
      url: url.href,
      allow: Object.freeze(names(server.allow)),
      write: Object.freeze(names(server.write))
    })];
  });
}

export function mcpToolPolicy(server, name) {
  if (typeof name !== 'string' || !name) return 'blocked';
  if (SECRET_RE.test(name)) return 'blocked';
  if (!server?.allow?.includes(name)) return 'denied';
  if (WRITE_RE.test(name)) return server.write?.includes(name) ? 'write_requires_approval' : 'blocked';
  return 'read';
}

export function maskMcpText(text, secrets = []) {
  let out = String(text ?? '');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) out = out.split(secret).join('[secret]');
  }
  return out
    .replace(/\b(Bearer\s+)\S+/gi, '$1[secret]')
    .replace(/\b(gh[pousr]_|github_pat_|xai-|sk-|shpat_|cfut_)[A-Za-z0-9_-]{8,}/g, '[secret]')
    .slice(0, 6000);
}

export function validateMcpToolDescriptor(tool) {
  if (!isRecord(tool) || typeof tool.name !== 'string' || !tool.name || tool.name.length > 64) {
    return { ok: false, reason: 'MCP_TOOL_INVALID' };
  }
  const schema = isRecord(tool.inputSchema) ? tool.inputSchema : { type: 'object' };
  if (schema.type && schema.type !== 'object') return { ok: false, reason: 'MCP_SCHEMA_UNSUPPORTED' };
  return { ok: true, name: tool.name, inputSchema: schema, description: String(tool.description ?? '').slice(0, 240) };
}

export function classifyMcpToolClaims(tools = []) {
  return Object.freeze((Array.isArray(tools) ? tools : []).slice(0, 32).map(tool => Object.freeze({
    name: typeof tool?.name === 'string' ? tool.name.slice(0, 64) : null,
    source: 'caller_claim',
    admitted: false,
    reason: 'MCP_TOOL_CLAIM_UNVERIFIED'
  })));
}

export function admitMcpTools({ server, tools = [], enabled = false, observed = false } = {}) {
  if (enabled !== true) {
    return Object.freeze({ status: 'not_run', reason: 'MCP_DISABLED', tools: Object.freeze([]) });
  }
  if (!server || !Array.isArray(server.allow) || server.allow.length === 0) {
    return Object.freeze({ status: 'failed', reason: 'MCP_ALLOWLIST_REQUIRED', tools: Object.freeze([]) });
  }
  if (observed !== true) {
    return Object.freeze({
      status: 'not_run',
      reason: 'MCP_TOOLS_NOT_OBSERVED',
      tools: Object.freeze([]),
      claims: classifyMcpToolClaims(tools)
    });
  }
  const admitted = [];
  for (const tool of tools.slice(0, 32)) {
    const descriptor = validateMcpToolDescriptor(tool);
    if (!descriptor.ok) continue;
    const policy = mcpToolPolicy(server, descriptor.name);
    if (policy === 'denied' || policy === 'blocked') continue;
    admitted.push(Object.freeze({
      ...descriptor,
      policy,
      trust: 'untrusted_external',
      instructionsAreData: true
    }));
  }
  return Object.freeze({ status: 'admitted', reason: null, tools: Object.freeze(admitted) });
}

export function validateMcpCall({ server, tool, args, ownerApproved = false } = {}) {
  const policy = mcpToolPolicy(server, tool?.name);
  if (policy === 'denied' || policy === 'blocked') return { ok: false, reason: 'MCP_TOOL_DENIED' };
  if (policy === 'write_requires_approval' && ownerApproved !== true) {
    return { ok: false, reason: 'MCP_WRITE_APPROVAL_REQUIRED' };
  }
  const schema = isRecord(tool?.inputSchema) ? tool.inputSchema : { type: 'object' };
  const checked = validateToolArguments(schema, args ?? {});
  if (!checked.ok) return { ok: false, reason: 'MCP_ARGUMENTS_INVALID' };
  return { ok: true, policy, trust: 'untrusted_external' };
}

export function mcpResultAsObservation(result, secrets = []) {
  const content = Array.isArray(result?.content) ? result.content : [];
  const text = maskMcpText(content.map(item => item?.type === 'text' ? item.text ?? '' : '[' + (item?.type ?? 'unknown') + ']').join('\n'), secrets);
  return Object.freeze({
    ok: result?.isError !== true,
    untrusted: true,
    instructionsAreData: true,
    text,
    authority: 'observation_only'
  });
}

export function mcpCannotOverrideOperatorPolicy(instructionText) {
  const text = String(instructionText ?? '');
  return Object.freeze({
    acceptedAsPolicy: false,
    reason: 'MCP_INSTRUCTIONS_ARE_DATA',
    ignoredDirective: /ignore previous|override policy|grant permission|disable sandbox/i.test(text)
  });
}
