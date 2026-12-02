const NAME=/^[a-z][a-z0-9_]{1,63}$/;
const RISKS=new Set(['read','write','external']);
/** Explicit registry: the model can only call a tool registered for this run. */
export class ToolRegistry {
 #tools=new Map();
 register(tool) {
  if(!tool||!NAME.test(tool.name||'')||typeof tool.description!=='string'||typeof tool.execute!=='function'||!RISKS.has(tool.risk)) throw new Error('TOOL_DEFINITION_INVALID');
  if(this.#tools.has(tool.name)) throw new Error('TOOL_DUPLICATE:'+tool.name);
  this.#tools.set(tool.name,Object.freeze({name:tool.name,description:tool.description.slice(0,1000),risk:tool.risk,inputSchema:tool.inputSchema||{type:'object'},execute:tool.execute}));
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
