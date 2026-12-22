import {createHash} from 'node:crypto';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const id=x=>typeof x==='string'&&/^[a-zA-Z0-9_.:/-]{1,128}$/.test(x);
const order=(a,b)=>a<b?-1:a>b?1:0;
export function buildWorldState({projectId,nodes}){
 if(!id(projectId)||!Array.isArray(nodes)||!nodes.length||nodes.length>512)throw Error('WORLD_STATE_INVALID');
 const map=new Map();
 for(const n of nodes){
  if(!n||!id(n.id)||map.has(n.id)||!id(n.kind)||!digest(n.sha256)||!Array.isArray(n.dependencies)||n.dependencies.length>64||n.dependencies.some(d=>!d||!id(d.id)||!digest(d.sha256))||new Set(n.dependencies.map(d=>d.id)).size!==n.dependencies.length)throw Error('WORLD_NODE_INVALID');
  map.set(n.id,{id:n.id,kind:n.kind,sha256:n.sha256,dependencies:n.dependencies.map(d=>({id:d.id,sha256:d.sha256})).sort((a,b)=>order(a.id,b.id))});
 }
 const visiting=new Set(),done=new Map();
 function visit(key){
  if(visiting.has(key))throw Error('WORLD_DEPENDENCY_CYCLE');
  if(done.has(key))return done.get(key);
  visiting.add(key);
  const n=map.get(key),reasons=[];
  for(const d of n.dependencies){
   const target=map.get(d.id);
   if(!target)reasons.push({id:d.id,reason:'missing'});
   else {
    if(target.sha256!==d.sha256)reasons.push({id:d.id,reason:'revision_changed'});
    if(visit(d.id).status!=='current')reasons.push({id:d.id,reason:'dependency_stale'});
   }
  }
  visiting.delete(key);
  const result={...n,status:reasons.length?'stale':'current',reasons};
  done.set(key,result);return result;
 }
 const body={schema:'nyaninja/world-state/v1',projectId,nodes:[...map.keys()].sort(order).map(visit),admission:'declared_dependency_graph',artifactVerification:'not_run'};
 return {...body,worldSha256:hash(body)};
}
export function compareWorldStates(previous,next){
 const a=buildWorldState(previous),b=buildWorldState(next);
 if(a.projectId!==b.projectId)throw Error('WORLD_SCOPE_MISMATCH');
 const old=new Map(a.nodes.map(n=>[n.id,n])),current=new Map(b.nodes.map(n=>[n.id,n]));
 const changed=b.nodes.filter(n=>!old.has(n.id)||old.get(n.id).sha256!==n.sha256||hash(old.get(n.id).dependencies)!==hash(n.dependencies)||old.get(n.id).kind!==n.kind).map(n=>n.id);
 const removed=a.nodes.filter(n=>!current.has(n.id)).map(n=>n.id);
 const invalidated=new Map(b.nodes.filter(n=>n.status==='stale').map(n=>[n.id,[...n.reasons]]));
 const changedSet=new Set(changed);
 let progress=true;
 while(progress){
  progress=false;
  for(const n of b.nodes){
   if(!old.has(n.id)||changedSet.has(n.id)||invalidated.has(n.id))continue;
   const reasons=n.dependencies.filter(d=>changedSet.has(d.id)||invalidated.has(d.id)).map(d=>({id:d.id,reason:'dependency_revision_changed'}));
   if(reasons.length){invalidated.set(n.id,reasons);progress=true;}
  }
 }
 const body={schema:'nyaninja/world-transition/v1',previousSha256:a.worldSha256,nextSha256:b.worldSha256,changed,removed,requiresRevalidation:[...invalidated].sort((a,b)=>order(a[0],b[0])).map(([id,reasons])=>({id,reasons})),executionAuthorized:false};
 return {...body,transitionSha256:hash(body)};
}
