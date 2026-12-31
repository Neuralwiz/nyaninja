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
  assert.equal(scripts.length, 7, 'Studio loads Sonic, workspace sync, journal progress, application, finance, Asset Library and credits scripts');
  assert.match(html, /<script type="module" src="\.\/sonic\.js"><\/script>/);
  assert.match(html, /<script src="\.\/workspace-sync\.js" defer><\/script>/);
  assert.match(html, /<script src="\.\/studio-journal-progress\.js" defer><\/script>/);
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
  assert.deepEqual(turnVerdict({ status: 'blocked', reason: 'SOURCE_NOT_READ' }), { state: 'warning', text: 'Källan lästes inte' });
  assert.deepEqual(turnVerdict({ status: 'blocked', reason: 'COST_CEILING_EXCEEDED' }), { state: 'warning', text: 'Pausad · arbetet finns kvar' });
  assert.deepEqual(turnVerdict({ status: 'blocked', reason: 'ZERO_CREDITS' }), { state: 'warning', text: 'Pausad · arbetet finns kvar' });
  assert.deepEqual(turnVerdict({ status: 'completed' }), { state: 'warning', text: 'Klart men inte oberoende verifierat' });
  assert.deepEqual(turnVerdict({ status: 'completed', projectOutcome: { status: 'not_applicable', nextStep: 'review_pull_request' } }), { state: 'warning', text: 'Klart men inte oberoende verifierat · Pull request väntar på granskning' });
  assert.deepEqual(turnVerdict({ status: 'completed_with_caveat', projectOutcome: { status: 'not_applicable', nextStep: 'diagnose' } }), { state: 'warning', text: 'Klart men inte oberoende verifierat · Nästa: åtgärda den misslyckade kontrollen' });
  assert.deepEqual(turnVerdict({ status: 'completed', deliveryStatus: 'blocked' }), { state: 'warning', text: 'Ofullständigt · obligatoriskt arbete återstår' });
  assert.deepEqual(turnVerdict({ status: 'completed_with_caveat', planOpenCount: 1 }), { state: 'warning', text: 'Ofullständigt · obligatoriskt arbete återstår' });
  assert.deepEqual(turnVerdict({ status: 'completed_with_caveat', progress: { openPlanSteps: 1 } }), { state: 'warning', text: 'Ofullständigt · obligatoriskt arbete återstår' });
  assert.deepEqual(turnVerdict({ status: 'completed' }, { recovered: true }), { state: 'warning', text: 'Klart men inte oberoende verifierat · hämtat efter avbrott' });
  assert.equal(turnVerdict({ status: 'completed', outcomeVerification: 'passed', deliveryStatus: 'verified', receiptCount: 2 }).text, 'Verifierat klart');
  assert.equal(turnVerdict({ status: 'completed', outcomeVerification: 'passed', deliveryStatus: 'verified', receiptCount: 0 }).state, 'warning');
  assert.equal(turnVerdict({ status: 'completed', outcomeVerification: 'not_run', receipts: [{ kind: 'tool', name: 'observe_worker_health' }] }).state, 'warning');
  assert.match(turnVerdict({ status: 'completed', outcomeVerification: 'not_run', receiptCount: 1 }).text, /inte oberoende verifierat/);
  assert.equal(turnVerdict({ status: 'completed', outcomeVerification: 'failed', receipts: [{ kind: 'verification' }] }).state, 'error');
  assert.equal(turnVerdict({ status: 'completed', outcomeVerification: 'not_run' }).state, 'warning');
  assert.equal(turnVerdict({ status: 'completed', outcomeVerification: 'not_run', receiptCount: 0 }).state, 'warning');
  assert.equal(turnVerdict({ status: 'cancelled' }).text, 'Avbrutet');
  assert.equal(turnVerdict({ status: 'completed', projectOutcome: { status: 'not_run' } }).state, 'warning');
  assert.equal(turnVerdict({ status: 'completed', projectOutcome: { status: 'failed' } }).state, 'error');
  assert.equal(turnVerdict({ status: 'failed' }).state, 'error');
  assert.equal(turnVerdict({ status: 'completed', outcomeVerification: 'passed', receiptCount: 2, projectOutcome: { status: 'passed' } }, { game: true }).text, 'Spelet är byggt och speltestat');
  assert.equal(turnVerdict({ status: 'completed', outcomeVerification: 'passed', receiptCount: 2, projectOutcome: { status: 'passed' } }).text, 'Byggt och testat');
  assert.equal(turnVerdict({ status: 'completed', projectOutcome: { status: 'passed' } }).state, 'warning');
});

test('Studio restore uses the same saved verdict fields as the live done event', () => {
  assert.match(source, /lastAssistant\._savedDeliveryStatus=typeof message\.deliveryStatus==="string"\?message\.deliveryStatus:null/);
  assert.match(source, /lastAssistant\._savedProjectOutcome=message\.projectOutcome&&typeof message\.projectOutcome==="object"\?message\.projectOutcome:null/);
  assert.match(source, /projectOutcome:lastAssistant\._savedProjectOutcome/);
  assert.match(source, /reason:lastAssistant\._savedReason/);
  assert.match(source, /if\(activity\.length\|\|lastAssistant\._savedStatus\)/);
});

test('Studio consumes server heartbeats and says so on the turn line when the server goes quiet', () => {
  assert.match(source, /else if\(event===\"heartbeat\"\)onHeartbeat\?\.\(payload\)/);
  assert.match(source, /onHeartbeat:\(\)=>\{if\(ownsStream\(\)\)noteTurnSignal\(assistant\);\}/);
  assert.match(source, /const stale=silent>35_000,quiet=!stale&&idle>25_000/);
  assert.match(source, /"Ingen anslutningssignal på "/);
  assert.match(source, /"Inget nytt arbetssteg på "/);
  assert.ok(source.includes('quiet?"Väntar på nytt steg'), 'quiet state is distinct from working');
  assert.match(source, /function noteTurnProgress\(item\)/);
});

test('Studio auto-opens the exact signed build artifact even while gameplay verification is still incomplete', () => {
  assert.match(source, /artifactPreviewUrl/);
  assert.match(source, /showProjectPreview\(meta\.workspaceRevision,outcome\.artifactPreviewUrl\)/);
  assert.match(source, /url\.origin!==allowed/);
  assert.match(source, /Öppnar byggd version/);
});

test('Studio opens the signed build artifact as soon as its SSE event arrives', () => {
  assert.match(source, /else if\(event===\"artifact\"\)onArtifact\?\.\(payload\)/);
  assert.match(source, /projectArtifactUrl\(payload\?\.artifactUrl,digest\)/);
  assert.match(source, /if\(!studioDismissed\)showProjectPreview\(null,url\)/);
  assert.match(source, /const hasRevision=Number\.isSafeInteger\(revision\)&&revision>=1/);
  assert.match(source, /url\.origin!==allowed/);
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
  assert.match(recover, /loadAllMissionChat\(activeMissionId,signal\)/);
  assert.match(recover, /RECOVERY_WINDOW_MS=4\*60_000/);
  assert.doesNotMatch(recover, /method:"POST"|\/api\/chat|streamChat\(/);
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
  assert.match(studio, /else if\(state\.pendingRun\?\.status==="resume"\)\{[\s\S]{0,420}showPausedRun\(assistant,[^;]*,error\)/);
  assert.match(studio, /MISSION_RUN_ALREADY_ACTIVE:"Den avbrutna körningen höll fortfarande sitt lås/);
  assert.match(studio, /failure\?\.code\|\|pendingRun\?\.reason/);
  assert.match(studio, /LIVE_RUN_FAILED:"Körningen misslyckades innan den blev klar/);
  assert.match(studio, /LIVE_RUN_NOT_FOUND:"Den live-körningen finns inte längre på servern/);
  assert.match(studio, /detail\.error\|\|\(attach&&\(response\.status===404\|\|response\.status===410\)\?"LIVE_RUN_NOT_FOUND"/);
  assert.match(studio, /LIVE_RUN_ENDED/);
  assert.match(studio, /pending\.live===true/);
  assert.match(studio, /showPausedRun\(assistant,state\.pendingRun,failure\)/);
});

test('Studio restore follows a live pending run and still offers Continue after pause, failure, end, or a live 404', () => {
  assert.match(source, /if\(pending\.live===true\)\{/);
  assert.match(source, /setTurnLive\(assistant\._turn,"Arbetar"\)/);
  assert.match(source, /\["LIVE_RUN_ENDED","LIVE_RUN_FAILED","LIVE_RUN_PAUSED"\]\.includes\(error\?\.code\)/);
  assert.match(source, /showPausedRun\(assistant,state\.pendingRun\?\.status==="resume"/);
  assert.match(source, /showPausedRun\(assistant,state\.pendingRun,failure\)/);
  assert.match(source, /showPausedRun\(assistant,state\.pendingRun,error\);return;/);
  assert.match(source, /resumeButton\.textContent=needsImage\?"Fortsätt i en ny chatt":"Fortsätt uppdraget"/);
  const attach = source.slice(source.indexOf('async function attachIfLive('), source.indexOf('async function resumeInterruptedChat('));
  assert.match(attach, /if\(!response\.ok\)\{/);
  assert.match(attach, /LIVE_RUN_PAUSED","LIVE_RUN_FAILED","LIVE_RUN_ENDED","LIVE_RUN_NOT_FOUND"/);
  assert.match(attach, /pendingRun\?\.live===true\|\|assistant\._turn\?\.state==="working"/);
  assert.match(attach, /showPausedRun\(assistant,\{\.\.\.pendingRun,reason:pendingRun\?\.reason\|\|code\},failure\)/);
  const paused = source.slice(source.indexOf('function showPausedRun('), source.indexOf('async function attachIfLive('));
  assert.match(paused, /if\(!assistant\._turn\)createTurn\(assistant,\{live:false\}\)/);
  assert.match(paused, /finishTurn\(assistant,/);
});

test('explicit new game and project prompts switch to a clean project before the first write', () => {
  const start = source.indexOf('function requestsNewProject(');
  const creationEnd = source.indexOf('let resumingFreshProjectDraft', start);
  assert.ok(start >= 0 && creationEnd > start);
  // Extract both classifiers; requestsNewGameCreation calls helpers that are injected below for route tests.
  const detectBundle = source.slice(start, creationEnd);
  const detectNewProject = new Function(detectBundle + '\nfunction continuesCurrentProject(){return false;} function promptNamesCurrentProject(){return false;} function repairsCurrentGame(){return false;}\nreturn requestsNewProject;')();
  const detectNewGame = new Function(detectBundle + '\nfunction continuesCurrentProject(){return false;} function promptNamesCurrentProject(){return false;} function repairsCurrentGame(){return false;}\nreturn requestsNewGameCreation;')();
  for (const prompt of ['Skapa ett nytt spel med en egen värld', 'Bygg ett nytt projekt från grunden', 'Create a new game for mobile', 'Make a new project', 'Jag vill göra ett nytt spel', 'Bygga ett nytt projekt']) {
    assert.equal(detectNewProject(prompt), true, prompt);
  }
  for (const prompt of ['Lägg till ett nytt spel-läge i det här spelet', 'Skapa en ny fiende i projektet', 'Fortsätt med mitt befintliga spel', 'Create a new game mode in this project']) {
    assert.equal(detectNewProject(prompt), false, prompt);
  }
  for (const prompt of ['Skapa ett Diablo-liknande spel', 'Skapa ett snyggt roligt diablo liknande spel', 'Create a cozy farming game', 'Utveckla ett diablo-liknande spel']) {
    assert.equal(detectNewGame(prompt), true, prompt);
  }
  for (const prompt of ['Skapa en riktigt snygg modell av en slutboss som skulle passa i ett Diablo-liknande spel.', 'Gör honom dubbelt så stor och ge honom fyra armar.']) {
    assert.equal(detectNewGame(prompt), false, prompt);
  }
  assert.match(source, /leftoverNamedProjectOnStartScreen\(\)/);
  assert.match(source, /promptNamesCurrentProject\(message\)/);
  const routeStart = source.indexOf('function refersToCurrentGame(');
  const routeEnd = source.indexOf('const missionStorageKey=', routeStart);
  const route = new Function('knownProjects','projectId','startScreenActive','activeMissionId','pendingHandoff','pendingScreenshot','requestsNewProject','requestsNewGameCreation','startsFreshGameFromStartScreen','previewSessionActive','startNewProject','toast', source.slice(routeStart, routeEnd) + '\nreturn { leftoverNamedProjectOnStartScreen, promptNamesCurrentProject, continuesCurrentProject, startsIndependentWebMission, submitNewProjectPrompt };');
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
    const api=route(()=>[{id:'p1',title:'Askvakt'}],'p1',()=>fresh,mission,handoff,attachment,()=>explicit,()=>false,()=>false,()=>false,()=>calls.push('switch'),()=>calls.push('blocked'));
    assert.equal(api.submitNewProjectPrompt('Öppna apple.com/se',resumed),expected==='keep');
    assert.deepEqual(calls,expected==='keep'?[]:[expected]);
  }
  const calls = [];
  const api = route(() => [{ id: 'p1', title: 'Askvakt' }], 'p1', () => true, null, null, null, () => false, () => false, () => false, () => false, () => calls.push('switch'), () => calls.push('blocked'));
  assert.equal(api.leftoverNamedProjectOnStartScreen(), true);
  assert.equal(api.promptNamesCurrentProject('Fortsätt med Askvakt'), true);
  assert.equal(api.submitNewProjectPrompt('Fortsätt med Askvakt'), true);
  assert.equal(api.submitNewProjectPrompt('Fortsätt utveckla spelet. Fixa storleken på karaktärerna, ta bort den rosa bakgrunden och förbättra striderna.'), true);
  assert.equal(api.submitNewProjectPrompt('Fixa det där rosa som syns i spelet'), true);
  assert.deepEqual(calls, []);
  assert.equal(api.submitNewProjectPrompt('Build a landing page with a blue background'), false);
  assert.equal(api.submitNewProjectPrompt('What makes a game interesting?'), false);
  assert.deepEqual(calls, ['switch','switch']);
  // A Diablo-like request must fork even when Askvakt is open with chat/mission/preview.
  const diabloCalls = [];
  const diabloApi = route(() => [{ id: 'p1', title: 'Askvakt' }], 'p1', () => false, 'm1', null, null, () => false, () => true, () => false, () => true, () => diabloCalls.push('switch'), () => diabloCalls.push('blocked'));
  assert.equal(diabloApi.submitNewProjectPrompt('Skapa ett Diablo-liknande spel'), false);
  assert.deepEqual(diabloCalls, ['switch']);
  const websiteCalls = [];
  const websiteApi = route(() => [{ id: 'p1', title: 'Askvakt' }], 'p1', () => false, 'm1', null, null, () => false, () => false, () => false, () => true, () => websiteCalls.push('switch'), () => websiteCalls.push('blocked'));
  assert.equal(websiteApi.submitNewProjectPrompt('Skapa en hemsida med blå bakgrund'), false);
  assert.deepEqual(websiteCalls, ['switch']);
  assert.equal(websiteApi.submitNewProjectPrompt('Lägg till en hemsida-länk i spelet'), true);
  assert.deepEqual(websiteCalls, ['switch']);
  const previewCalls = [];
  const previewApi = route(() => [{ id: 'p1', title: 'The Ashen Crown' }], 'p1', () => true, null, null, null, () => false, () => false, () => false, () => true, () => previewCalls.push('switch'), () => previewCalls.push('blocked'));
  assert.equal(previewApi.submitNewProjectPrompt('Bygg en enkel startsida'), false);
  assert.deepEqual(previewCalls, ['switch']);
  assert.equal(previewApi.submitNewProjectPrompt('Vad står det för huvudrubrik på https://example.com?'), false);
  assert.deepEqual(previewCalls, ['switch', 'switch']);
  assert.equal(previewApi.submitNewProjectPrompt('Kontrollera min anslutna GitHub-identitet och hämta senaste commit på main i Neuralwiz/nyaninja.'), false);
  assert.deepEqual(previewCalls, ['switch', 'switch', 'switch']);
  assert.equal(previewApi.submitNewProjectPrompt('Lägg till github.com/example/repo som länk i spelet'), true);
  assert.deepEqual(previewCalls, ['switch', 'switch', 'switch']);
  const freshStart = source.indexOf('function startsFreshGameFromStartScreen(');
  const freshEnd = source.indexOf('function leftoverNamedProjectOnStartScreen(', freshStart);
  assert.ok(freshStart >= 0 && freshEnd > freshStart);
  const startsFresh = new Function(
    'startScreenActive', 'knownProjects', 'projectId', 'requestsNewGameCreation',
    source.slice(freshStart, freshEnd) + '\nreturn startsFreshGameFromStartScreen;'
  )(() => true, () => [{ id: 'p1', title: 'Askvakt' }], 'p1', detectNewGame);
  assert.equal(startsFresh('Skapa ett originellt spel med en röd panda'), true);
  assert.equal(startsFresh('Create a new game mode in this project'), false);
  assert.equal(startsFresh('Fortsätt med mitt befintliga spel'), false);
  assert.equal(api.startsIndependentWebMission('Gå till apple.com och undersök startsidan'), true);
  assert.equal(api.startsIndependentWebMission('Fortsätt utveckla spelet'), false);
  assert.equal(api.startsIndependentWebMission('Förbättra Askvakt och lägg till en boss'), false);
  assert.equal(api.startsIndependentWebMission('Lägg till apple.com som länk i spelet'), false);
  assert.match(source, /function startScreenActive\(\)\{return !\$\("#chatLog"\)\?\.classList\.contains\("active"\);\}/);
  assert.match(source, /const title=stored;/);
  assert.match(source, /switchProject\(id,\{newChat:true,draft:prompt\}\)/);
  assert.match(source, /function missionBoundToOtherProject\(missionId\)/);
  assert.match(source, /A leftover Mission id from another/);
  assert.match(source, /localStorage\.getItem\("nyaninja\.project\.v1"\)!==id/);
  assert.match(source, /pending\.projectId!==projectId/);
  assert.match(source, /if\(!image&&previewSessionActive\(\)&&\(continuesCurrentProject\(message\)\|\|refersToCurrentGame\(message\)\)\)\{\s*image=await captureOpenPreviewShot\(\);/);
  assert.match(source, /if\(projectId!==captureContext\.projectId\|\|activeMissionId!==captureContext\.missionId\|\|previewGeneration!==captureContext\.generation\)\{\s*setComposerBusy\(false\);return;/);
  assert.match(source, /if\(pendingScreenshot\)image=pendingScreenshot;/);
  assert.match(source, /if\(previewSessionActive\(\)\)\{setPlayChatOpen\(true\);return;\}/);
});

test('rebuilding an open game preserves the phone chat state and refreshes controls on resize', () => {
  assert.match(source, /function previewBelongsToCurrentProject\(\)\{\s*return previewProjectId===projectId&&previewSessionActive\(\);\s*\}/);
  assert.match(source, /const keepPlayChat=previewBelongsToCurrentProject\(\)&&\$\("#studio"\)\.classList\.contains\("play-chat-open"\)/);
  assert.match(source, /if\(playChatViewportIsPhone\(\)\)setPlayChatOpen\(keepPlayChat\)/);
  assert.match(source, /mobileChatQuery\.addEventListener\("change",\(\)=>/);
});

test('live game capture only accepts an exact in-flight request, never a cached or late frame', async () => {
  const start = source.indexOf('let previewCapture=null,previewGeneration=0;');
  const end = source.indexOf('/** A preview error', start);
  const sent = [];
  const frame = { src: 'https://example.test/preview?revision=1', contentWindow: { postMessage: message => sent.push(message) } };
  let live = false;
  const preview = { classList: { contains: name => name === 'browser-live' && live } };
  let timer = null, serial = 0;
  const api = new Function('$', 'previewSessionActive', 'crypto', 'setTimeout', 'clearTimeout', source.slice(start, end) + '\nreturn { captureOpenPreviewShot,acceptPreviewCapture,cancelPreviewCapture,change:()=>{previewGeneration++;cancelPreviewCapture();} };')(
    selector => selector === '#projectPreview' ? preview : frame, () => true, { randomUUID: () => 'request-' + ++serial }, callback => (timer = callback, 1), () => { timer = null; });
  const image = 'data:image/jpeg;base64,AA==';
  const first = api.captureOpenPreviewShot();
  assert.equal(api.acceptPreviewCapture({ type: 'nyaninja.preview.screenshot', image }), false);
  assert.equal(api.acceptPreviewCapture({ type: 'nyaninja.preview.screenshot', image, captureId: sent[0].captureId }), true);
  assert.equal(await first, image);
  const second = api.captureOpenPreviewShot();
  assert.equal(api.acceptPreviewCapture({ type: 'nyaninja.preview.screenshot', image, captureId: sent[0].captureId }), false);
  timer();
  assert.equal(await second, null, 'timeout may not use the preceding screenshot');
  const third = api.captureOpenPreviewShot();
  api.change();
  assert.equal(await third, null, 'revision change cancels pending capture');
  const fourth = api.captureOpenPreviewShot();
  assert.equal(api.acceptPreviewCapture({ type: 'nyaninja.preview.capture_failed', captureId: sent[3].captureId }), true);
  assert.equal(await fourth, null);
  live = true;
  assert.equal(await api.captureOpenPreviewShot(), null);
  assert.equal(sent.length, 4, 'owner takeover never receives a game screenshot request');
});

test('mobile keyboard only accepts a single signed Cloudflare page target', () => {
  const start = source.indexOf('function liveKeyboardEndpoint(');
  const end = source.indexOf('const liveKeyboard=', start);
  const helpers = new Function(source.slice(start, end) + 'return { liveKeyboardEndpoint, normalizeBrowserLiveViewUrl };')();
  const valid = 'live.browser.run/api/devtools/browser/session-1/page/ABC123?jwt=test';
  const view = new URL('https://live.browser.run/ui/inspector?mode=devtools');
  view.searchParams.set('wss', valid);
  const normalized = helpers.normalizeBrowserLiveViewUrl(view.href);
  assert.equal(normalized?.pathname, '/ui/view');
  assert.equal(normalized?.searchParams.get('mode'), 'tab');
  assert.equal(normalized?.searchParams.get('wss'), valid);
  assert.equal(helpers.liveKeyboardEndpoint(normalized), 'wss://' + valid);
  assert.equal(helpers.normalizeBrowserLiveViewUrl('https://live.browser.run/session/smoke-token')?.href,
    'https://live.browser.run/session/smoke-token?mode=tab');
  for (const raw of [valid.replace('live.browser.run', 'live.browser.run.example'), valid.replace('live.browser.run', 'live.browser.run@other.example'),
    valid.replace('/page/ABC123', ''), valid.replace('/ABC123', '/..'), valid.replace('?jwt=test', ''), valid + '#fragment']) {
    const bad = new URL(view);
    bad.searchParams.set('wss', raw);
    assert.equal(helpers.liveKeyboardEndpoint(bad), null);
  }
  for (const suffix of ['&wss=another', '&ws=another']) assert.equal(helpers.liveKeyboardEndpoint(new URL(view.href + suffix)), null);
  view.hostname = 'other.example';
  assert.equal(helpers.liveKeyboardEndpoint(view), null);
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


test('workspace overview never launches a saved game or preview', () => {
  const body = source.split('openOverview(){')[1].split('},focusSearch()')[0];
  const calls = [];
  const run = new Function('panel', '$', 'setTab', body);
  run(() => ({}), () => ({hidden:true}), value => calls.push(value));
  run(() => ({}), () => ({hidden:false}), value => calls.push(value));
  assert.deepEqual(calls, ['files','progress']);
});


test('saved game autoplay is scoped to the explicitly selected project', () => {
  const line = source.split('\n').find(value => value.startsWith('try{const autoplay=Number('));
  const run = new Function('sessionStorage','projectId','setTimeout','showProjectPreview',line);
  for (const owner of ['other','current']) {
    const values = new Map([['nyaninja.autoplay','7'],['nyaninja.autoplay-project',owner]]);
    const calls = [];
    run({getItem:key=>values.get(key)??null,removeItem:key=>values.delete(key)},'current',fn=>fn(),(...args)=>calls.push(args));
    assert.equal(calls.length,owner==='current'?1:0);
    assert.equal(values.size,0);
  }
});


test('leaving workspace preview invalidates pending captures and diagnostics', () => {
  const body = source.split('function hidePreviewOverlay(){')[1].split('function setTab(next)')[0];
  assert.match(body, /previewGeneration\+\+;cancelPreviewCapture\(\);clearPreviewInspectionOffer\(\)/);
  assert.match(body, /clearTimeout\(runtimeErrorTimer\);pendingRuntimeError=null/);
});


test('Studio distinguishes cost and time exhaustion in live and replayed activity', () => {
  const helper = source.slice(source.indexOf('function turnBudgetText('), source.indexOf('/** Every streamed status'));
  const text = new Function(helper + '\nreturn turnBudgetText;')();
  assert.match(text('COST_CEILING_EXCEEDED'), /^Kostnadsgränsen/);
  assert.match(text('RUN_TIME_BUDGET'), /^Tiden/);
  assert.match(text(null), /^Körningsgränsen/);
  assert.ok(source.includes('text:turnBudgetText(pick("reason"))'));
});

 test('budget pause takes precedence over an unfinished project build verdict', () => {
  const verdictSource = source.slice(source.indexOf('function turnVerdict'), source.indexOf('const GLOBAL_STATE_TEXT'));
  const verdict = new Function(verdictSource + '\nreturn turnVerdict;')();
  assert.deepEqual(verdict({status:'blocked',reason:'COST_CEILING_EXCEEDED',projectOutcome:{status:'failed'}}), {state:'warning',text:'Pausad · arbetet finns kvar'});
  assert.deepEqual(verdict({status:'blocked',reason:'MODEL_TIMEOUT',projectOutcome:{status:'failed'}}), {state:'warning',text:'Pausad · arbetet finns kvar'});
  assert.equal(verdict({status:'failed',reason:'MODEL_TIMEOUT'}).state,'error');
  assert.equal(verdict({status:'completed',projectOutcome:{status:'failed'}}).state,'error');
});

test('all streamed Studio mutations are fenced to their originating project', () => {
  const handlers = source.slice(source.indexOf('function turnStreamHandlers'), source.indexOf('function addChatMessage'));
  assert.match(handlers, /const streamProjectId=projectId,streamAccessKey=projectAccessKey/);
  assert.match(handlers, /const ownsStream=\(\)=>projectId===streamProjectId&&projectAccessKey===streamAccessKey&&assistant\.isConnected/);
  for (const callback of ['onDelta', 'onStatus', 'onHeartbeat', 'onArtifact', 'onPlan', 'onApprovalRequired', 'onOwnerDecisionRequired', 'onReset', 'onHandoff', 'onScreenshot', 'onSources', 'onLedger', 'onAssetPack', 'onTerminalOutput', 'onDone']) {
    const lines = handlers.split('\n');
    const index = lines.findIndex(value => value.includes(callback + ':'));
    const line = lines.slice(index, index + 3).join(' ');
    assert.match(line, /ownsStream\(\)/, callback + ' must reject stale project events');
  }
});

test('workspace refresh ignores a late response from another project or an older revision', () => {
  const refresh = source.slice(source.indexOf('async function refresh(){'), source.indexOf('function bind(){'));
  assert.match(refresh, /const boundProjectId=projectId,boundAccessKey=projectAccessKey/);
  assert.match(refresh, /if\(projectId!==boundProjectId\|\|projectAccessKey!==boundAccessKey\)return;/);
  assert.match(refresh, /if\(Number\.isSafeInteger\(payload\?\.revision\)&&payload\.revision<workspaceRevision\)return;/);
});

test('a later paid turn resumes the confirmed Mission only while that conversation is open', () => {
  const ensure = source.slice(source.indexOf('function ensureActiveMissionId()'), source.indexOf('function announceMissionReplayContext()'));
  assert.match(ensure, /localStorage\.getItem\(missionConfirmationKey\)/);
  assert.match(ensure, /!missionBoundToOtherProject\(confirmed\)/);
  assert.match(ensure, /if\(!startScreenActive\(\)\)\{/);
  assert.match(source, /if\(!submitNewProjectPrompt\(message,resumedFreshProjectDraft\)\)return;\s*ensureActiveMissionId\(\);/);
});

test('a start-screen send does not silently resume the previously confirmed Mission', () => {
  const ensure = source.slice(source.indexOf('function ensureActiveMissionId()'), source.indexOf('function announceMissionReplayContext()'));
  assert.match(ensure, /startScreenActive/);
  assert.doesNotMatch(ensure, /a later paid turn must resume the/);
});

test('Studio lets the owner authorize up to five dollars on a new mission and shows spend separately', () => {
  assert.match(html, /id="missionBudgetSelect"/);
  assert.match(html, /Uppdragsbudget/);
  assert.match(html, /\$2 · standard/);
  assert.match(html, /\$5 · utökad/);
  assert.match(source, /authorizeMissionCostUsd/);
  assert.match(source, /missionBudgetSelect/);
  assert.match(source, /authorizedBudgetMicroUsd|budgetMicroUsd/);
  assert.match(source, /förbrukat/);
  assert.match(source, /reserverat/);
  assert.match(source, /osäkert/);
  assert.match(source, /kvar /);
  const stream = source.slice(source.indexOf('async function streamChat('), source.indexOf('async function continueOwnerRun('));
  assert.match(stream, /authorizeMissionCostUsd/);
  const continuation = source.slice(source.indexOf('async function continueOwnerRun('), source.indexOf('async function continueOwnerRun(') + 1800);
  assert.doesNotMatch(continuation, /authorizeMissionCostUsd/);
  for (const code of [
    'CHAT_MISSION_COST_AUTHORIZE_INVALID',
    'CHAT_MISSION_COST_AUTHORIZE_OWNER_REQUIRED',
    'CHAT_MISSION_COST_AUTHORIZE_UNAVAILABLE',
    'MISSION_COST_AUTHORIZE_AFTER_SPEND',
    'MISSION_COST_AUTHORIZE_CAPPED',
    'MISSION_COST_AUTHORIZE_LOCKED',
    'MISSION_COST_AUTHORIZE_PROJECT_MISMATCH',
    'MISSION_COST_AUTHORIZE_BELOW_CURRENT',
    'MISSION_COST_AUTHORIZE_MAX_EXCEEDED'
  ]) {
    assert.match(source, new RegExp(code + ':"[^"]+"'));
  }
  assert.match(source, /CHAT_MESSAGE_INVALID:"[^"]+"/);
  const guard = source.indexOf('if(message.length>4000)');
  assert.equal(guard > 0, true);
  assert.equal(guard < source.indexOf('if(!submitNewProjectPrompt(message,resumedFreshProjectDraft))return;'), true);
  assert.equal(guard < source.indexOf('nameCurrentProject(message);const firstMessage'), true);
  assert.equal(guard < source.indexOf('clearAttachment();input.value="";fitComposer();'), true);
  assert.match(source, /Högst 4000 tecken kan skickas/);
});

test('Studio remaining budget never exceeds the snapshot or budget minus displayed spend', () => {
  const start = source.indexOf('function displayedRemainingUsd(');
  const end = source.indexOf('function selectedAuthorizeMissionCostUsd(');
  assert.equal(start > 0 && end > start, true);
  const displayedRemainingUsd = new Function(source.slice(start, end) + '; return displayedRemainingUsd;')();
  assert.equal(displayedRemainingUsd(5, 5, 0.25, 0), 4.75);
  assert.equal(displayedRemainingUsd(5, 5, 0.25, 0.1), 4.65);
  assert.equal(displayedRemainingUsd(4.5, 5, 0.25, 0), 4.5);
  assert.equal(displayedRemainingUsd(5, 5, 6, 0), 0);
  assert.equal(displayedRemainingUsd(5, 5, 0.25, 0) <= 5 - 0.25, true);
  assert.match(source, /"kvar "\+\(Number\.isFinite\(displayedRemainingUsd\(\)\)/);
  const report = source.slice(source.indexOf('function reportCost('), source.indexOf('const STREAM_STALL_MS'));
  assert.match(report, /progress\.costUsd=payload\.runCostUsd/);
  assert.match(report, /progress\.costUsd=Math\.round\(\(progress\.costUsd\+costUsd\)\*10000\)\/10000/);
  assert.match(report, /applyMissionBudget\(payload\.missionBudget\)/);
});
