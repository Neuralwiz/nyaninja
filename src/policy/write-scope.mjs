export const WRITE_POLICY_SCHEMA = 'nyaninja/write-policy/v1';
const PROTECTED = [
  /^\.github\/workflows(?:\/|$)/i,
  /(^|\/)(?:tests?|__tests__|e2e|playwright)\//i,
  /(^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/i,
  /(^|\/)(?:schemas?|contracts?|security|policy)(?:\/|$)/i,
  /(^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/i,
  /(^|\/)(?:AGENTS\.md|SECURITY\.md)$/i,
  /(^|\/)(?:repair-agent|repair-verifier-child|route-segment-evaluator|bubblewrap-executor|ollama-model|change-capsule|closed-loop|runner-bridge|durable-object-store|run-self-repair-proof|verify-self-repair-proof|promote-rollback-self-repair-proof|runtime|agent-loop|journal|pattern-engine|subninja-bridge|mission-state|tool-registry|revision-store|evidence-ledger|worker-api)\.mjs$/i
];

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
export function authorizeWriteSet(paths,policy={}) {
  if(!Array.isArray(paths)) return {allowed:false,reason:'WRITE_SET_INVALID',denied:[]};
  const decisions=paths.map(p=>authorizeWrite(p,policy)), denied=decisions.filter(x=>!x.allowed);
  return {allowed:!denied.length,reason:denied.length?'WRITE_SET_DENIED':null,denied,authorized:decisions.filter(x=>x.allowed).map(x=>x.path)};
}
