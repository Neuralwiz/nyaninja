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
  assert.match(code,/#restartButton/);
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

test('spatial diagnostics match input plus settling time and remain observational',()=>{
  const state=z=>({player:{world:[0,0,z]}});
  const observed=summarizeArtifactGameplayProbe({...result,result:{...result.result,
    actionTrace:[{index:0,type:'wait',durationMs:300,executed:true},{index:1,type:'press',durationMs:180,executed:true}],
    stateTrace:[null,{index:0,beforeState:state(0),gameplayState:state(1)},{index:1,beforeState:state(1),gameplayState:state(4)}]
  }},digest,123);
  assert.equal(observed.spatialObservation.status,'observed');
  assert.equal(observed.spatialObservation.causalVerification,'not_run');
  assert.deepEqual(observed.spatialObservation.comparisons,[{inputIndex:1,idleIndex:0,inputDistance:3,idleDistance:1,excessDistance:2}]);
});
