import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Script } from 'node:vm';

const html = await readFile(new URL('../demo/studio/index.html', import.meta.url), 'utf8');
const source = await readFile(new URL('../demo/studio/studio.js', import.meta.url), 'utf8');
const studio = html + '\n' + source;
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];

test('Studio external application script is deferred and parses as valid JavaScript', () => {
  assert.equal(scripts.length, 1, 'Studio should load one application asset');
  assert.match(html, /<script src="\.\/studio\.js" defer><\/script>/);
  assert.equal(scripts.filter(match => !/\bsrc\s*=/.test(match[0])).length, 0);
  assert.doesNotThrow(() => new Script(source, { filename: 'demo/studio/studio.js' }));
});

test('interrupted text missions recover automatically without a manual resume control', () => {
  assert.match(studio, /queueMicrotask\(\(\)=>resumeInterruptedChat\(pending,assistant\)\)/);
  assert.match(studio, /attempt<2/);
  assert.doesNotMatch(studio, /textContent="Återuppta körning"/);
  assert.match(studio, /recoveringMissionRunId/);
});

test('image-backed interrupted missions fail closed until the original image is attached again', () => {
  assert.match(studio, /pendingRun\.imageAttached/);
  assert.match(studio, /Originalbilden sparas inte i chattjournalen/);
});

test('recovered stream completion does not append the same assistant reply twice to chat context', () => {
  const recovered = source.slice(source.indexOf('onDone:meta=>finishChatResponse(assistant,body,meta,{recovered:true})') - 160,
    source.indexOf('onDone:meta=>finishChatResponse(assistant,body,meta,{recovered:true})') + 180);
  assert.match(recovered, /finishChatResponse/);
  assert.doesNotMatch(recovered, /chatHistory\.push/);
});

test('SSE frames received after the terminal done event cannot mutate or duplicate the completed turn', () => {
  const handle = source.slice(source.indexOf('const handle=frame=>'), source.indexOf('while(true){const {value,done}=await reader.read()', source.indexOf('const handle=frame=>')));
  assert.match(handle, /if\(finished\)return/);
  assert.match(handle, /finished=true;onDone\(payload\)/);
});
test('owner approval UI distinguishes an applied repair candidate from an approved-but-unapplied action', async () => {
  const source = await readFile(new URL('../demo/studio/studio.js', import.meta.url), 'utf8');
  assert.match(source, /data\.application\?\.status==="applied"/);
  assert.match(source, /Reparationskandidaten applicerades atomiskt/);
  assert.match(source, /data\.permit\.status==="consumed"/);
  assert.match(source, /Fortsätt med bygge och verifiering/);
  assert.match(source, /Bygg om den applicerade reparationskandidaten/);
  assert.match(source, /gameplay-verifiering mot exakt det nya artifact-digestet/);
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
  const complete = source.slice(source.indexOf('function completeRunProgress'), source.indexOf('function addChatMessage'));
  assert.match(complete, /meta\?\.status==="awaiting_approval"[\s\S]*Väntar på ditt godkännande[\s\S]*return;/);
  assert.match(complete, /meta\?\.status==="blocked"/);
});

test('Studio consumes server heartbeats and visibly distinguishes active from stale execution', () => {
  assert.match(source, /else if\(event===\"heartbeat\"\)onHeartbeat\?\.\(payload\)/);
  assert.match(source, /onHeartbeat:\(\)=>noteRunHeartbeat\(\)/);
  assert.match(source, /function noteRunHeartbeat\(\)/);
  assert.match(source, /age>35_000\?\"stale\":\"active\"/);
  assert.match(html, /id=\"runHeartbeat\" class=\"run-heartbeat\"/);
});

test('Studio auto-opens the exact signed build artifact even while gameplay verification is still incomplete', () => {
  assert.match(source, /artifactPreviewUrl/);
  assert.match(source, /showProjectPreview\(meta\.workspaceRevision,outcome\.artifactPreviewUrl\)/);
  assert.match(source, /url\.origin===location\.origin&&url\.pathname\.startsWith\(prefix\)/);
  assert.match(source, /ÖPPNAR BYGGD SPELVERSION/);
});

test('built artifact preview reports ready state and runtime errors to the Studio', () => {
  assert.match(source, /event\.data\.artifact===true/);
  assert.match(source, /BYGGD SPELVERSION · HÄMTAR LIVEBILD/);
  assert.match(source, /BYGGD FÖRHANDSVISNING ÖPPEN/);
});

test('artifact canvas capture failure does not hide an otherwise open game preview', () => {
  assert.match(source, /event\.data\.artifact===true\)setPreviewState\("BYGGD SPELVERSION ÖPPEN · SKÄRMBILD EJ TILLGÄNGLIG","warning"\)/);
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

test('run progress labels follow the actual work instead of assuming a game', () => {
  assert.doesNotMatch(html, /Kontrollerar spelet/);
  assert.match(source, /web:\{understand:"Förstår frågan",build:"Söker och läser källor"/);
  assert.match(source, /game:\{[^}]*verify:"Speltestar spelet"/);
});
