// Adapted from Neuralwiz/Ninja src/game-spec.mjs structural diversity analysis.
// Advisory only: absent evidence is unknown, not proof of similarity.
const cosmetic = new Set(['id','description','semantic','name','title','label']);
const motor = new Set(['transform','position','velocity','collider','rigidbody','render','renderable','sprite','animation','audio','camera','input','physics','material']);
const list = value => Array.isArray(value) ? value : [];
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).filter(k => !cosmetic.has(k)).sort().map(k => [k, canonical(value[k])]));
}
function features(spec) {
  const mechanics = new Set(), verbs = new Set(), components = new Set();
  for (const m of list(spec?.mechanics)) {
    for (const rule of list(m?.rules)) mechanics.add(JSON.stringify(canonical(rule)));
    for (const state of list(m?.behavior?.states)) if (list(state?.update).length) mechanics.add(JSON.stringify(canonical({update:state.update})));
  }
  for (const v of list(spec?.verbs)) for (const effect of list(v?.effects)) verbs.add(JSON.stringify(canonical({triggers:v.triggers,effect})));
  for (const e of list(spec?.entities)) for (const [key,value] of Object.entries(e?.components ?? {})) {
    if (!motor.has(key.toLowerCase())) components.add(JSON.stringify([key,canonical(value)]));
  }
  return {mechanics,verbs,components};
}
export function compareGameStructure(a,b) {
  const left=features(a), right=features(b);
  const dimensions=Object.fromEntries(Object.keys(left).map(key=>{
    const x=left[key],y=right[key];
    const comparable=Boolean(x.size&&y.size);
    const shared=comparable?[...x].filter(v=>y.has(v)).length:null;
    const distance=comparable?1-shared/new Set([...x,...y]).size:null;
    return [key,{distance,leftCount:x.size,rightCount:y.size,sharedCount:shared,
      addedCount:comparable?y.size-shared:null,removedCount:comparable?x.size-shared:null,
      evidence:comparable?'comparable':x.size||y.size?'one_sided':'missing'}];
  }));
  return {schema:'nyaninja-game-structure/v1',advisory:true,status:Object.values(dimensions).every(d=>d.distance===null)?'unknown':'observed',dimensions};
}
