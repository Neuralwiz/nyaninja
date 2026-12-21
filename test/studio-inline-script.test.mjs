import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Script } from 'node:vm';

const html = await readFile(new URL('../demo/studio/index.html', import.meta.url), 'utf8');
const css = await readFile(new URL('../demo/studio/studio.css', import.meta.url), 'utf8');
const source = await readFile(new URL('../demo/studio/studio.js', import.meta.url), 'utf8');
const credits = await readFile(new URL('../demo/studio/credits.js', import.meta.url), 'utf8');
const assets = await readFile(new URL('../demo/studio/assets.js', import.meta.url), 'utf8');
const workspaceSync = await readFile(new URL('../demo/studio/workspace-sync.js', import.meta.url), 'utf8');
const studio = html + '\n' + source;
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];

test('Studio external application script is deferred and parses as valid JavaScript', () => {
  assert.equal(scripts.length, 6, 'Studio loads Sonic, workspace sync, application, finance, Asset Library and credits scripts');
  assert.match(html, /<script type="module" src="\.\/sonic\.js"><\/script>/);
  assert.match(html, /<script src="\.\/workspace-sync\.js" defer><\/script>/);
  assert.doesNotMatch(html, /mission-replay\.js/, 'Mission Replay stays out of the visible Studio interface');
  assert.doesNotMatch(html, /creative-studio\.js|creativeStudio|Skapa visuellt/);
  assert.doesNotMatch(css, /\.creative-studio|\.creative-open|\.creative-workspace/);
  assert.match(html, /<script src="\.\/studio\.js" defer><\/script>/);
  assert.match(html, /<script src="\.\/finance\.js" defer><\/script>/);
  assert.match(html, /<script type="module" src="\.\/assets\.js"><\/script>/);
  assert.match(html, /<script src="\.\/credits\.js" defer><\/script>/);
  assert.doesNotThrow(() => new Script(assets), 'Asset Library application script parses as valid JavaScript');
  assert.equal(scripts.filter(match => !/\bsrc\s*=/.test(match[0])).length, 0);
  assert.doesNotThrow(() => new Script(workspaceSync, { filename: 'demo/studio/workspace-sync.js' }));
  assert.doesNotThrow(() => new Script(source, { filename: 'demo/studio/studio.js' }));
  assert.doesNotThrow(() => new Script(credits, { filename: 'demo/studio/credits.js' }));
});

test('interrupted missions never resume on page load: a live run is only followed, otherwise an owner click is required', () => {
  // The behaviour is proven in a real browser by scripts/run-studio-no-autospend-smoke.mjs; this keeps the wiring in place.
  assert.doesNotMatch(studio, /queueMicrotask\(\(\)=>resumeInterruptedChat\(pending,assistant\)\)/);
  assert.match(studio, /queueMicrotask\(\(\)=>attachIfLive\(pending,assistant\)\)/);
  assert.match(studio, /resumeButton\.textContent=needsImage\?"Fortsätt i en ny chatt":"Fortsätt uppdraget"/);
  assert.match(studio, /async function resumeInterruptedChat\(pendingRun,assistant,attempt=0,\{explicit=false\}=\{\}\)/);
  assert.match(studio, /if\(!explicit\)\{showPausedRun\(assistant,pendingRun\);return;\}\s*await streamChat\(/, 'the message is only sent again after an explicit click');
  assert.match(studio, /resumeInterruptedChat\(pendingRun,assistant,0,\{explicit:true\}\)/);
  assert.doesNotMatch(studio, /previewCaptureTimer=setTimeout\(\(\)=>autoInspectPreview/, 'a preview error no longer starts a paid run by itself');
  assert.match(studio, /attempt<2/);
  assert.match(studio, /recoveringMissionRunId/);
  assert.match(source, /if\(!signal\.aborted\)await maybeContinueAuthorizedMission\(\);/);
  assert.doesNotMatch(source, /queueMicrotask\(\(\)=>maybeContinueAuthorizedMission/);
  assert.doesNotMatch(source, /addEventListener\("load",[^)]*maybeContinueAuthorizedMission/);
  assert.match(source, /if\(!button\|\|button\.hidden\|\|button\.getAttribute\("aria-pressed"\)!=="true"\|\|!\/\^\[a-f0-9\]\{64\}\$\/\.test\(boundPlanDigest\)\)return;\s*activeChatController=new AbortController\(\);\s*const controller=activeChatController,signal=controller\.signal;\s*setComposerBusy\(true\);/);
  assert.match(source, /const boundProjectId=projectId,boundMissionId=activeMissionId,boundProjectKey=projectAccessKey;/);
  assert.match(source, /continuationRequest\("\/run",\{method:"POST",projectId:boundProjectId,missionId:boundMissionId,projectKey:boundProjectKey,signal\}\)/);
  assert.match(source, /consumeChatResponse\(response,\{missionId:boundMissionId,lockMission:true,signal,/);
  assert.match(source, /if\(activeChatController===controller\)activeChatController=null;\s*setComposerBusy\(false\);/);
  assert.match(source, /generation!==continuationRefreshGeneration\|\|projectId!==boundProjectId\|\|activeMissionId!==missionId/);
});

test('interrupted missions reuse private image attachments and only ask again for legacy images without a stored reference', () => {
  assert.match(studio, /pendingRun\?\.imageAttached===true&&pendingRun\.imageAvailable!==true/);
  assert.match(studio, /Skärmbild sparad privat · kan användas vid återupptagning/);
  assert.match(studio, /Starta en ny chatt i samma projekt och bifoga bilden igen/);
  assert.doesNotMatch(studio, /pendingRun\.status!==\"resume\"\|\|pendingRun\.imageAttached/);
});

test('recovered stream completion does not append the same assistant reply twice to chat context', () => {
  const marker = 'meta=>finishChatResponse(assistant,body,meta,{recovered:true})';
  assert.ok(source.includes(marker));
  const recovered = source.slice(source.indexOf(marker) - 160, source.indexOf(marker) + 180);
  assert.match(recovered, /finishChatResponse/);
  assert.doesNotMatch(recovered, /chatHistory\.push/);
});

test('SSE frames received after the terminal done event cannot mutate or duplicate the completed turn', () => {
  const handle = source.slice(source.indexOf('const handle=frame=>'), source.indexOf('let chunk;', source.indexOf('const handle=frame=>')));
  assert.match(handle, /if\(finished\)return/);
  assert.match(handle, /finished=true;onDone\(payload\)/);
  assert.match(source, /return consumeChatResponse\(response,\{missionId,attach,signal,onDelta,onStatus,onHeartbeat,onActivity,onPlan,onApprovalRequired,onOwnerDecisionRequired,onReset,onDone,/);
  assert.match(source, /onApprovalRequired,onOwnerDecisionRequired,onReset,onDone,onHandoff/);
  assert.match(handle, /owner_decision_required"\)onOwnerDecisionRequired\?\.\(payload\)/);
});
test('owner approval UI distinguishes an applied repair candidate from an approved-but-unapplied action', async () => {
  const source = await readFile(new URL('../demo/studio/studio.js', import.meta.url), 'utf8');
  assert.match(source, /continueOwnerRun\(\{goal:ownerGoal,ownerContinuation:approvalContinuation\(\)/);
  assert.match(source, /Godkänn · rekommenderas/);
  assert.doesNotMatch(source, /Fortsätt samma uppdrag nu när den exakta åtgärden har godkänts/);
  assert.match(source, /data\.application\?\.status==="applied"/);
  assert.match(source, /Reparationskandidaten applicerades atomiskt/);
  assert.match(source, /data\.permit\.status==="consumed"/);
  assert.match(source, /Fortsätt med bygge och verifiering/);
});

test('chat Markdown is rendered from DOM nodes only and links are limited to http(s)', () => {
  const renderer = source.slice(source.indexOf('function safeChatHref'), source.indexOf('function chatBodyText'));
  assert.ok(renderer.length > 500, 'renderer present');
  assert.doesNotMatch(renderer, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.match(renderer, /\["http:","https:"\]\.includes\(url\.protocol\)/);
  assert.match(source, /renderChatMarkdown\(body,typeof meta\.answer==="string"/);
  assert.match(source, /renderChatMarkdown\(item\.querySelector\("\.message-body"\),message\.content\)/);
});

test('a paused run says it waits for approval and is never reported as finished', () => {
  const verdictSource = source.slice(source.indexOf('function turnVerdict'), source.indexOf('const GLOBAL_STATE_TEXT'));
  const turnVerdict = new Function(verdictSource + '\nreturn turnVerdict;')();
  assert.deepEqual(turnVerdict({ status: 'awaiting_approval' }), { state: 'waiting', text: 'Väntar på ditt godkännande' });
  assert.deepEqual(turnVerdict({ status: 'awaiting_input' }), { state: 'waiting', text: 'Väntar på ditt val' });
  assert.deepEqual(turnVerdict({ status: 'blocked' }), { state: 'error', text: 'Körningen stoppades' });
  assert.deepEqual(turnVerdict({ status: 'blocked', reason: 'COST_CEILING_EXCEEDED' }), { state: 'warning', text: 'Pausad · arbetet finns kvar' });
  assert.deepEqual(turnVerdict({ status: 'completed' }), { state: 'success', text: 'Klart' });
  assert.deepEqual(turnVerdict({ status: 'completed' }, { recovered: true }), { state: 'success', text: 'Klart · hämtat efter avbrott' });
  assert.equal(turnVerdict({ status: 'completed', projectOutcome: { status: 'not_run' } }).state, 'warning');
  assert.equal(turnVerdict({ status: 'completed', projectOutcome: { status: 'failed' } }).state, 'error');
  assert.equal(turnVerdict({ status: 'failed' }).state, 'error');
  assert.equal(turnVerdict({ status: 'completed', projectOutcome: { status: 'passed' } }, { game: true }).text, 'Spelet är byggt och speltestat');
  assert.equal(turnVerdict({ status: 'completed', projectOutcome: { status: 'passed' } }).text, 'Byggt och testat');
});

test('Studio consumes server heartbeats and says so on the turn line when the server goes quiet', () => {
  assert.match(source, /else if\(event===\"heartbeat\"\)onHeartbeat\?\.\(payload\)/);
  assert.match(source, /onHeartbeat:\(\)=>noteTurnSignal\(assistant\)/);
  assert.match(source, /const stale=silent>35_000/);
  assert.match(source, /"ingen signal på "/);
});

test('Studio auto-opens the exact signed build artifact even while gameplay verification is still incomplete', () => {
  assert.match(source, /artifactPreviewUrl/);
  assert.match(source, /showProjectPreview\(meta\.workspaceRevision,outcome\.artifactPreviewUrl\)/);
  assert.match(source, /url\.origin===location\.origin&&url\.pathname\.startsWith\(prefix\)/);
  assert.match(source, /Öppnar byggd version/);
});

test('Studio opens the signed build artifact as soon as its SSE event arrives', () => {
  assert.match(source, /else if\(event===\"artifact\"\)onArtifact\?\.\(payload\)/);
  assert.match(source, /onArtifact:payload=>\{if\(typeof payload\?\.artifactUrl===\"string\"\)\{assistant\._gameArtifactUrl=payload\.artifactUrl;showProjectPreview\(null,payload\.artifactUrl\);\}\}/);
  assert.match(source, /const hasRevision=Number\.isSafeInteger\(revision\)&&revision>=1/);
  assert.match(source, /url\.origin===location\.origin&&url\.pathname\.startsWith\(prefix\)/);
});
test('built artifact preview reports ready state and runtime errors to the Studio', () => {
  assert.match(source, /event\.data\.artifact===true/);
  assert.match(source, /Byggd spelversion · hämtar livebild/);
  assert.match(source, /Byggd förhandsvisning öppen/);
});

test('artifact canvas capture failure does not hide an otherwise open game preview', () => {
  assert.match(source, /event\.data\.artifact===true\)setPreviewState\("Byggd spelversion öppen · skärmbild ej tillgänglig","warning"\)/);
});

test('the stream is released as soon as the final answer arrives', () => {
  assert.match(source, /if\(finished\)\{reader\.cancel\(\)\.catch\(\(\)=>\{\}\);return;\}/);
});

test('approval card speaks plain Swedish, folds the JSON away and offers Avvisa', () => {
  const card = source.slice(source.indexOf('function renderOwnerApproval'), source.indexOf('function renderSourceCheck'));
  assert.match(card, /textContent="Avvisa"/);
  assert.match(card, /permitUrl\+"\/deny"/);
  assert.match(card, /textContent="Tekniska detaljer"/);
  assert.match(card, /details\.append\(detailsSummary,detail,digest\)/);
  assert.doesNotMatch(card, /ÄGARGODKÄNNANDE|SHA-256 ·/);
  assert.match(source, /supersedeOwnerApprovals\("new_message",\{deny:true\}\)/);
});

test('a dropped connection is recovered into the same bubble without unlocking the composer', () => {
  const recover = source.slice(source.indexOf('async function recoverDroppedTurn'), source.indexOf('$("#commandForm").addEventListener("submit"'));
  assert.match(recover, /findTurnAnswer\(state\.messages,message\)/);
  assert.match(recover, /MISSION_RUN_ALREADY_ACTIVE/);
  assert.match(recover, /RECOVERY_WINDOW_MS=4\*60_000/);
  assert.doesNotMatch(recover, /input\.disabled=false|classList\.remove\("busy"\)/);
});

test('turn steps describe the actual work and never the plumbing around it', () => {
  assert.doesNotMatch(html, /Kontrollerar spelet|runProgress|agentActivityTemplate/);
  assert.match(source, /search_web:s=>s\?"Söker: "\+s:"Söker på webben"/);
  assert.match(source, /web_read:s=>s\?"Läser "\+s:"Läser en webbsida"/);
  const quiet = source.slice(source.indexOf('const TURN_QUIET_PHASES'), source.indexOf('const BUILD_STAGE_TEXT'));
  for (const phase of ['agent_start', 'mission_run_started', 'project_memory', 'persistence', 'mission_run_completed', 'model_completed']) {
    assert.match(quiet, new RegExp('"' + phase + '"'), phase + ' must stay out of the chat');
  }
  const handlers = source.slice(source.indexOf('function turnStreamHandlers'), source.indexOf('function addChatMessage'));
  assert.doesNotMatch(handlers, /onActivity/, 'live activity duplicates status and is not rendered');
  assert.match(source, /tool_complete \/ tool_issue own the outcome so a failed browser step stays one row/);
  assert.doesNotMatch(source, /if\(tone==="error"\)closeTurnSteps\(turn,li=>li\._group==="tool"&&\/\^\(browser_\|terminal\)\//);
});

test('one composer button is always the right action: Skicka, Stoppa or Klar', () => {
  assert.match(source, /const COMPOSER_LABELS=\{idle:"Skicka",stop:"Stoppa",stopping:"Stoppar…",locked:"Arbetar…",handoff:"Klar"\}/);
  assert.match(source, /if\(form\.dataset\.mode==="stop"\)\{stopActiveRun\(\);return;\}/);
  assert.doesNotMatch(html, /id="cancelRun"/, 'no second cancel button');
  assert.match(source, /stop\.textContent="Avbryt uppdraget"/, 'a waiting handoff can still be stopped from its card');
});

test('answers get the model\'s follow-up ideas, copy and retry, and drafts render live', () => {
  assert.match(source, /if\(assistant===\$\("#chatLog"\)\.lastElementChild\)renderSuggestions\(assistant,meta\.suggestions\)/);
  assert.match(source, /for\(const row of document\.querySelectorAll\("\.turn-suggestions"\)\)row\.remove\(\)/);
  assert.match(source, /iconButton\("turn-action","Kopiera svaret","copy"/);
  assert.match(source, /iconButton\("turn-action","Gör om","retry"/);
  assert.match(source, /iconButton\("message-edit","Redigera och skicka igen","edit"/);
  const draft = source.slice(source.indexOf('function appendDraft'), source.indexOf('function setPlainBody'));
  assert.match(draft, /requestAnimationFrame/);
  assert.match(draft, /\\\[\\\[/, 'a half-written suggestion line never shows');
});


test('chat spacing cleanup preserves Markdown code and URLs', () => {
 const start=source.indexOf('function normalizeChatSpacing(value){');
 const end=source.indexOf('\n/* While NyaNinja writes',start);
 assert.ok(start>=0&&end>start);
 const normalize=new Function(source.slice(start,end)+'\nreturn normalizeChatSpacing;')();
 assert.equal(normalize('Hej.Du är här,Nu fortsätter vi.'),'Hej. Du är här, Nu fortsätter vi.');
 assert.equal(normalize('`window.NyaKit` och `JSON.parse(value)`'),'`window.NyaKit` och `JSON.parse(value)`');
 const fenced='```js\nwindow.NyaKit.harness();\nJSON.parse(value);\n```';
 assert.equal(normalize(fenced),fenced);
 assert.equal(normalize('Läs https://example.COM/a.B före start.'),'Läs https://example.COM/a.B före start.');
});

test('the visible mission timer excludes browser owner handoff time',()=>{
 assert.match(source,/function setTurnClockPaused\(turn,paused,now=Date\.now\(\)\)/);
 assert.match(source,/function activeTurnElapsedMs\(turn,now=Date\.now\(\)\)/);
 assert.match(source,/setTurnClockPaused\(assistant\._turn,true\)/);
 assert.match(source,/setTurnClockPaused\(handoff\.assistant\?\._turn,false\)/);
 assert.match(source,/const parts=\[\],now=Date\.now\(\),elapsed=activeTurnElapsedMs\(turn,now\)/);
 assert.match(source,/formatDuration\(elapsed\)/);
 assert.match(source,/formatClock\(elapsed\)/);
});


test('browser handoff release is correlated to its durable handoff identity',()=>{
 assert.match(source,/body:JSON\.stringify\(\{message:text,handoffId:handoff\.handoffId\|\|undefined\}\)/);
 assert.match(source,/pendingHandoff=\{missionId:payload\.missionId\|\|activeMissionId,handoffId:payload\.handoffId\|\|null,assistant,card:panel\}/);
});

test('a resume that cannot continue says what happened and offers Continue again, never a promise that the answer appears by itself', async () => {
  const studio = await import('node:fs/promises').then(fs => fs.readFile(new URL('../demo/studio/studio.js', import.meta.url), 'utf8'));
  assert.equal(studio.includes('Det visas här automatiskt nästa gång du öppnar sessionen. Ingenting körs parallellt.'), false);
  assert.match(studio, /function showPausedRun\(assistant,pendingRun,failure=null\)/);
  assert.match(studio, /else if\(state\.pendingRun\?\.status==="resume"\)\{[\s\S]{0,260}showPausedRun\(assistant,[^;]*,error\)/);
  assert.match(studio, /MISSION_RUN_ALREADY_ACTIVE:"Den avbrutna körningen höll fortfarande sitt lås/);
});

test('explicit new game and project prompts switch to a clean project before the first write', () => {
  const start = source.indexOf('function requestsNewProject(');
  const end = source.indexOf('async function resumeFreshProjectDraft', start);
  assert.ok(start >= 0 && end > start);
  const detect = new Function(source.slice(start, end) + '\nreturn requestsNewProject;')();
  for (const prompt of ['Skapa ett nytt spel med en egen värld', 'Bygg ett nytt projekt från grunden', 'Create a new game for mobile', 'Make a new project', 'Jag vill göra ett nytt spel', 'Bygga ett nytt projekt']) {
    assert.equal(detect(prompt), true, prompt);
  }
  for (const prompt of ['Lägg till ett nytt spel-läge i det här spelet', 'Skapa en ny fiende i projektet', 'Fortsätt med mitt befintliga spel', 'Create a new game mode in this project']) {
    assert.equal(detect(prompt), false, prompt);
  }
  assert.match(source, /leftoverNamedProjectOnStartScreen\(\)/);
  assert.match(source, /promptNamesCurrentProject\(message\)/);
  const routeStart = source.indexOf('function leftoverNamedProjectOnStartScreen(');
  const routeEnd = source.indexOf('const missionStorageKey=', routeStart);
  const route = new Function('knownProjects','projectId','startScreenActive','activeMissionId','pendingHandoff','pendingScreenshot','requestsNewProject','startsFreshGameFromStartScreen','startNewProject','toast', source.slice(routeStart, routeEnd) + '\nreturn { leftoverNamedProjectOnStartScreen, promptNamesCurrentProject, startsIndependentWebMission, submitNewProjectPrompt };');
  for (const [fresh, mission, handoff, attachment, resumed, explicit, expected] of [
    [true,null,null,null,false,false,'switch'],
    [false,'m1',null,null,false,false,'switch'],
    [true,'m1',null,null,false,false,'switch'],
    [true,null,{},null,false,false,'keep'],
    [true,null,null,{},false,false,'blocked'],
    [true,null,null,null,true,false,'keep'],
    [false,'m1',null,null,false,true,'switch']
  ]) {
    const calls=[];
    const api=route(()=>[{id:'p1',title:'Askvakt'}],'p1',()=>fresh,mission,handoff,attachment,()=>explicit,()=>false,()=>calls.push('switch'),()=>calls.push('blocked'));
    assert.equal(api.submitNewProjectPrompt('Öppna apple.com/se',resumed),expected==='keep');
    assert.deepEqual(calls,expected==='keep'?[]:[expected]);
  }
  const calls = [];
  const api = route(() => [{ id: 'p1', title: 'Askvakt' }], 'p1', () => true, null, null, null, () => false, () => false, () => calls.push('switch'), () => calls.push('blocked'));
  assert.equal(api.leftoverNamedProjectOnStartScreen(), true);
  assert.equal(api.promptNamesCurrentProject('Fortsätt med Askvakt'), true);
  assert.equal(api.submitNewProjectPrompt('Fortsätt med Askvakt'), true);
  assert.deepEqual(calls, []);
  const freshStart = source.indexOf('function startsFreshGameFromStartScreen(');
  const freshEnd = source.indexOf('function leftoverNamedProjectOnStartScreen(', freshStart);
  assert.ok(freshStart >= 0 && freshEnd > freshStart);
  const startsFresh = new Function(
    'startScreenActive', 'knownProjects', 'projectId',
    source.slice(freshStart, freshEnd) + '\nreturn startsFreshGameFromStartScreen;'
  )(() => true, () => [{ id: 'p1', title: 'Askvakt' }], 'p1');
  assert.equal(startsFresh('Skapa ett originellt spel med en röd panda'), true);
  assert.equal(startsFresh('Create a new game mode in this project'), false);
  assert.equal(startsFresh('Fortsätt med mitt befintliga spel'), false);
  assert.equal(api.startsIndependentWebMission('Gå till apple.com och undersök startsidan'), true);
  assert.equal(api.startsIndependentWebMission('Fortsätt utveckla spelet'), false);
  assert.equal(api.startsIndependentWebMission('Förbättra Askvakt och lägg till en boss'), false);
  assert.equal(api.startsIndependentWebMission('Lägg till apple.com som länk i spelet'), false);
  assert.match(source, /function startScreenActive\(\)\{return !\$\("#chatLog"\)\?\.classList\.contains\("active"\);\}/);
  assert.match(source, /const title=startScreenActive\(\)\?"":stored;/);
  assert.match(source, /switchProject\(id,\{newChat:true,draft:prompt\}\)/);
  assert.match(source, /localStorage\.getItem\("nyaninja\.project\.v1"\)!==id/);
  assert.match(source, /pending\.projectId!==projectId/);
});

test('streamed assistant text follows the real response stream without a second typewriter delay', () => {
  const start = source.indexOf('function appendDraft(');
  const end = source.indexOf('/** Plain text for the body', start);
  const draft = source.slice(start, end);
  assert.match(draft, /requestAnimationFrame\(tick\)/);
  assert.match(draft, /body\._shown=raw\.length/);
  assert.doesNotMatch(draft, /Math\.ceil\(backlog/);
  assert.match(draft, /body\._shown=raw\.length/);
});


test('Studio shows only evaluated proof as a quiet expandable receipt', () => {
  assert.match(source, /function renderMissionProof\(assistant,progress\)/);
  assert.match(source, /function refreshMissionProof\(assistant,missionId\)/);
  assert.match(source, /\/progress/);
  assert.match(source, /x-nyaninja-project-key/);
  assert.match(source, /credentials:"same-origin"/);
  assert.match(source, /progress\.status!=="evaluated"/);
  assert.match(source, /meta\.projectOutcome\.status!=="not_applicable"/);
  assert.match(source, /function shouldRefreshMissionProof\(meta\)/);
  assert.match(source, /if\(shouldRefreshMissionProof\(meta\)\)refreshMissionProof\(assistant,activeMissionId\)/);
  assert.match(source, /renderMissionProof\(assistant,null\)/);
  assert.match(source, /const proofStates=\["verified","partial","in_progress","planned","blocked","not_planned"\]/);
  assert.match(source, /mission-proof-receipt/);
  assert.match(source, /summary\.textContent=verified\+" av "\+progress\.summary\.total\+" krav verifierade"/);
  assert.match(source, /name\.textContent=String\(item\.outcome/);
  assert.match(source, /previous\?\.remove\(\)/);
  assert.doesNotMatch(source, /Kravstatus kunde inte hämtas|Kravstatusen kunde inte hämtas|Kravbevis har ännu inte utvärderats/);
  assert.doesNotMatch(source, /mission-proof-card|mission-proof-note/);
});

test('Studio proof receipt is unboxed, collapsed by default and responsive', () => {
  assert.match(css, /\.mission-proof-receipt\s*\{/);
  assert.match(css, /\.mission-proof-receipt\s*>\s*summary/);
  assert.match(css, /\.mission-proof-list/);
  assert.doesNotMatch(css, /\.mission-proof-card/);
});

test('durable Runner settlements are rendered as visible chat steps, including successful verification', () => {
  assert.match(source, /"mission\.task_completed":"runner_task_completed"/);
  const start = source.indexOf('case "runner_task_completed":{');
  const end = source.indexOf('case "mission_run_resumed":', start);
  assert.ok(start >= 0 && end > start, 'Runner settlement handler is present');
  const handler = source.slice(start, end);
  assert.match(handler, /pick\("taskId"\)/);
  assert.match(handler, /pick\("runnerJobId"\)/);
  assert.match(handler, /addTurnStep\(turn,\{text,state:finishState,group:"runner-task:/);
  assert.match(handler, /return;/);
});

test('automatic continuation shows a truthful pause instead of a stuck working status', () => {
  const start = source.indexOf('function continuationStopState(');
  const end = source.indexOf('async function maybeContinueAuthorizedMission(', start);
  const state = new Function(source.slice(start, end) + '\nreturn continuationStopState;')();
  assert.deepEqual(state({ decision: { reason: 'MISSION_TASK_REQUIRES_VERIFICATION' } }), { label: 'Pausad · verifiering återstår', tone: 'warning' });
  assert.equal(state({ decision: { reason: 'ALL_MISSION_TASKS_VERIFIED' } }).tone, 'success');
  assert.equal(state({ error: 'MISSION_CONTINUATION_NOT_AUTHORIZED' }).label, 'Automatisk fortsättning pausad');
  assert.equal(state(null).tone, 'warning');
  assert.match(source, /settle\("done","Godkänt · uppdraget återupptaget\."\);void maybeContinueAuthorizedMission\(\)/);
  assert.match(source, /settle\("answered","Valet är sparat\. NyaNinja fortsätter i samma uppdrag\."\);void maybeContinueAuthorizedMission\(\)/);
});

test('locked continuation stream fails closed on a conflicting mission frame', () => {
  const start = source.indexOf('async function consumeChatResponse(');
  const end = source.indexOf('function waitForReconnectChance(', start);
  const stream = source.slice(start, end);
  assert.match(stream, /if\(lockMission&&typeof payload\.missionId==="string"&&payload\.missionId!==missionId\)\{\s*liveCursor=null;throw new Error\("MISSION_CONTINUATION_STREAM_MISMATCH"\)/);
  assert.match(stream, /finally\{clearInterval\(stallTimer\);signal\?\.removeEventListener\("abort",abortStream\);reader\.cancel\(\)/);
});
