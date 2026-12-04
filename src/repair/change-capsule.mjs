import { createHash } from 'node:crypto';

export const CHANGE_CAPSULE_SCHEMA = 'nyaninja/change-capsule/v1';
const SHA256 = /^[a-f0-9]{64}$/;

/** Strict deterministic JSON for evidence digests; never silently omit or coerce values. */
export function canonicalJson(value) {
  const seen=new Set();
  const encode=(item,path)=>{
    if(item===null)return 'null';
    if(typeof item==='string'||typeof item==='boolean')return JSON.stringify(item);
    if(typeof item==='number'){
      if(!Number.isFinite(item))throw new Error('CHANGE_CAPSULE_CANONICAL_NUMBER_INVALID:'+path);
      return Object.is(item,-0)?'0':JSON.stringify(item);
    }
    if(typeof item!=='object')throw new Error('CHANGE_CAPSULE_CANONICAL_VALUE_INVALID:'+path);
    if(seen.has(item))throw new Error('CHANGE_CAPSULE_CANONICAL_CYCLE:'+path);
    seen.add(item);
    try{
      if(Array.isArray(item)){
        if(Object.getOwnPropertySymbols(item).length)throw new Error('CHANGE_CAPSULE_CANONICAL_SYMBOL_KEY:'+path);
        const keys=Reflect.ownKeys(item).filter(key=>key!=='length');
        if(keys.some(key=>typeof key!=='string')||keys.length!==item.length||keys.some((key,index)=>key!==String(index)))throw new Error('CHANGE_CAPSULE_CANONICAL_ARRAY_INVALID:'+path);
        const values=[];
        for(let index=0;index<item.length;index++){
          const descriptor=Object.getOwnPropertyDescriptor(item,String(index));
          if(!descriptor||!Object.hasOwn(descriptor,'value')||!descriptor.enumerable)throw new Error('CHANGE_CAPSULE_CANONICAL_ACCESSOR:'+path+'['+index+']');
          values.push(encode(descriptor.value,path+'['+index+']'));
        }
        return '['+values.join(',')+']';
      }
      const prototype=Object.getPrototypeOf(item);
      if(prototype!==Object.prototype&&prototype!==null)throw new Error('CHANGE_CAPSULE_CANONICAL_PROTOTYPE_INVALID:'+path);
      if(Object.getOwnPropertySymbols(item).length)throw new Error('CHANGE_CAPSULE_CANONICAL_SYMBOL_KEY:'+path);
      const ownKeys=Reflect.ownKeys(item);
      if(ownKeys.some(key=>typeof key!=='string'))throw new Error('CHANGE_CAPSULE_CANONICAL_SYMBOL_KEY:'+path);
      const fields=[];
      for(const key of ownKeys.sort()){
        const descriptor=Object.getOwnPropertyDescriptor(item,key);
        if(!descriptor||!Object.hasOwn(descriptor,'value')||!descriptor.enumerable)throw new Error('CHANGE_CAPSULE_CANONICAL_ACCESSOR:'+path+'.'+key);
        fields.push(JSON.stringify(key)+':'+encode(descriptor.value,path+'.'+key));
      }
      return '{'+fields.join(',')+'}';
    }finally{seen.delete(item);}
  };
  return encode(value,'
export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function createChangeCapsule(payload = {}) {
  if (!payload.runId || !payload.baseline?.sourceSha256 || !SHA256.test(payload.baseline.sourceSha256)) {
    throw new Error('CHANGE_CAPSULE_BASELINE_INVALID');
  }
  if (!payload.evaluator?.sha256 || !SHA256.test(payload.evaluator.sha256)) {
    throw new Error('CHANGE_CAPSULE_EVALUATOR_INVALID');
  }
  const body = {
    schema: CHANGE_CAPSULE_SCHEMA,
    createdAt: payload.createdAt ?? new Date().toISOString(),
    runId: payload.runId,
    repository: payload.repository ?? null,
    baseline: structuredClone(payload.baseline),
    hypotheses: structuredClone(payload.hypotheses ?? []),
    candidates: structuredClone(payload.candidates ?? []),
    evaluator: structuredClone(payload.evaluator),
    environment: structuredClone(payload.environment ?? {}),
    decision: structuredClone(payload.decision ?? { status: 'not_run' }),
    promotion: structuredClone(payload.promotion ?? { status: 'not_run' }),
    rollback: structuredClone(payload.rollback ?? { status: 'not_run' }),
    verificationLearning: structuredClone(payload.verificationLearning ?? { status: 'not_run' })
  };
  return Object.freeze({ ...body, capsuleSha256: sha256(canonicalJson(body)) });
}

export function verifyChangeCapsule(capsule) {
  try {
    if (!capsule || Object.getPrototypeOf(capsule)!==Object.prototype ||
        capsule.schema !== CHANGE_CAPSULE_SCHEMA || !SHA256.test(capsule.capsuleSha256 ?? '')) return false;
    const { capsuleSha256, ...body } = capsule;
    return sha256(canonicalJson(body)) === capsuleSha256;
  } catch { return false; }
}
);
}

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function createChangeCapsule(payload = {}) {
  if (!payload.runId || !payload.baseline?.sourceSha256 || !SHA256.test(payload.baseline.sourceSha256)) {
    throw new Error('CHANGE_CAPSULE_BASELINE_INVALID');
  }
  if (!payload.evaluator?.sha256 || !SHA256.test(payload.evaluator.sha256)) {
    throw new Error('CHANGE_CAPSULE_EVALUATOR_INVALID');
  }
  const body = {
    schema: CHANGE_CAPSULE_SCHEMA,
    createdAt: payload.createdAt ?? new Date().toISOString(),
    runId: payload.runId,
    repository: payload.repository ?? null,
    baseline: structuredClone(payload.baseline),
    hypotheses: structuredClone(payload.hypotheses ?? []),
    candidates: structuredClone(payload.candidates ?? []),
    evaluator: structuredClone(payload.evaluator),
    environment: structuredClone(payload.environment ?? {}),
    decision: structuredClone(payload.decision ?? { status: 'not_run' }),
    promotion: structuredClone(payload.promotion ?? { status: 'not_run' }),
    rollback: structuredClone(payload.rollback ?? { status: 'not_run' }),
    verificationLearning: structuredClone(payload.verificationLearning ?? { status: 'not_run' })
  };
  return Object.freeze({ ...body, capsuleSha256: sha256(canonicalJson(body)) });
}

export function verifyChangeCapsule(capsule) {
  if (capsule?.schema !== CHANGE_CAPSULE_SCHEMA || !SHA256.test(capsule.capsuleSha256 ?? '')) return false;
  const { capsuleSha256, ...body } = capsule;
  return sha256(canonicalJson(body)) === capsuleSha256;
}
