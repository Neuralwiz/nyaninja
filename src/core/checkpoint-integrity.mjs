import {createHash} from 'node:crypto';

export const AGENT_CHECKPOINT_ENVELOPE_SCHEMA='nyaninja/agent-checkpoint-envelope/v1';
const MAX_CHECKPOINT_BYTES=4*1024*1024;
const MAX_DEPTH=32;

function canonical(value,depth=0,seen=new WeakSet()) {
 if(depth>MAX_DEPTH)throw new Error('AGENT_CHECKPOINT_DEPTH_EXCEEDED');
 if(value===null)return 'null';
 if(typeof value==='string'||typeof value==='boolean')return JSON.stringify(value);
 if(typeof value==='number') {
  if(!Number.isFinite(value))throw new Error('AGENT_CHECKPOINT_VALUE_NOT_JSON_SAFE');
  return JSON.stringify(value);
 }
 if(typeof value!=='object')throw new Error('AGENT_CHECKPOINT_VALUE_NOT_JSON_SAFE');
 if(seen.has(value))throw new Error('AGENT_CHECKPOINT_CIRCULAR_VALUE');
 seen.add(value);
 let result;
 if(Array.isArray(value)) {
  for(let i=0;i<value.length;i++)if(!Object.hasOwn(value,i))throw new Error('AGENT_CHECKPOINT_SPARSE_ARRAY');
  result='['+value.map(item=>canonical(item,depth+1,seen)).join(',')+']';
 } else {
  const prototype=Object.getPrototypeOf(value);
  if(prototype!==Object.prototype&&prototype!==null)throw new Error('AGENT_CHECKPOINT_NON_PLAIN_OBJECT');
  const keys=Object.keys(value).sort();
  for(const key of keys)if(value[key]===undefined)throw new Error('AGENT_CHECKPOINT_UNDEFINED_VALUE');
  result='{'+keys.map(key=>JSON.stringify(key)+':'+canonical(value[key],depth+1,seen)).join(',')+'}';
 }
 seen.delete(value);
 return result;
}

function checkpointDigest(checkpoint) {
 const serialized=canonical(checkpoint);
 if(Buffer.byteLength(serialized,'utf8')>MAX_CHECKPOINT_BYTES)throw new Error('AGENT_CHECKPOINT_VALUE_TOO_LARGE');
 return createHash('sha256').update(AGENT_CHECKPOINT_ENVELOPE_SCHEMA+'\n'+serialized).digest('hex');
}

/**
 * Wrap a data-only checkpoint in a deterministic integrity envelope.
 * The envelope is corruption/tamper detection, not an authorization signature.
 */
export function sealAgentCheckpoint(checkpoint) {
 if(!checkpoint||typeof checkpoint!=='object'||Array.isArray(checkpoint))throw new Error('AGENT_CHECKPOINT_VALUE_INVALID');
 const copy=structuredClone(checkpoint);
 return Object.freeze({
  schema:AGENT_CHECKPOINT_ENVELOPE_SCHEMA,
  digest:checkpointDigest(copy),
  checkpoint:copy
 });
}

/** Verify integrity and bind a checkpoint to the requested run before it is restored. */
export function verifyAgentCheckpoint(envelope,{
 runId=null,goalDigest=null,minimumSequenceExclusive=0
}={}) {
 if(!envelope||typeof envelope!=='object'||Array.isArray(envelope))return {ok:false,reason:'ENVELOPE_INVALID'};
 if(envelope.schema!==AGENT_CHECKPOINT_ENVELOPE_SCHEMA)return {ok:false,reason:'ENVELOPE_SCHEMA_INVALID'};
 if(Object.keys(envelope).sort().join(',')!=='checkpoint,digest,schema')return {ok:false,reason:'ENVELOPE_FIELDS_INVALID'};
 if(typeof envelope.digest!=='string'||!/^[a-f0-9]{64}$/.test(envelope.digest))return {ok:false,reason:'DIGEST_INVALID'};
 const checkpoint=envelope.checkpoint;
 if(!checkpoint||typeof checkpoint!=='object'||Array.isArray(checkpoint))return {ok:false,reason:'CHECKPOINT_INVALID'};
 let actual;
 try { actual=checkpointDigest(checkpoint); }
 catch(error) { return {ok:false,reason:error?.message||'CHECKPOINT_NOT_CANONICAL'}; }
 if(actual!==envelope.digest)return {ok:false,reason:'DIGEST_MISMATCH'};
 if(typeof checkpoint.runId!=='string'||!checkpoint.runId)return {ok:false,reason:'RUN_ID_INVALID'};
 if(runId!==null&&checkpoint.runId!==runId)return {ok:false,reason:'RUN_ID_MISMATCH'};
 if(typeof checkpoint.goalDigest!=='string'||!/^[a-f0-9]{64}$/.test(checkpoint.goalDigest))return {ok:false,reason:'GOAL_DIGEST_INVALID'};
 if(goalDigest!==null&&checkpoint.goalDigest!==goalDigest)return {ok:false,reason:'GOAL_DIGEST_MISMATCH'};
 if(!Number.isSafeInteger(checkpoint.sequence)||checkpoint.sequence<1)return {ok:false,reason:'SEQUENCE_INVALID'};
 if(!Number.isSafeInteger(minimumSequenceExclusive)||minimumSequenceExclusive<0)return {ok:false,reason:'SEQUENCE_FLOOR_INVALID'};
 if(checkpoint.sequence<=minimumSequenceExclusive)return {ok:false,reason:'SEQUENCE_ROLLBACK'};
 return {ok:true,digest:actual,sequence:checkpoint.sequence,checkpoint:structuredClone(checkpoint)};
}
