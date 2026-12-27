export const WRITE_POLICY_SCHEMA = 'nyaninja/write-policy/v1';
export const SENSITIVE_PATHS = Object.freeze([
  String.raw`(^|\/)(?:\.env(?:\.[^/]*)?|\.npmrc|\.pypirc|\.netrc|\.ssh|\.aws|\.azure|\.config\/gcloud|credentials?(?:\.[^/]*)?|secrets?(?:\.[^/]*)?|id_(?:rsa|ed25519)(?:\.(?:pem|key))?|authorized_keys|known_hosts|service[-_]account(?:\.[^/]*)?)(?:\/|$)`,
  String.raw`(^|\/)[^/]+\.(?:pem|key|p12|pfx|p8|jks|keystore)$`,
]);
export const PROTECTED_PATHS = Object.freeze([
  String.raw`^\.github\/workflows(?:\/|$)`,
  String.raw`(^|\/)(?:tests?|__tests__|e2e|playwright)\/`,
  String.raw`(^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$`,
  String.raw`(^|\/)(?:schemas?|contracts?|security|policy)(?:\/|$)`,
  String.raw`(^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$`,
  String.raw`(^|\/)(?:AGENTS\.md|SECURITY\.md)$`,
  ...SENSITIVE_PATHS,
  String.raw`(^|\/)(?:repair-agent|repair-verifier-child|route-segment-evaluator|bubblewrap-executor|ollama-model|change-capsule|closed-loop|runner-bridge|durable-object-store|run-self-repair-proof|verify-self-repair-proof|promote-rollback-self-repair-proof|runtime|agent-loop|journal|adapter-contract|pattern-engine|subninja-bridge|mission-state|tool-registry|revision-store|evidence-ledger|worker-api|chat-runtime|project-preview-http|owner-project-http|capability-projection|direct-chat-dispatch|agent-run-budget|agent-checkpoint-runtime|agent-completion-guards|capability-experience|tool-schema-exposure|deterministic-first-read|mission-fence|creative-compute-contract|creative-compute-doctor|creative-compute-pipeline|creative-laboratory-receipt|creative-snapshot-binding|creative-compute-tools)\.mjs$`,
]);
const PROTECTED = PROTECTED_PATHS.map(pattern => new RegExp(pattern, 'i'));
export function getProtectedPaths() { return [...PROTECTED_PATHS]; }

const SENSITIVE = SENSITIVE_PATHS.map(pattern => new RegExp(pattern, 'i'));

export function normalizeProjectPath(input) {
  if(typeof input!=='string'||!input||input.includes('\0')) throw new Error('WRITE_PATH_INVALID');
  if(input.includes('\\')||input.startsWith('/')||/^[a-zA-Z]:/.test(input)) throw new Error('WRITE_PATH_ABSOLUTE');
  const parts=input.split('/');
  if(parts.some(p=>!p||p==='.'||p==='..')) throw new Error('WRITE_PATH_TRAVERSAL');
  if(parts.some(p=>p.toLowerCase()==='.git')) throw new Error('WRITE_PATH_GIT_METADATA');
  return parts.join('/');
}
function matchesAllowed(file,allowed) {
  return allowed.some(entry=>{
    const prefix=normalizeProjectPath(entry).replace(/\/$/,'');
    return file===prefix||file.startsWith(prefix+'/');
  });
}
export function isSensitiveProjectPath(projectPath) {
  return SENSITIVE.some(pattern => pattern.test(normalizeProjectPath(projectPath)));
}

export function authorizeWrite(filePath,policy={}) {
  if(policy.schema!==WRITE_POLICY_SCHEMA) return {allowed:false,reason:'POLICY_SCHEMA_INVALID'};
  let file;
  try { file=normalizeProjectPath(filePath); } catch(error) { return {allowed:false,reason:error.message}; }
  if(PROTECTED.some(pattern=>pattern.test(file))) return {allowed:false,path:file,reason:'PROTECTED_PATH'};
  if(!Array.isArray(policy.allowedWritePaths)||!policy.allowedWritePaths.length) return {allowed:false,path:file,reason:'WRITE_SCOPE_EMPTY'};
  try {
    return matchesAllowed(file,policy.allowedWritePaths)
      ? {allowed:true,path:file,reason:null}
      : {allowed:false,path:file,reason:'OUTSIDE_ALLOWED_WRITE_PATHS'};
  } catch(error) { return {allowed:false,path:file,reason:error.message}; }
}
// User-owned project workspaces may contain their own tests. The repository/self-repair
// write policy remains stricter; this variant removes only test-path protections while
// retaining sensitive, deployment, lockfile, schema, security and runtime-core boundaries.
// NyaNinja's own runtime-core file names, schemas/policy folders and test paths are
// repository protections; they do not apply to a user's game project.
const PROJECT_WORKSPACE_PROTECTED = [
  String.raw`^\.github(?:\/|$)`,
  String.raw`(^|\/)node_modules(?:\/|$)`,
  String.raw`(^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$`,
  String.raw`(^|\/)(?:wrangler\.(?:toml|jsonc?))$`,
  ...SENSITIVE_PATHS
].map(pattern => new RegExp(pattern, 'i'));
/** Pass as allowedWritePaths to allow every ordinary (non-hidden, non-protected) user project path. */
export const ANY_USER_PROJECT_PATH = '*';

export function authorizeProjectWorkspaceWrite(filePath, policy = {}) {
  if (policy.schema !== WRITE_POLICY_SCHEMA) return { allowed: false, reason: 'POLICY_SCHEMA_INVALID' };
  let file;
  try { file = normalizeProjectPath(filePath); }
  catch (error) { return { allowed: false, reason: error.message }; }
  if (file.split('/').some(part => part.startsWith('.'))) return { allowed: false, path: file, reason: 'HIDDEN_PATH' };
  if (PROJECT_WORKSPACE_PROTECTED.some(pattern => pattern.test(file))) {
    return { allowed: false, path: file, reason: 'PROTECTED_PATH' };
  }
  if (!Array.isArray(policy.allowedWritePaths) || !policy.allowedWritePaths.length) {
    return { allowed: false, path: file, reason: 'WRITE_SCOPE_EMPTY' };
  }
  if (policy.allowedWritePaths.includes(ANY_USER_PROJECT_PATH)) return { allowed: true, path: file, reason: null };
  try {
    return matchesAllowed(file, policy.allowedWritePaths)
      ? { allowed: true, path: file, reason: null }
      : { allowed: false, path: file, reason: 'OUTSIDE_ALLOWED_WRITE_PATHS' };
  } catch (error) { return { allowed: false, path: file, reason: error.message }; }
}

// Isolated Mission-bound Laboratory checkouts may edit ordinary product source
// and ordinary product tests required by the repair. They still cannot touch
// deploy config, secrets, CI, policy, schemas or NyaNinja runtime-core files.
const LABORATORY_CHECKOUT_PROTECTED = [
  String.raw`^\.github(?:\/|$)`,
  String.raw`(^|\/)node_modules(?:\/|$)`,
  String.raw`(^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$`,
  String.raw`(^|\/)(?:wrangler\.(?:toml|jsonc?))$`,
  String.raw`(^|\/)(?:schemas?|contracts?|security|policy)(?:\/|$)`,
  String.raw`(^|\/)(?:AGENTS\.md|SECURITY\.md)$`,
  String.raw`(^|\/)(?:repair-agent|repair-verifier-child|route-segment-evaluator|bubblewrap-executor|ollama-model|change-capsule|closed-loop|runner-bridge|durable-object-store|run-self-repair-proof|verify-self-repair-proof|promote-rollback-self-repair-proof|runtime|agent-loop|journal|adapter-contract|pattern-engine|subninja-bridge|mission-state|tool-registry|revision-store|evidence-ledger|worker-api|chat-runtime|project-preview-http|owner-project-http|capability-projection|direct-chat-dispatch|agent-run-budget|agent-checkpoint-runtime|agent-completion-guards|capability-experience|tool-schema-exposure|deterministic-first-read|mission-fence|creative-compute-contract|creative-compute-doctor|creative-compute-pipeline|creative-laboratory-receipt|creative-snapshot-binding|creative-compute-tools|write-scope)\.mjs$`,
  ...SENSITIVE_PATHS
].map(pattern => new RegExp(pattern, 'i'));

export function authorizeLaboratoryCheckoutWrite(filePath, policy = {}) {
  if (policy.schema !== WRITE_POLICY_SCHEMA) return { allowed: false, reason: 'POLICY_SCHEMA_INVALID' };
  let file;
  try { file = normalizeProjectPath(filePath); }
  catch (error) { return { allowed: false, reason: error.message }; }
  if (file.split('/').some(part => part.startsWith('.'))) return { allowed: false, path: file, reason: 'PROTECTED_PATH' };
  if (LABORATORY_CHECKOUT_PROTECTED.some(pattern => pattern.test(file))) {
    return { allowed: false, path: file, reason: 'PROTECTED_PATH' };
  }
  if (!Array.isArray(policy.allowedWritePaths) || !policy.allowedWritePaths.length) {
    return { allowed: false, path: file, reason: 'WRITE_SCOPE_EMPTY' };
  }
  try {
    return matchesAllowed(file, policy.allowedWritePaths)
      ? { allowed: true, path: file, reason: null }
      : { allowed: false, path: file, reason: 'OUTSIDE_ALLOWED_WRITE_PATHS' };
  } catch (error) { return { allowed: false, path: file, reason: error.message }; }
}

export function authorizeWriteSet(paths,policy={}) {
  if(!Array.isArray(paths)) return {allowed:false,reason:'WRITE_SET_INVALID',denied:[]};
  const decisions=paths.map(p=>authorizeWrite(p,policy)), denied=decisions.filter(x=>!x.allowed);
  return {allowed:!denied.length,reason:denied.length?'WRITE_SET_DENIED':null,denied,authorized:decisions.filter(x=>x.allowed).map(x=>x.path)};
}

const HIGH_RISK_PATH = /(^|\/)(?:\.github\/workflows|security|policy|schemas?|migrations?)(?:\/|$)|(^|\/)(?:wrangler\.(?:toml|jsonc?)|SECURITY\.md)$/i;
const CRITICAL_PATH = /(^|\/)(?:security|policy)(?:\/|$)|(^|\/)(?:repair-agent|repair-verifier-child|route-segment-evaluator|bubblewrap-executor|change-capsule|journal|adapter-contract|evidence-ledger|runner-bridge|durable-object-store|worker-api|chat-runtime|project-preview-http|owner-project-http)\.mjs$/i;
const HIGH_RISK_CAPABILITIES = new Set(['network', 'external-api', 'secrets', 'database-write', 'deployment', 'destructive']);
const CRITICAL_CAPABILITIES = new Set(['physical-control', 'signing-key', 'trust-core', 'security-policy']);
const HIGH_RISK_EFFECTS = new Set(['external-side-effect', 'schema-change', 'permission-change', 'persistent-data-change']);
const CRITICAL_EFFECTS = new Set(['physical-actuation', 'key-custody-change', 'safety-boundary-change']);

/**
 * Conservative routing hint only. This does not authorize promotion: callers
 * must independently inspect the actual diff and require signed approval.
 */
export function classifyChangeRisk({ paths, capabilities, effects, diffSha256, evidenceComplete = false } = {}) {
  if (evidenceComplete !== true || !/^[a-f0-9]{64}$/.test(diffSha256 ?? '') ||
      !Array.isArray(paths) || paths.length === 0 ||
      !Array.isArray(capabilities) || !Array.isArray(effects) ||
      [...paths, ...capabilities, ...effects].some(value => typeof value !== 'string' || !value.trim())) {
    return Object.freeze({ riskClass: 'R3', requiresHumanApproval: true, requiredApprovals: 2, reason: 'RISK_INPUT_INVALID_OR_INCOMPLETE' });
  }
  let normalized;
  try { normalized = [...new Set(paths.map(normalizeProjectPath))]; }
  catch { return Object.freeze({ riskClass: 'R3', requiresHumanApproval: true, requiredApprovals: 2, reason: 'RISK_PATH_INVALID' }); }
  const capSet = new Set(capabilities);
  const effectSet = new Set(effects);
  if (normalized.some(path => CRITICAL_PATH.test(path)) ||
      [...capSet].some(value => CRITICAL_CAPABILITIES.has(value)) ||
      [...effectSet].some(value => CRITICAL_EFFECTS.has(value))) {
    return Object.freeze({ riskClass: 'R3', requiresHumanApproval: true, requiredApprovals: 2, reason: 'TRUST_OR_SAFETY_BOUNDARY' });
  }
  if (normalized.some(path => HIGH_RISK_PATH.test(path)) ||
      [...capSet].some(value => HIGH_RISK_CAPABILITIES.has(value)) ||
      [...effectSet].some(value => HIGH_RISK_EFFECTS.has(value))) {
    return Object.freeze({ riskClass: 'R2', requiresHumanApproval: true, requiredApprovals: 1, reason: 'PRIVILEGED_OR_EXTERNAL_EFFECT' });
  }
  if (normalized.length > 1) {
    return Object.freeze({ riskClass: 'R1', requiresHumanApproval: false, requiredApprovals: 0, reason: 'MULTI_FILE_CHANGE' });
  }
  return Object.freeze({ riskClass: 'R0', requiresHumanApproval: false, requiredApprovals: 0, reason: 'SINGLE_FILE_LOCAL_CHANGE' });
}
