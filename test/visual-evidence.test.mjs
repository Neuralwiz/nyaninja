import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeFramePixels, createStuckDetector, createMultiPassFrame, createContactSheet,
  createTelemetrySnapshot, createVisualEvidenceBundle, createEventCaptureBuffer, createReferenceComparison
} from '../src/reality/visual-evidence.mjs';

const solid = (r,g,b,width=4,height=4) => {
  const data = new Uint8ClampedArray(width*height*4);
  for(let i=0;i<data.length;i+=4){data[i]=r;data[i+1]=g;data[i+2]=b;data[i+3]=255;}
  return {width,height,data};
};
const pass = (tick,timestampMs,frame=solid(20,30,40)) => ({...frame,tick,timestampMs});
const telemetry = (tick=10,timestampMs=1000) => createTelemetrySnapshot({
  tick,timestampMs,input:{buttons:['W','LMB','W']},
  player:{position:{x:1,y:2,z:0},velocity:{x:0,y:0},hp:80,maxHp:100},
  renderer:{fps:60,frameTimeMs:16.7,drawCalls:120,activeLights:4},
  enemies:[{id:'e1',distance:2.4,state:'CHASE',hp:40,hitboxOverlap:true}]
});

test('multi-pass evidence rejects frames that are not the same tick and dimensions',()=>{
  const frame=solid(20,30,40);
  const good=createMultiPassFrame({tick:10,timestampMs:1000,passes:{
    rgb:pass(10,1000,frame),physics:pass(10,1000,frame),lighting:pass(10,1000,frame),ai:pass(10,1000,frame)
  }});
  assert.equal(good.passes.rgb.tick,10);
  assert.throws(()=>createMultiPassFrame({tick:10,timestampMs:1000,passes:{
    rgb:pass(10,1000),physics:pass(9,900),lighting:pass(10,1000),ai:pass(10,1000)
  }}),/MULTIPASS_FRAME_DESYNC/);
  assert.throws(()=>createMultiPassFrame({tick:10,timestampMs:1000,passes:{
    rgb:pass(10,1000,solid(1,2,3,4,4)),physics:pass(10,1000,solid(1,2,3,2,2)),
    lighting:pass(10,1000),ai:pass(10,1000)
  }}),/MULTIPASS_DIMENSIONS_MISMATCH/);
});

test('pixel diagnostics are deterministic and report low contrast',()=>{
  const result=analyzeFramePixels({frame:solid(90,90,90),playerBounds:{x:1,y:1,width:2,height:2}});
  assert.equal(result.contrast.lowGlobalContrast,true);
  assert.equal(result.luminance.standardDeviation,0);
  assert.equal(result.pixelDigest,analyzeFramePixels({frame:solid(90,90,90),playerBounds:{x:1,y:1,width:2,height:2}}).pixelDigest);
});

test('event contact sheet composes exactly six timestamped source frames',()=>{
  const frames=Array.from({length:6},(_,i)=>({...solid(i*20,0,0,2,2),tick:10+i,timestampMs:800+i*100}));
  const sheet=createContactSheet({event:{type:'onDamage',tick:12,timestampMs:1000},frames});
  assert.equal(sheet.width,6); assert.equal(sheet.height,4); assert.equal(sheet.frames.length,6);
  assert.deepEqual(sheet.frames.map(f=>f.offsetMs),[-200,-100,0,100,200,300]);
  assert.equal(sheet.data.length,6*4*4);
});

test('stuck detector requires sustained input, no position movement and no pixel movement',()=>{
  const detector=createStuckDetector({windowMs:1500});
  assert.equal(detector.update({timestampMs:0,movementHeld:true,position:{x:0,y:0},frame:solid(1,1,1)}).status,'observing');
  const stuck=detector.update({timestampMs:1500,movementHeld:true,position:{x:0.001,y:0},frame:solid(1,1,1)});
  assert.equal(stuck.status,'stuck_suspected');
  assert.equal(detector.update({timestampMs:1600,movementHeld:false,position:{x:0,y:0},frame:solid(1,1,1)}).reason,'movement_not_held');
});

test('telemetry and visual evidence are bounded and tick-synchronized',()=>{
  const frame=solid(1,2,3),t=telemetry();
  const multi=createMultiPassFrame({tick:10,timestampMs:1000,passes:{
    rgb:pass(10,1000,frame),physics:pass(10,1000,frame),lighting:pass(10,1000,frame),ai:pass(10,1000,frame)
  }});
  const bundle=createVisualEvidenceBundle({multiPass:multi,telemetry:t,pixelAnalysis:analyzeFramePixels({frame})});
  assert.equal(bundle.evidenceSha256.length,64);
  assert.deepEqual(t.input.buttons,['LMB','W']);
  assert.equal(t.enemies.length,1);
  assert.throws(()=>createVisualEvidenceBundle({multiPass:multi,telemetry:telemetry(11,1100)}),/VISUAL_EVIDENCE_TICK_MISMATCH/);
});

test('invalid frame and telemetry values fail closed',()=>{
  assert.throws(()=>analyzeFramePixels({frame:{width:1,height:1,data:new Uint8Array(2)}}),/VISUAL_FRAME_INVALID/);
  assert.throws(()=>createTelemetrySnapshot({tick:1,timestampMs:1,player:{}}),/TELEMETRY_FIELD_INVALID/);
});

test('event buffer waits for post-event frames and then emits the 2x3 contact sheet',()=>{
  const buffer=createEventCaptureBuffer();
  for(let i=0;i<3;i++) buffer.push({...solid(i,0,0,2,2),tick:i,timestampMs:i*100});
  const capture=buffer.capture({id:'damage-1',type:'onDamage',tick:2,timestampMs:200});
  assert.equal(capture.status,'capturing');
  assert.equal(capture.remainingFrames,3);
  let completed=[];
  for(let i=3;i<6;i++) completed=buffer.push({...solid(i,0,0,2,2),tick:i,timestampMs:i*100});
  assert.equal(completed.length,1);
  assert.equal(completed[0].sheet.frames.length,6);
  assert.deepEqual(completed[0].sheet.frames.map(frame=>frame.offsetMs),[-200,-100,0,100,200,300]);
});

test('reference comparison requires a shared deterministic scene and explicit criteria',()=>{
  const digest='a'.repeat(64), anchor={id:'gothic-style',sha256:digest};
  const baseline={revision:'base',frameSha256:digest,sceneId:'crypt',cameraId:'main',seed:42,viewport:{width:1280,height:720}};
  const candidate={...baseline,revision:'candidate',frameSha256:'b'.repeat(64)};
  const comparison=createReferenceComparison({anchor,baseline,candidate,criteria:['contrast','readability','architecture']});
  assert.equal(comparison.criteria.length,3);
  assert.throws(()=>createReferenceComparison({anchor,baseline,candidate:{...candidate,seed:43},criteria:['contrast']}),/VISUAL_COMPARISON_CONTEXT_MISMATCH/);
});
