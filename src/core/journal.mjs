import { createHash } from 'node:crypto';
export const JOURNAL_SCHEMA='nyaninja/run-journal/v1';
const sha256=value=>createHash('sha256').update(value).digest('hex');
export function canonicalJson(value) {
 if(Array.isArray(value)) return '['+value.map(canonicalJson).join(',')+']';
 if(value&&typeof value==='object') return '{'+Object.keys(value).filter(k=>value[k]!==undefined).sort().map(k=>JSON.stringify(k)+':'+canonicalJson(value[k])).join(',')+'}';
 return JSON.stringify(value??null);
}
function normalizeCausal(value, priorEntries) {
 if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('JOURNAL_CAUSAL_INVALID');
 const allowed = new Set(['caused_by','resumes','supersedes','contradicts']);
 if (typeof value.parentReceiptId !== 'string' || !priorEntries.some(entry => entry.id === value.parentReceiptId) ||
     !allowed.has(value.relation) || typeof value.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(value.fingerprint) ||
     typeof value.strategyId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(value.strategyId) ||
     typeof value.decision !== 'string' || !/^[A-Z_]{1,48}$/.test(value.decision)) throw new Error('JOURNAL_CAUSAL_INVALID');
 return { parentReceiptId: value.parentReceiptId, relation: value.relation, fingerprint: value.fingerprint, strategyId: value.strategyId, decision: value.decision };
}
function assertSignedEvidenceBounded(value, max = 8000, depth = 0, inArray = false, seen = new WeakSet()) {
 if(typeof value==='string') { if(value.length> (inArray?Math.min(max,1200):max)) throw new Error('JOURNAL_SIGNED_PAYLOAD_WOULD_TRUNCATE'); return; }
 if(value===null||typeof value==='number'||typeof value==='boolean'||value===undefined) return;
 if(depth>5) throw new Error('JOURNAL_SIGNED_PAYLOAD_WOULD_TRUNCATE');
 if(typeof value==='object') {
  if(seen.has(value)) throw new Error('JOURNAL_SIGNED_PAYLOAD_WOULD_TRUNCATE'); seen.add(value);
  if(Array.isArray(value)) {
   if(value.length>40) throw new Error('JOURNAL_SIGNED_PAYLOAD_WOULD_TRUNCATE');
   for(const item of value) assertSignedEvidenceBounded(item,Math.min(max,1200),depth+1,true,seen);
  } else {
   const entries=Object.entries(value);
   if(entries.length>40) throw new Error('JOURNAL_SIGNED_PAYLOAD_WOULD_TRUNCATE');
   for(const [key,item] of entries) { if(key.length>max) throw new Error('JOURNAL_SIGNED_PAYLOAD_WOULD_TRUNCATE'); assertSignedEvidenceBounded(item,max,depth+1,false,seen); }
  }
 }
}
export function boundedPayload(value,max=8000,depth=0,seen=new WeakSet()) {
 if(typeof value==='string') return value.length>max?value.slice(0,max)+'…':value;
 if(value===null||typeof value==='number'||typeof value==='boolean') return value;
 if(value===undefined) return null;
 if(depth>5) return '[depth-limit]';
 if(typeof value==='object') {
  if(seen.has(value)) return '[circular]'; seen.add(value);
  // Only ancestors are circular; a value shared by siblings is kept.
  let out;
  if(Array.isArray(value)) out=value.slice(0,40).map(x=>boundedPayload(x,Math.min(max,1200),depth+1,seen));
  else { out={}; for(const [k,v] of Object.entries(value).slice(0,40)) out[k]=boundedPayload(v,max,depth+1,seen); }
  seen.delete(value); return out;
 }
 return String(value);
}
export function memoryJournalStore() {
 const rows=new Map();
 return {
  async append(key,value) { if(rows.has(key)) throw new Error('JOURNAL_APPEND_ONLY'); rows.set(key,structuredClone(value)); },
  async list(prefix) { return [...rows.entries()].filter(([k])=>k.startsWith(prefix)).sort(([a],[b])=>a.localeCompare(b)).map(([,v])=>structuredClone(v)); }
 };
}
/** Append-only SHA-256 chain. Storage must provide atomic append-if-absent. */
export class RunJournal {
 constructor({runId,store=memoryJournalStore(),now=()=>new Date(),projectId=null,missionId=null,attemptId=null}) {
  if(!runId) throw new Error('JOURNAL_RUN_ID_REQUIRED');
  for(const [name,value,max] of [['projectId',projectId,120],['missionId',missionId,128],['attemptId',attemptId,160]]) {
   if(value!==null&&(typeof value!=='string'||!value.trim()||value.length>max)) throw new Error('JOURNAL_'+name.toUpperCase()+'_INVALID');
  }
  this.runId=runId; this.projectId=projectId; this.missionId=missionId; this.attemptId=attemptId;
  this.store=store; this.now=now; this.entries=[]; this.tip='GENESIS'; this.tail=Promise.resolve();
 }
 append(entry) { const pending=this.tail.then(()=>this.#append(entry)); this.tail=pending.catch(()=>{}); return pending; }
 async #append(entry) {
  if(entry?.contractDigest!==undefined&&(typeof entry.contractDigest!=='string'||!/^[a-f0-9]{64}$/.test(entry.contractDigest))) throw new Error('JOURNAL_TOOL_CONTRACT_DIGEST_INVALID');
  if(entry?.kind==='evidence' && entry?.output?.signature) { assertSignedEvidenceBounded(entry.input); assertSignedEvidenceBounded(entry.output); }
  // Multiple Worker instances can hydrate the same run concurrently. The DO store's
  // append-if-absent is the cross-instance serialization point; on contention, hydrate
  // the winner's receipt and retry from its new tip rather than corrupting the chain.
  for(let attempt=0;attempt<8;attempt++) {
   if(this.entries.length>=2000) throw new Error('JOURNAL_FULL');
   const seq=this.entries.length+1;
   const body={
    id:'r'+seq,seq,runId:this.runId,
    ...(this.projectId?{projectId:this.projectId}:{}),...(this.missionId?{missionId:this.missionId}:{}),
    ...(this.attemptId?{attemptId:this.attemptId}:{}),kind:String(entry.kind||'event').slice(0,40),
    name:String(entry.name||'unknown').slice(0,120),status:String(entry.status||'not_run').slice(0,40),
    ...(entry.causal ? { causal: normalizeCausal(entry.causal, this.entries) } : {}),
    ...(entry.contractDigest!==undefined?{contractDigest:entry.contractDigest}:{}),
    input:boundedPayload(entry.input??null),output:boundedPayload(entry.output??null),
    startedAt:entry.startedAt||this.now().toISOString(),finishedAt:entry.finishedAt||this.now().toISOString(),previousHash:this.tip
   };
   const hash=sha256(this.tip+':'+canonicalJson(body)),receipt=Object.freeze({...body,hash});
   const key='run:'+this.runId+':'+String(seq).padStart(6,'0');
   try {
    await this.store.append(key,receipt);
    this.entries.push(receipt); this.tip=hash; return receipt;
   } catch(error) {
    const originalError=error;
    try { await this.hydrate(); }
    catch { throw originalError; }
    const committed=this.entries[seq-1];
    if(committed?.hash===hash) return committed;
    if(this.entries.length>=seq) continue;
    throw originalError;
   }
  }
  throw new Error('JOURNAL_APPEND_CONTENTION');
 }
 async hydrate() {
  const entries=await this.store.list('run:'+this.runId+':');
  if(entries.length>2000) throw new Error('JOURNAL_FULL');
  let previousHash='GENESIS';
  for(let i=0;i<entries.length;i++) {
   const {hash,...body}=entries[i];
   if((body.contractDigest!==undefined&&(typeof body.contractDigest!=='string'||!/^[a-f0-9]{64}$/.test(body.contractDigest)))||body.seq!==i+1||body.id!=='r'+(i+1)||body.previousHash!==previousHash||sha256(previousHash+':'+canonicalJson(body))!==hash) throw new Error('JOURNAL_CORRUPT');
   previousHash=hash;
  }
  this.entries=entries.map(x=>Object.freeze(x)); this.tip=previousHash; return this;
 }
 async verify() {
  let previousHash='GENESIS';
  for(let i=0;i<this.entries.length;i++) {
   const {hash,...body}=this.entries[i];
   if((body.contractDigest!==undefined&&(typeof body.contractDigest!=='string'||!/^[a-f0-9]{64}$/.test(body.contractDigest)))||body.seq!==i+1||body.id!=='r'+(i+1)||body.previousHash!==previousHash||sha256(previousHash+':'+canonicalJson(body))!==hash) return false;
   previousHash=hash;
  }
  return true;
 }
}
