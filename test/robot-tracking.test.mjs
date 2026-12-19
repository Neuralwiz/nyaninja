import test from 'node:test';
import assert from 'node:assert/strict';
import {anchor,follow,paintEdges} from '../demo/studio/robot/vision.js';

function scene(x=48,y=36,offset=0,pixels=new Uint8Array(96*72)) {
  for(let dy=-5;dy<=5;dy++) for(let dx=-5;dx<=5;dx++) {
    pixels[(y+dy)*96+x+dx]=30+((dx*131+dy*43+dx*dy*27+4000)%150)+offset;
  }
  return pixels;
}
const center={x:.5,y:.5};
test('follows translated detail through exposure changes without changing the anchor',()=>{
  const lock=anchor(scene(),center);
  const original=lock.template.slice();
  for(let i=1;i<=5;i++) {
    const next=follow(scene(48+i*6,36+i*4,i*10),lock);
    assert.deepEqual(next,{x:(48+i*6)/96,y:(36+i*4)/72});
  }
  assert.deepEqual(lock.template,original);
});
test('refuses flat anchors and ambiguous twins',()=>{
  assert.equal(anchor(new Uint8Array(96*72).fill(100),center),null);
  const lock=anchor(scene(),center);
  assert.equal(follow(scene(54,36,0,scene(42,36)),lock),null);
  assert.equal(lock.x,48);
});
test('does not chase a hidden target and can reacquire nearby',()=>{
  const lock=anchor(scene(),center);
  assert.equal(follow(new Uint8Array(96*72),lock),null);
  assert.equal(lock.misses,1);
  assert.deepEqual(follow(scene(60,36),lock),{x:60/96,y:.5});
  assert.equal(lock.misses,0);
});
test('Sobel highlights both sides of a boundary and clears old marks',()=>{
  const image=new Uint8Array(96*72);
  for(let y=0;y<72;y++) image.fill(255,y*96+48,(y+1)*96);
  const out=new Uint8ClampedArray(image.length*4);
  paintEdges(image,out);
  const i=(36*96+48)*4;
  assert.equal(out[i+3],255);
  assert.equal(out[i-1],255);
  assert.notEqual(out[i],out[i-4]);
  assert.equal(out[i+7],0);
  paintEdges(image.fill(100),out);
  assert.equal(out.some(Boolean),false);
});

import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import * as vision from '../demo/studio/robot/vision.js';

test('video callback throttles, pauses on loss, resets and cancels on exit',async()=>{
  const read=name=>String(readFileSync(new URL('../demo/studio/robot/'+name,import.meta.url)));
  const html=read('index.html');
  const elements=new Map();
  let image=scene(),callback,cancelled=false,reads=0;
  const canvas={
    createImageData:()=>({data:new Uint8ClampedArray(96*72*4)}),
    clearRect(){},drawImage(){},putImageData(){},
    getImageData(){
      reads++;
      const rgba=this.createImageData();
      image.forEach((v,i)=>rgba.data.fill(v,i*4,i*4+3));
      return rgba;
    }
  };
  function el(key){
    if(key.startsWith('#')) assert.ok(html.includes('id="'+key.split(' ')[0].slice(1)+'"'),key);
    if(!elements.has(key)) elements.set(key,{style:{},classList:{add(){},remove(){}},
      setAttribute(){},nextElementSibling:{},getContext:()=>canvas});
    return elements.get(key);
  }
  const doc={querySelector:el,createElement:el,addEventListener(){}};
  const media={getVideoTracks:()=>[{getSettings:()=>({})}],getTracks:()=>[]};
  const video=Object.assign(el('video'),{play:async()=>{},videoWidth:640,videoHeight:480,
    clientWidth:390,clientHeight:480,readyState:4,
    requestVideoFrameCallback(fn){callback=fn;return 0},
    cancelVideoFrameCallback(id){cancelled=id===0}
  });
  vm.runInNewContext(read('robot.js').replace(/^import .*?;/,''),{...vision,window:doc,document:doc,
    navigator:{mediaDevices:{getUserMedia:async()=>media}},isSecureContext:true,
    matchMedia:()=>({matches:false}),clearInterval(){}});
  await el('#toggle').onclick();
  video.onkeydown({key:'Enter',preventDefault(){}});
  el('#track').onclick();
  el('#edges').onclick();
  callback(100);
  const initial=reads;
  callback(120);
  assert.equal(reads,initial);
  image=scene(54);
  callback(180);
  assert.equal(el('#scope').textContent,'Följer mönster');
  assert.ok(parseFloat(el('#target').style.left)>40);
  image.fill(0);
  for(let i=1;i<=12;i++) callback(180+i*80);
  assert.equal(el('#scope').textContent,'Pausad');
  assert.equal(el('#light').textContent,'—');
  el('#reset').onclick();
  callback(1400);
  assert.equal(el('#light').textContent,'0 %');
  el('#toggle').onclick();
  assert.ok(cancelled);
  const stopped=reads;
  callback(1600);
  assert.equal(reads,stopped);
});
