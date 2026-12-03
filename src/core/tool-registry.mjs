const NAME=/^[a-z][a-z0-9_]{1,63}$/;
const RISKS=new Set(['read','write','external']);
const FORBIDDEN_KEYS=new Set(['__proto__','prototype','constructor']);
const own=(value,key)=>Object.prototype.hasOwnProperty.call(value,key);

/** Validate the JSON-Schema subset used by NyaNinja tools at the trusted executor boundary. */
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

/** Explicit registry: the model can only call a tool registered for this run. */
export class ToolRegistry {
 #tools=new Map();
 register(tool) {
  if(!tool||!NAME.test(tool.name||'')||typeof tool.description!=='string'||typeof tool.execute!=='function'||!RISKS.has(tool.risk)) throw new Error('TOOL_DEFINITION_INVALID');
  if(this.#tools.has(tool.name)) throw new Error('TOOL_DUPLICATE:'+tool.name);
  for (const key of ['toModelOutput', 'toReceiptOutput']) {
   if (tool[key] !== undefined && typeof tool[key] !== 'function') throw new Error('TOOL_TRANSFORM_INVALID:' + key);
  }
  this.#tools.set(tool.name,Object.freeze({
   name:tool.name,description:tool.description.slice(0,24000),risk:tool.risk,
   inputSchema:tool.inputSchema||{type:'object'},execute:tool.execute,
   ...(tool.toModelOutput ? {toModelOutput:tool.toModelOutput} : {}),
   ...(tool.toReceiptOutput ? {toReceiptOutput:tool.toReceiptOutput} : {})
  }));
  return this;
 }
 get(name) { return this.#tools.get(name)||null; }
 listForModel() { return [...this.#tools.values()].map(({name,description,inputSchema})=>({name,description,inputSchema})); }
 names() { return [...this.#tools.keys()].sort(); }
}
export function isPlainObject(value) {
 if(!value||typeof value!=='object'||Array.isArray(value)) return false;
 const prototype=Object.getPrototypeOf(value); return prototype===Object.prototype||prototype===null;
}
