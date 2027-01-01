// Local Worker integration. Playwright replaces Browser Run transport. Responses
// is deterministic and offline. Only repository fixture code runs in Chromium.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { projectStorage } from '../test/support/project-storage.mjs';
import '../test/support/cloudflare-stubs.mjs';
const { RepairCoordinator } = await import('../src/runner/repair-coordinator.mjs');
const { NyaNinjaExecutionAgent } = await import('../src/runner/nyaninja-execution-agent.mjs');
const { handleRepairControlRequest } = await import('../src/runner/worker-api.mjs');

const projectId = 'c'.repeat(32), missionId = 'native-game-proof', projectKey = randomBytes(32).toString('hex');
const bindings = { RUNNER_RECEIPT_SIGNING_KEY: randomBytes(32).toString('base64') };
const storage = projectStorage(), artifacts = projectStorage();
let project = new RepairCoordinator({storage}, bindings);
const agent = Object.assign(Object.create(NyaNinjaExecutionAgent.prototype), {
  ctx:{storage:artifacts}, env:bindings, terminalQueue:Promise.resolve()
});
const origin = 'https://mission.test';
const artifactOrigin = 'https://artifacts.mission.test';
const env = {STUDIO_PUBLIC_ORIGIN:origin, ARTIFACT_PUBLIC_ORIGIN:artifactOrigin, XAI_API_KEY:'fixture', RECEIPT_SIGNING_KEY_CONFIGURED:true, GAME_ASSETS:{get:async()=>null},
  REPAIR_COORDINATOR:{getByName:id=>{assert.equal(id,projectId);return project;}},
  NYANINJA_EXECUTION:{getByName:()=>agent}};
const goal = 'Improve my existing puzzle game. Key J rotates the prism. Key K rings the bell.';
const objectives = [
  {id:'prism.turn',sourceText:'Key J rotates the prism',outcome:'Rotate the prism',importance:1},
  {id:'bell.ring',sourceText:'Key K rings the bell',outcome:'Ring the bell',importance:0.8}
];
const gameDesign = {genre:'puzzle',genreEvidence:'puzzle',certainty:'explicit',coreLoop:'Rotate and ring',
  coreLoopEvidence:'rotates the prism',visualDirection:null, constraints:[],forbiddenPatterns:[],readiness:'ready',blockingQuestion:null};
const testPlan = { scenarios:{prism:[{op:'key',key:'KeyJ',ms:80}],bell:[{op:'key',key:'KeyK',ms:80}]},
  claims:objectives.map(({sourceText,outcome},i)=>({id:i?'bell':'prism',label:outcome,intent:sourceText,
    scenario:i?'bell':'prism',assertion:{path:i?'rings':'angle',op:'increased'}})) };
const html = (turn,ring) => `<!DOCTYPE html><html><title>Prism</title><body>
<h1>Prism</h1><p>J rotates the prism · K rings the bell</p><output></output><script>
let angle=0,rings=0;
addEventListener('keydown',e=>{
  if(e.code==='KeyJ')angle+=${turn};
  if(e.code==='KeyK')rings+=${ring};
  document.querySelector('output').value=angle+' / '+rings;
});
window.__NYANINJA_GAMEPLAY__={snapshot:()=>({scene:'playing',angle,rings,seed:42}),testPlan:${JSON.stringify(testPlan)}};
</script></body></html>`;
await project.writeWorkspaceFile({path:'index.html',mode:'create',expectedSha256:null,content:html(1,0)});
const browser = await chromium.launch({executablePath:process.env.STUDIO_SMOKE_CHROME || undefined});
const page = await browser.newPage();
const session = await page.context().newCDPSession(page);
const shim = {cdp:async ({method,params})=>({result:await session.send(method,params??{})})};
agent.executeBrowserScoped = async ({missionFence,code})=>{
  await project.assertMissionRunFence(missionFence);
  return {status:'completed',result:await new Function('browser','return ('+code+')')(shim)()};
};
await page.route('**/*',async route=>{
  const url = route.request().url();
  if(!url.startsWith(artifactOrigin+'/v1/projects/'+projectId+'/artifacts/'))return route.abort();
  const response = await handleRepairControlRequest(new Request(url,{headers:await route.request().allHeaders()}),env);
  await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
});
const originalFetch=globalThis.fetch;
let turn=0,phase=0,observedGuard=false,inspectedRegression=false;
const call=(name,args={})=>({type:'function_call',name,arguments:JSON.stringify(args),call_id:'step-'+turn});
const finish={type:'message',content:[{type:'output_text',text:'Kontroll klar.'}]};
globalThis.fetch=async(_url,init)=>{
  const {input}=JSON.parse(init.body);
  const messages=JSON.stringify(input);
  const state=input.findLast(m=>m.role==='system'&&m.content?.startsWith?.('CURRENT PROJECT EVIDENCE'))?.content ?? '';
  const latest=input.findLast(m=>m.type==='function_call_output');
  const write=(a,b)=>call('workspace_write_file',{path:'index.html',mode:'replace',
    expectedSha256:JSON.parse(latest.output).output.sha256,content:html(a,b)});
  let next=finish;
  turn++;
  if(!phase && turn===1)assert.match(messages,/game_inspect_project.*function_call_output.*projectIntelligence/);
  if(phase && turn===1)assert.match(state,/collect_evidence.*project:bell.ring.*advisory_only/);
  if(!phase) {
    if(turn===1)next=call('game_register_requirements',{objectives,gameDesign});
    if(turn===2)next=call('project_build');
  } else if(turn<12) {
    if(state.includes('review_candidate'))next=finish;
    else if(state.includes('verify_changed_source'))next=call('project_build');
    else if(state.includes('collect_evidence') && state.includes('baselineRevision":1') && !messages.includes('NOT FINISHED'))next=finish;
    else if(state.includes('collect_evidence') && state.includes('baselineRevision":1') && !inspectedRegression) {
      assert.match(state,/bell\.ring/);
      assert.match(state,/workspace_search/);
      inspectedRegression=true;
      next=call('workspace_search',{query:'KeyK'});
    } else if(typeof latest?.output === "string" && JSON.parse(latest.output).output?.path === "index.html" && latest.output.includes("totalChars")) {
      observedGuard ||= messages.includes('NOT FINISHED');
      next=write(observedGuard?1:0,1);
    } else next=call('workspace_read_file',{path:'index.html'});
  }
  return new Response('data: '+JSON.stringify({type:'response.completed',response:{model:'grok-4.7',usage:{input_tokens:1000,output_tokens:100,total_tokens:1100},output:[next]}})+'\n\n',
    {headers:{'content-type':'text/event-stream'}});
};
async function chat(message){
  turn=0;
  const res=await handleRepairControlRequest(new Request(origin+'/api/chat',{method:'POST',
    headers:{'content-type':'application/json','x-nyaninja-project-key':projectKey},
    body:JSON.stringify({projectId,missionId,message,clientMessageId:'native-loop-test-'+phase})}),env);
  const stream=await res.text();
  const done=stream.split('\n').filter(line=>line.startsWith('data: ')).map(line=>JSON.parse(line.slice(6))).findLast(item=>item.runId&&item.projectOutcome);
  if(!done)throw new Error(stream.slice(-900));
  assert.equal(done.missionId,missionId);
  assert.equal(done.status, phase ? 'completed' : 'completed_with_caveat', done.reason);
  if (!phase) {
    assert.equal(done.projectOutcome.reason, 'GAME_CLAIMS_UNPROVEN');
    assert.equal(done.projectOutcome.gameplayStatus, 'partial');
  }
  assert.equal(done.missionResponsePersisted,true);
  assert.equal(done.missionRunPersisted,true);
  assert.equal(done.activityPersistenceStatus,'durable');
  const events=await project.listMissionEvents({projectId,missionId});
  const activities=events.filter(e=>e.payload.runId===done.runId).flatMap(e=>e.payload.items ?? []);
  const rows=await project.listJournalEntries({prefix:'run:'+done.runId+':'});
  const builds=rows.filter(row=>row.kind==='tool'&&row.name==='project_build').map(row=>row.output);
  for(const build of builds)console.log(JSON.stringify({revision:build.workspaceRevision,build:build.status,browser:build.browserStatus,
    claims:build.claimLedger?.summary,quality:build.qualityFeedback}));
  assert.ok(builds.length && builds.every(b=>b.qualityFeedback));
  const observations=rows.filter(r=>r.kind==='evidence'&&r.name==='observation');
  assert.equal(observations.length,builds.length);
  assert.equal(activities.filter(a=>a.details.gameQualityDecision).length,builds.length);
  assert.equal(activities.filter(a=>a.details.artifactEvidenceDigest).length,builds.length);
  for(const row of observations) {
    assert.ok(await project.verifyGameplayObservation(row));
    const forged=structuredClone(row);
    forged.input.evidence.references[0].kind='not_run';
    assert.equal(await project.verifyGameplayObservation(forged),false);
  }
  for(const build of builds) {
    assert.equal(build.browserEvidence.url,null);
    assert.equal(build.browserRun.result.inspection.url,null);
    assert.equal(build.artifactPreview.url,null);
  }
  return {done,builds,rows};
}
try {
  const prior=await chat(goal);
  assert.equal(prior.builds[0].qualityFeedback.selected.objectiveId,'bell.ring');
  phase++;
  project=new RepairCoordinator({storage}, bindings);
  const {done,builds,rows}=await chat('Continue improving this game');
  // Resuming the same journal includes the original build and the rollback retest.
  assert.equal(done.runId,prior.done.runId);
  assert.deepEqual(builds.map(b=>b.workspaceRevision),[1,2,3,4]);
  assert.equal(builds[0].artifactManifest.artifactDigest,prior.builds[0].artifactManifest.artifactDigest);
  assert.equal(builds[1].regressionRollback?.status,'verified');
  assert.equal(builds[1].regressionRollback.artifactDigest,builds[2].artifactManifest.artifactDigest);
  assert.equal(builds[3].claimLedger.summary.proven,3);
  assert.equal(builds[1].qualityFeedback.baselineDigest,prior.builds[0].artifactManifest.artifactDigest);
  assert.deepEqual(builds[1].qualityFeedback.regressions,['project:prism.turn']);
  assert.ok(inspectedRegression && rows.some(r=>r.name==='workspace_search' && r.status==='ok'));
  assert.ok(observedGuard && rows.some(r=>r.output?.reason==='GAME_QUALITY_ACTION_PENDING'));
  assert.equal(builds[2].qualityFeedback.baselineDigest,builds[0].artifactManifest.artifactDigest);
  assert.deepEqual(builds[2].qualityFeedback.regressions,[]);
  assert.equal(builds[2].qualityFeedback.selected.objectiveId,'bell.ring');
  assert.equal(done.projectOutcome.status,'passed');
  assert.equal(done.projectOutcome.qualityFeedback.recommendation,'review_candidate');
  assert.equal(done.workspaceRevision,4);
  assert.equal(done.projectOutcome.qualityFeedback.promotionAuthorized,false);
  console.log('Verified two Worker requests, four signed builds and the resumed Mission in Chromium',browser.version());
} finally { globalThis.fetch=originalFetch; await browser.close(); }
