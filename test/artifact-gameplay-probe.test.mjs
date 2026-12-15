import test from 'node:test';
import assert from 'node:assert/strict';
import { buildArtifactGameplayProbeCode, summarizeArtifactGameplayProbe } from '../src/adapters/game/artifact-gameplay-probe.mjs';

const digest='a'.repeat(64);
const shot={type:'browser_screenshot',mediaType:'image/jpeg',data:Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0]),Buffer.alloc(96,7)]).toString('base64')};
const before={title:'Game',canvasCount:1,bodyText:'',pageErrors:[],consoleErrors:[],resourceErrors:[],failedImages:[],
  gameplayState:{player:{x:0,y:0},combat:{attacks:0},collisions:{count:0},progression:{xp:0}}};
const after={...before,gameplayState:{player:{x:2,y:0},combat:{attacks:1},collisions:{count:1},progression:{xp:10}}};
const result={status:'completed',result:{type:'artifact_gameplay_probe',initialInspection:before,finalInspection:after,
  initialScreenshot:shot,finalScreenshot:shot,actionTrace:[{type:'press',key:'ArrowRight',executed:true}]}};

test('gameplay probe binds source telemetry to a signed artifact and verifies the requested mechanics',()=>{
  const code=buildArtifactGameplayProbeCode('https://preview.example/game/index.html',[{type:'press',key:'ArrowRight'}]);
  assert.match(code,/__NYANINJA_GAMEPLAY__/);
  const customControlCode = buildArtifactGameplayProbeCode('https://preview.example/game/index.html',[{type:'press',key:'KeyJ'}]);
  assert.ok(customControlCode.includes('KeyJ'));
  assert.throws(() => buildArtifactGameplayProbeCode('https://preview.example/game/index.html',[{type:'press',key:'F12'}]), /BUILD_GAMEPLAY_PROBE_STEP_INVALID/);
  const observation=summarizeArtifactGameplayProbe(result,digest,123,['movement','combat','collision','progression']);
  assert.equal(observation.status,'passed');
  assert.equal(observation.verification,'passed');
  assert.equal(observation.scope,'signed-artifact-gameplay-contract');
  assert.equal(observation.gameplayContract.passed,4);
  assert.equal(observation.artifactDigest,digest);
});

test('missing gameplay telemetry remains not_run rather than a false pass',()=>{
  const noTelemetry={...result,result:{...result.result,initialInspection:{...before,gameplayState:null},finalInspection:{...after,gameplayState:null}}};
  const observation=summarizeArtifactGameplayProbe(noTelemetry,digest,123,['movement']);
  assert.equal(observation.status,'not_run');
  assert.equal(observation.verification,'not_run');
});

test('a state delta without complete browser evidence cannot be promoted to gameplay passed',()=>{
  const incomplete={...result,result:{...result.result,finalScreenshot:null}};
  const observation=summarizeArtifactGameplayProbe(incomplete,digest,123,['movement']);
  assert.equal(observation.status,'not_run');
  assert.equal(observation.gameplayContract.status,'not_run');
});


test('gameplay probe can click the real restart control and inspect intermediate score/collision state',()=>{
  const code=buildArtifactGameplayProbeCode('https://preview.example/game/index.html',[
    {type:'press',key:'ArrowRight',durationMs:40},
    {type:'press',key:'ArrowRight',durationMs:40},
    {type:'click',target:'restart'}
  ]);
  assert.match(code,/GAMEPLAY_PROBE_RESTART_CONTROL_NOT_FOUND/);
  assert.match(code,/data-nyaninja-action/);
  assert.doesNotMatch(code,/#restartButton|starta om|börja om|spela igen|omstart|play again|try again/);
  const initial={...before,gameplayState:{player:{x:0,y:0},score:{value:0},collisions:{count:0},game:{restartCount:0}}};
  const collected={...before,gameplayState:{player:{x:2,y:0},score:{value:1},collisions:{count:1},game:{restartCount:0}}};
  const restarted={...before,gameplayState:{player:{x:0,y:0},score:{value:0},collisions:{count:1},game:{restartCount:1}}};
  const observed=summarizeArtifactGameplayProbe({
    status:'completed',
    result:{type:'artifact_gameplay_probe',initialInspection:initial,finalInspection:restarted,
      stateTrace:[{index:0,gameplayState:collected.gameplayState},{index:2,gameplayState:restarted.gameplayState}],
      initialScreenshot:shot,finalScreenshot:shot,
      actionTrace:[{index:0,type:'press',key:'ArrowRight',executed:true},{index:1,type:'click',target:'restart',executed:true}]}
  },digest,123,['movement','collision','score','restart']);
  assert.equal(observed.status,'passed');
  assert.equal(observed.gameplayContract.passed,4);
});

test('gameplay probe program compiles and reads bare Browser Run CDP results', async () => {
  const { buildArtifactGameplayProbeCode, isProjectResourceError } = await import('../src/adapters/game/artifact-gameplay-probe.mjs');
  const code = buildArtifactGameplayProbeCode('https://nyaninja.example/v1/projects/p/artifacts/a/t/dist/index.html',
    [{ type: 'press', key: 'ArrowRight' }, { type: 'click', target: 'restart' }]);
  assert.doesNotThrow(() => new Function('browser', 'return (' + code + ')'), 'generated program must be valid JavaScript');
  assert.equal(isProjectResourceError('https://static.cloudflareinsights.com/beacon.min.js/v8c'), false);
  assert.equal(isProjectResourceError('https://nyaninja.example/v1/projects/p/artifacts/a/t/dist/sprite.png'), true);
});

test('the active-page screenshot program returns a bare screenshot so Browser Run keeps its bytes', async () => {
  const { ACTIVE_PAGE_SCREENSHOT_CODE, captureActivePageScreenshot } = await import('../src/core/screenshot-image.mjs');
  assert.doesNotThrow(() => new Function('browser', 'return (' + ACTIVE_PAGE_SCREENSHOT_CODE + ')'));
  const program = new Function('browser', 'return (' + ACTIVE_PAGE_SCREENSHOT_CODE + ')')({ cdp: async () => ({ data: shot.data }) });
  const result = await program();
  assert.deepEqual(result, shot);
  assert.deepEqual(await captureActivePageScreenshot(async () => ({ status: 'completed', result })), shot);
  assert.equal(await captureActivePageScreenshot(async () => ({ status: 'completed', result: { ...shot, data: '[redacted]' } })), null);
  assert.equal(await captureActivePageScreenshot(async () => { throw new Error('down'); }), null);
});

test('artifact gameplay probe supports trusted evaluators for project-specific mechanic names', () => {
  const customResult = {
    ...result,
    result: {
      ...result.result,
      initialInspection: { ...before, gameplayState: { fishing: { catches: 0 } } },
      finalInspection: { ...after, gameplayState: { fishing: { catches: 1 } } }
    }
  };
  const mechanicEvaluators = new Map([['fishing', ({ before, after }) => ({
    status: after.fishing.catches > before.fishing.catches ? 'passed' : 'failed',
    evidence: { signal: 'fishing.catches', before: before.fishing.catches, after: after.fishing.catches }
  })]]);
  const observation = summarizeArtifactGameplayProbe(customResult, digest, 123, ['fishing'], mechanicEvaluators);
  assert.equal(observation.status, 'passed');
  assert.equal(observation.gameplayContract.checks[0].mechanic, 'fishing');
  assert.equal(observation.gameplayContract.checks[0].status, 'passed');
});

test('unknown project mechanics remain not_run rather than borrowing a built-in signal', () => {
  const customResult = {
    ...result,
    result: {
      ...result.result,
      initialInspection: { ...before, gameplayState: { progression: { xp: 0 } } },
      finalInspection: { ...after, gameplayState: { progression: { xp: 10 } } }
    }
  };
  const observation = summarizeArtifactGameplayProbe(customResult, digest, 123, ['crafting']);
  assert.equal(observation.status, 'not_run');
  assert.equal(observation.gameplayContract.checks[0].reason, 'GAMEPLAY_MECHANIC_VERIFIER_UNAVAILABLE');
});

test('button-driven and non-English games can declare an exact accessible control without a universal restart label', () => {
  const code = buildArtifactGameplayProbeCode('https://preview.example/game/index.html', [
    { type: 'click', target: { name: 'Begin expedition' } }
  ]);
  assert.match(code, /Begin expedition/);
  assert.match(code, /CONTROL_AMBIGUOUS/);
  assert.doesNotMatch(code, /starta om|play again|restartButton/);
  assert.throws(() => buildArtifactGameplayProbeCode('https://preview.example/game/index.html', [
    { type: 'click', target: { selector: 'body' } }
  ]), /BUILD_GAMEPLAY_PROBE_STEP_INVALID/);
  assert.throws(() => buildArtifactGameplayProbeCode('https://preview.example/game/index.html', [
    { type: 'wait', durationMs: 100 }
  ]), /BUILD_GAMEPLAY_PROBE_ACTION_REQUIRED/);
});

test('a button-only project can produce complete interaction evidence without keyboard input', () => {
  const buttonResult = {
    status: 'completed',
    result: {
      type: 'artifact_gameplay_probe',
      initialInspection: before,
      finalInspection: after,
      initialScreenshot: shot,
      finalScreenshot: shot,
      actionTrace: [{ index: 0, type: 'click', target: { name: 'Begin expedition' }, executed: true }]
    }
  };
  const observation = summarizeArtifactGameplayProbe(buttonResult, digest, 123, ['movement']);
  assert.equal(observation.status, 'passed');
  assert.equal(observation.inputsExecuted, 1);
});
