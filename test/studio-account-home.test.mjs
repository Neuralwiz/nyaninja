import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync('demo/studio/workspace-sync.js','utf8');
const id = 'a'.repeat(32);
async function boot({search='',draft='',account=true,active=true,busy=false,attachment=false}={}) {
  const values = new Map([['nyaninja.project.v1','b'.repeat(32)],['nyaninja.project-key.v1:'+id,'c'.repeat(64)]]);
  const storage = { getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k) };
  const requests=[], redirects=[];
  const window={addEventListener(){},dispatchEvent(){},nyaNinjaProjectContext:{draft:true}};
  let poll;
  const snapshot={account,revision:1,projects:[{projectId:id,projectKey:'c'.repeat(64)}],
    active: active ? {projectId:id,missionId:'desk-1'} : null};
  const attachmentNode={hidden:false,classList:{contains:name=>attachment&&name==='active'}};
  vm.runInNewContext(source,{window,URL,URLSearchParams,localStorage:storage,sessionStorage:storage,
    CustomEvent:class {},setInterval:fn=>{poll=fn},
    document:{readyState:'loading',addEventListener(){},getElementById:()=>null,
      querySelector:s=>s==='#commandInput'?{value:draft}:s==='#commandForm'?{classList:{contains:()=>busy}}:s==='#chatAttachment'?attachmentNode:null},
    location:{search,href:'https://studio.example/'+search,replace:url=>redirects.push(url)},
    fetch:async path=>{requests.push(path);return {ok:true,json:async()=>snapshot}}
  });
  assert.ok(await window.nyaNinjaWorkspaceReady);
  return {requests,redirects,poll,snapshot};
}
test('account home follows desktop despite previous phone selection without posting a turn',async()=>{
  const {redirects,requests}=await boot();
  assert.deepEqual(redirects,['/?projectId='+id+'&mission=desk-1']);
  assert.deepEqual(requests,['/v1/workspace/session','/v1/workspace/claim']);
});
test('leave explicit views, drafts, busy and unshared sessions alone',async()=>{
  for(const opts of [{search:'?new=1'},{search:'?projectId='+id},{draft:'text'},{busy:true},{attachment:true},{account:false},{active:false}]){
    assert.deepEqual((await boot(opts)).redirects,[]);
  }
});
test('idle home follows a newly confirmed remote mission once',async()=>{
  const state=await boot({active:false});
  state.snapshot.active={projectId:id,missionId:'desk-1'};
  state.snapshot.revision++;
  await state.poll();
  await state.poll();
  assert.deepEqual(state.redirects,['/?projectId='+id+'&mission=desk-1']);
});
