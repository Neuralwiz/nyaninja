import { createHash } from 'node:crypto';
export const RECEIPT_SCHEMA='nyaninja/verification-receipt/v1';
const SHA256=/^[a-f0-9]{64}$/;
const STATES=new Set(['passed','failed','not_run','blocked','needs_human']);
const sha256=value=>createHash('sha256').update(value).digest('hex');
function canonical(value) {
  if(Array.isArray(value)) return '['+value.map(canonical).join(',')+']';
  if(value&&typeof value==='object') return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
  return JSON.stringify(value);
}
function normalizeCheck(check,index) {
  return {
    id:String(check?.id||'check-'+(index+1)).slice(0,120),
    kind:['test','build','runtime','browser','security','other'].includes(check?.kind)?check.kind:'other',
    status:STATES.has(check?.status)?check.status:'not_run',
    executed:check?.executed===true,
    argv:Array.isArray(check?.argv)&&check.argv.every(x=>typeof x==='string')?check.argv:[],
    exitCode:Number.isInteger(check?.exitCode)?check.exitCode:null,
    startedAt:typeof check?.startedAt==='string'?check.startedAt:null,
    finishedAt:typeof check?.finishedAt==='string'?check.finishedAt:null,
    evidence:Array.isArray(check?.evidence)?check.evidence.filter(x=>typeof x==='string').slice(0,20):[]
  };
}
/** A check cannot pass without explicit execution and exit code zero. */
export function createVerificationReceipt(input={}) {
  const sourceSha256=SHA256.test(input.sourceSha256||'')?input.sourceSha256:null;
  const candidateSha256=SHA256.test(input.candidateSha256||'')?input.candidateSha256:null;
  const checks=Array.isArray(input.checks)?input.checks.map(normalizeCheck):[];
  for(const check of checks) if(!check.executed||check.exitCode!==0) if(check.status==='passed') check.status='not_run';
  const receipt={
    schema:RECEIPT_SCHEMA,createdAt:typeof input.createdAt==='string'?input.createdAt:new Date().toISOString(),
    repository:typeof input.repository==='string'?input.repository:null,
    baselineCommit:typeof input.baselineCommit==='string'?input.baselineCommit:null,
    candidateCommit:typeof input.candidateCommit==='string'?input.candidateCommit:null,
    sourceSha256,candidateSha256,checks,overall:'not_run'
  };
  if(sourceSha256&&candidateSha256&&checks.length&&checks.every(c=>c.status==='passed'&&c.executed&&c.exitCode===0)) receipt.overall='passed';
  else if(checks.some(c=>c.status==='failed')) receipt.overall='failed';
  else if(checks.some(c=>c.status==='blocked')) receipt.overall='blocked';
  else if(checks.some(c=>c.status==='needs_human')) receipt.overall='needs_human';
  receipt.receiptSha256=sha256(canonical(receipt));
  return receipt;
}
export function verifyReceipt(receipt) {
  if(receipt?.schema!==RECEIPT_SCHEMA||!SHA256.test(receipt.receiptSha256||'')) return false;
  const {receiptSha256,...payload}=receipt;
  return sha256(canonical(payload))===receiptSha256;
}
