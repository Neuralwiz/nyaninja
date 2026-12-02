import { createHash } from 'node:crypto';
export const JOURNAL_SCHEMA='nyaninja/run-journal/v1';
const sha256=value=>createHash('sha256').update(value).digest('hex');
export function canonicalJson(value) {
 if(Array.isArray(value)) return '['+value.map(canonicalJson).join(',')+']';
 if(value&&typeof value==='object') return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonicalJson(value[k])).join(',')+'}';
 return JSON.stringify(value??null);
}
export function boundedPayload(value,max=8000,depth=0,seen=new WeakSet()) {
 if(typeof value==='string') return value.length>max?value.slice(0,max)+'…':value;
 if(value===null||typeof value==='number'||typeof value==='boolean') return value;
 if(value===undefined) return null;
 if(depth>5) return '[depth-limit]';
 if(typeof value==='object') {
  if(seen.has(value)) return '[circular]'; seen.add(value);
  if(Array.isArray(value)) return value.slice(0,40).map(x=>boundedPayload(x,Math.min(max,1200),depth+1,seen));
  const out={}; for(const [k,v] of Object.entries(value).slice(0,40)) out[k]=boundedPayload(v,max,depth+1,seen); return out;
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
 constructor({runId,store=memoryJournalStore(),now=()=>new Date()}) {
  if(!runId) throw new Error('JOURNAL_RUN_ID_REQUIRED');
  this.runId=runId; this.store=store; this.now=now; this.entries=[]; this.tip='GENESIS'; this.tail=Promise.resolve();
 }
 append(entry) { const pending=this.tail.then(()=>this.#append(entry)); this.tail=pending.catch(()=>{}); return pending; }
 async #append(entry) {
  if(this.entries.length>=2000) throw new Error('JOURNAL_FULL');
  const seq=this.entries.length+1;
  const body={
   id:'r'+seq,seq,runId:this.runId,kind:String(entry.kind||'event').slice(0,40),
   name:String(entry.name||'unknown').slice(0,120),status:String(entry.status||'not_run').slice(0,40),
   input:boundedPayload(entry.input??null),output:boundedPayload(entry.output??null),
   startedAt:entry.startedAt||this.now().toISOString(),finishedAt:entry.finishedAt||this.now().toISOString(),previousHash:this.tip
  };
  const hash=sha256(this.tip+':'+canonicalJson(body)),receipt=Object.freeze({...body,hash});
  await this.store.append('run:'+this.runId+':'+String(seq).padStart(6,'0'),receipt);
  this.entries.push(receipt); this.tip=hash; return receipt;
 }
 async hydrate() {
  const entries=await this.store.list('run:'+this.runId+':'); let previousHash='GENESIS';
  for(let i=0;i<entries.length;i++) {
   const {hash,...body}=entries[i];
   if(body.seq!==i+1||body.id!=='r'+(i+1)||body.previousHash!==previousHash||sha256(previousHash+':'+canonicalJson(body))!==hash) throw new Error('JOURNAL_CORRUPT');
   previousHash=hash;
  }
  this.entries=entries.map(x=>Object.freeze(x)); this.tip=previousHash; return this;
 }
 async verify() {
  let previousHash='GENESIS';
  for(let i=0;i<this.entries.length;i++) {
   const {hash,...body}=this.entries[i];
   if(body.seq!==i+1||body.id!=='r'+(i+1)||body.previousHash!==previousHash||sha256(previousHash+':'+canonicalJson(body))!==hash) return false;
   previousHash=hash;
  }
  return true;
 }
}
