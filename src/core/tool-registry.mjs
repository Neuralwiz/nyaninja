import { createHash } from 'node:crypto';
import { canonicalJson } from './journal.mjs';
const NAME=/^[a-z][a-z0-9_]{1,63}$/;
const RISKS=new Set(['read','write','external']);
const APPROVAL_POLICIES=new Set(['never','policy','always']);
// per_call: observations and live-page actions are keyed by call order, so a repeated identical
// call executes again instead of replaying a stale result; crash replay still maps call N to call N.
const IDEMPOTENCY_MODES=new Set(['required','per_call']);
const TOKEN=/^[a-z][a-z0-9._:-]{1,95}$/;
const FORBIDDEN_KEYS=new Set(['__proto__','prototype','constructor']);
const own=(value,key)=>Object.prototype.hasOwnProperty.call(value,key);

/** Stable fingerprint of the executable tool contract; availability is intentionally excluded. */
export function toolContractDigest(tool) {
 if(!tool||typeof tool.name!=='string')throw new Error('TOOL_CONTRACT_INVALID');
 const contract={
  schema:'nyaninja/tool-contract/v1',name:tool.name,version:tool.version??'1.0.0',
  description:String(tool.description??'').slice(0,24000),risk:tool.risk,
  capabilities:[...(tool.capabilities??[])].sort(),effects:[...(tool.effects??[])].sort(),
  approvalPolicy:tool.approvalPolicy??(tool.risk==='external'?'always':'policy'),
  idempotency:tool.idempotency??'required',timeoutMs:tool.timeoutMs??null,
  concurrency:tool.concurrency??'serial',pauseRunBudget:tool.pauseRunBudget===true,
  inputSchema:tool.inputSchema??{type:'object'},outputSchema:tool.outputSchema??null
 };
 return createHash('sha256').update(canonicalJson(contract)).digest('hex');
}

/** Validate the bounded JSON-Schema subset used at the trusted executor boundary. */
export function validateToolArguments(schema, value) {
 const fail=(code,path='$')=>({ok:false,code,path});
 const visit=(rule,item,path,depth)=>{
  if(depth>32||!isPlainObject(rule))return fail('SCHEMA_INVALID',path);
  const types=rule.type===undefined?[]:(Array.isArray(rule.type)?rule.type:[rule.type]);
  if(types.length&&!types.some(type=>matchesType(type,item)))return fail('TYPE_MISMATCH',path);
  if(Array.isArray(rule.enum)&&!rule.enum.some(entry=>sameJson(entry,item)))return fail('ENUM_MISMATCH',path);
  if(typeof item==='string'){
   if(Number.isInteger(rule.minLength)&&item.length<rule.minLength)return fail('STRING_TOO_SHORT',path);
   if(Number.isInteger(rule.maxLength)&&item.length>rule.maxLength)return fail('STRING_TOO_LONG',path);
   if(typeof rule.pattern==='string'){
    try{if(!new RegExp(rule.pattern).test(item))return fail('PATTERN_MISMATCH',path);}
    catch{return fail('SCHEMA_INVALID',path);}
   }
  }
  if(typeof item==='number'){
   if(!Number.isFinite(item))return fail('NUMBER_NOT_FINITE',path);
   if(typeof rule.minimum==='number'&&item<rule.minimum)return fail('NUMBER_TOO_SMALL',path);
   if(typeof rule.maximum==='number'&&item>rule.maximum)return fail('NUMBER_TOO_LARGE',path);
   if(typeof rule.exclusiveMinimum==='number'&&item<=rule.exclusiveMinimum)return fail('NUMBER_TOO_SMALL',path);
   if(typeof rule.exclusiveMaximum==='number'&&item>=rule.exclusiveMaximum)return fail('NUMBER_TOO_LARGE',path);
  }
  if(Array.isArray(item)){
   if(Number.isInteger(rule.minItems)&&item.length<rule.minItems)return fail('ARRAY_TOO_SHORT',path);
   if(Number.isInteger(rule.maxItems)&&item.length>rule.maxItems)return fail('ARRAY_TOO_LONG',path);
   if(rule.uniqueItems===true&&new Set(item.map(entry=>safeJson(entry))).size!==item.length)return fail('ARRAY_ITEMS_NOT_UNIQUE',path);
   if(rule.items!==undefined)for(let index=0;index<item.length;index++){
    const result=visit(rule.items,item[index],path+'['+index+']',depth+1);if(!result.ok)return result;
   }
  }
  if(isPlainObject(item)){
   const keys=Object.keys(item);
   if(Number.isInteger(rule.minProperties)&&keys.length<rule.minProperties)return fail('OBJECT_TOO_SMALL',path);
   if(Number.isInteger(rule.maxProperties)&&keys.length>rule.maxProperties)return fail('OBJECT_TOO_LARGE',path);
   for(const key of keys)if(FORBIDDEN_KEYS.has(key))return fail('UNSAFE_PROPERTY_NAME',path+'.'+key);
   const properties=isPlainObject(rule.properties)?rule.properties:{};
   if(Array.isArray(rule.required))for(const key of rule.required){
    if(typeof key!=='string'||!own(item,key))return fail('REQUIRED_PROPERTY_MISSING',path+'.'+String(key));
   }
   for(const [key,child] of Object.entries(item)){
    if(own(properties,key)){
     const result=visit(properties[key],child,path+'.'+key,depth+1);if(!result.ok)return result;
    }else if(rule.additionalProperties===false)return fail('ADDITIONAL_PROPERTY_NOT_ALLOWED',path+'.'+key);
    else if(isPlainObject(rule.additionalProperties)){
     const result=visit(rule.additionalProperties,child,path+'.'+key,depth+1);if(!result.ok)return result;
    }
   }
  }
  return {ok:true};
 };
 if(!isPlainObject(value))return fail('ARGUMENTS_MUST_BE_OBJECT');
 return visit(schema??{type:'object'},value,'$',0);
}
function matchesType(type,value){
 switch(type){
  case 'object':return isPlainObject(value);
  case 'array':return Array.isArray(value);
  case 'string':return typeof value==='string';
  case 'integer':return Number.isSafeInteger(value);
  case 'number':return typeof value==='number'&&Number.isFinite(value);
  case 'boolean':return typeof value==='boolean';
  case 'null':return value===null;
  default:return false;
 }
}
function safeJson(value){try{return JSON.stringify(value);}catch{return String(value);}}
function sameJson(left,right){return safeJson(left)===safeJson(right);}
function stringList(value,{field,pattern=TOKEN,max=24}={}){
 if(value===undefined)return [];
 if(!Array.isArray(value)||value.length>max)throw new Error('TOOL_METADATA_INVALID:'+field);
 const seen=new Set();
 for(const item of value){
  if(typeof item!=='string'||!pattern.test(item)||seen.has(item))throw new Error('TOOL_METADATA_INVALID:'+field);
  seen.add(item);
 }
 return [...seen].sort();
}

/** Explicit, versioned registry. Metadata describes required capabilities and effects;
 * the trusted authorizer still decides whether this run may execute the tool. */
export class ToolRegistry {
 #tools=new Map();
 register(tool) {
  if(!tool||!NAME.test(tool.name||'')||typeof tool.description!=='string'||typeof tool.execute!=='function'||!RISKS.has(tool.risk)) throw new Error('TOOL_DEFINITION_INVALID');
  if(this.#tools.has(tool.name)) throw new Error('TOOL_DUPLICATE:'+tool.name);
  for (const key of ['toModelOutput', 'toReceiptOutput', 'reconcile', 'normalizeArguments', 'restoreModelImages']) {
   if (tool[key] !== undefined && typeof tool[key] !== 'function') throw new Error('TOOL_TRANSFORM_INVALID:' + key);
  }
  const version=tool.version??'1.0.0';
  if(typeof version!=='string'||!version.trim()||version.length>64||! /^[A-Za-z0-9][A-Za-z0-9.+-]*$/.test(version))throw new Error('TOOL_VERSION_INVALID');
  const capabilities=stringList(tool.capabilities,{field:'capabilities'});
  const effects=stringList(tool.effects,{field:'effects'});
  const approvalPolicy=tool.approvalPolicy??(tool.risk==='external'?'always':'policy');
  const idempotency=tool.idempotency??'required';
  const timeoutMs=tool.timeoutMs??null;
  const availability=tool.availability??true;
  const availabilityReason=availability?null:(tool.availabilityReason??'TOOL_RUNTIME_UNAVAILABLE');
  if(availabilityReason!==null&&(typeof availabilityReason!=='string'||! /^[A-Z][A-Z0-9_:-]{1,95}$/.test(availabilityReason)))throw new Error('TOOL_AVAILABILITY_REASON_INVALID');
  // Only side-effect-free reads may overlap inside one step; everything else runs strictly in order.
  const concurrency=tool.concurrency??'serial';
  if(concurrency!=='serial'&&concurrency!=='parallel')throw new Error('TOOL_CONCURRENCY_INVALID');
  if(concurrency==='parallel'&&tool.risk!=='read')throw new Error('TOOL_CONCURRENCY_REQUIRES_READ_RISK');
  const pauseRunBudget=tool.pauseRunBudget===true;
  if(pauseRunBudget&&(tool.risk!=='read'||concurrency!=='serial'))throw new Error('TOOL_BUDGET_PAUSE_REQUIRES_SERIAL_READ');
  const inputSchema=deepFreeze(structuredClone(tool.inputSchema??{type:'object'}));
  const outputSchema=tool.outputSchema?deepFreeze(structuredClone(tool.outputSchema)):null;
  if(!APPROVAL_POLICIES.has(approvalPolicy))throw new Error('TOOL_APPROVAL_POLICY_INVALID');
  if(!IDEMPOTENCY_MODES.has(idempotency))throw new Error('TOOL_IDEMPOTENCY_INVALID');
  if(timeoutMs!==null&&(!Number.isInteger(timeoutMs)||timeoutMs<100||timeoutMs>300000))throw new Error('TOOL_TIMEOUT_INVALID');
  if(typeof availability!=='boolean')throw new Error('TOOL_AVAILABILITY_INVALID');
  for(const key of ['inputSchema','outputSchema'])if(tool[key]!==undefined&&!isPlainObject(tool[key]))throw new Error('TOOL_SCHEMA_INVALID:'+key);
  const contractDigest=toolContractDigest({name:tool.name,version,description:tool.description,risk:tool.risk,capabilities,effects,approvalPolicy,idempotency,timeoutMs,concurrency,pauseRunBudget,inputSchema,outputSchema});
  this.#tools.set(tool.name,Object.freeze({
   name:tool.name,version,contractDigest,description:tool.description.slice(0,24000),risk:tool.risk,
   capabilities:Object.freeze(capabilities),effects:Object.freeze(effects),
   approvalPolicy,idempotency,timeoutMs,availability,availabilityReason,concurrency,pauseRunBudget,
   inputSchema,
   ...(outputSchema?{outputSchema}:{}),
   execute:tool.execute,
   ...(tool.toModelOutput?{toModelOutput:tool.toModelOutput}:{}),
   ...(tool.toReceiptOutput?{toReceiptOutput:tool.toReceiptOutput}:{}),
   ...(tool.reconcile?{reconcile:tool.reconcile}:{}),
   ...(tool.normalizeArguments?{normalizeArguments:tool.normalizeArguments}:{}),
   ...(tool.restoreModelImages?{restoreModelImages:tool.restoreModelImages}:{})
  }));
  return this;
 }
 get(name) { return this.#tools.get(name)||null; }
 setAvailability(name, availability, reason=null) {
  if(typeof availability!=='boolean')throw new Error('TOOL_AVAILABILITY_INVALID');
  const tool=this.#tools.get(name);
  if(!tool)throw new Error('TOOL_NOT_FOUND:'+String(name));
  const availabilityReason=availability?null:(reason??tool.availabilityReason??'TOOL_RUNTIME_UNAVAILABLE');
  if(availabilityReason!==null&&(typeof availabilityReason!=='string'||! /^[A-Z][A-Z0-9_:-]{1,95}$/.test(availabilityReason)))throw new Error('TOOL_AVAILABILITY_REASON_INVALID');
  this.#tools.set(name,Object.freeze({...tool,availability,availabilityReason}));
  return this;
 }
 listForModel({capabilities=null,includeUnavailable=false}={}) {
  const allowed=capabilities===null?null:new Set(stringList(capabilities,{field:'enabledCapabilities',max:128}));
  return [...this.#tools.values()]
   .filter(tool=>includeUnavailable||tool.availability)
   .filter(tool=>allowed===null||(tool.capabilities.length>0&&tool.capabilities.every(capability=>allowed.has(capability))))
   .map(({name,version,contractDigest,description,inputSchema,outputSchema,capabilities,effects,approvalPolicy,idempotency,timeoutMs,availabilityReason})=>({
    name,version,contractDigest,description,inputSchema,...(outputSchema?{outputSchema}:{}),...(availabilityReason?{availabilityReason}:{}),
    capabilities,effects,approvalPolicy,idempotency,...(timeoutMs?{timeoutMs}:{})
   }));
 }
 names() { return [...this.#tools.keys()].sort(); }
 listDescriptors() {
  return [...this.#tools.values()].map(({
   name,version,contractDigest,description,risk,capabilities,effects,approvalPolicy,availability,availabilityReason
  })=>({
   name,version,contractDigest,description,risk,capabilities,effects,approvalPolicy,availability,
   ...(availabilityReason?{availabilityReason}:{})
  }));
 }
}
function deepFreeze(value){if(value&&typeof value==='object'&&!Object.isFrozen(value)){for(const child of Object.values(value))deepFreeze(child);Object.freeze(value);}return value;}
export function isPlainObject(value) {
 if(!value||typeof value!=='object'||Array.isArray(value)) return false;
 const prototype=Object.getPrototypeOf(value); return prototype===Object.prototype||prototype===null;
}
