import test from 'node:test';
import assert from 'node:assert/strict';
import { crop, measure, paintDelta } from '../demo/studio/robot/vision.js';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

test('cover mapping excludes invisible edges in either orientation', () => {
  assert.deepEqual(crop(1600,900,1),[350,0,900,900]);
  assert.deepEqual(crop(900,1600,1,{x:.15,y:.15}),[0,350,270,270]);
  assert.deepEqual(crop(1600,900,1,{x:.85,y:.85}),[980,630,270,270]);
});
test('no change measurement before baseline, exact threshold, no colour for noise', () => {
  const rgba = (...ys) => ys.flatMap(y=>[y,y,y,255]);
  const first = measure(rgba(0,0,0,0));
  assert.equal(first.change,null);
  const next = measure(rgba(0,23,24,255),first.pixels);
  assert.equal(next.change,50);
  assert.equal(next.light,30);
  const out = new Uint8ClampedArray(16).fill(255);
  paintDelta(next.pixels,first.pixels,out);
  assert.equal(out[3]+out[7],0);
  assert.ok(out[11]>0 && out[15]>out[11]);
  assert.equal(measure(rgba(255)).light,100);
});
const read = file => readFileSync(new URL('../demo/studio/'+file,import.meta.url));
test('installable assets and camera boundary', () => {
  const manifest = JSON.parse(read('app.webmanifest'));
  assert.equal(manifest.start_url,'/robot/');
  for (const icon of manifest.icons) {
    const data = read(icon.src.slice(1));
    assert.equal(data.readUInt32BE(16)+'x'+data.readUInt32BE(20),icon.sizes);
  }
  assert.match(String(read('_headers')),/camera=\(\).*\n[\s\S]*\/robot\/\n  ! Permissions-Policy\n  Permissions-Policy: camera=\(self\), microphone=\(\), geolocation=\(\)/);
  assert.match(String(read('index.html')),/href="\/robot\/"/);
});
test('offline fallback is limited to explicit static resources', async () => {
  const handlers = {};
  const origin = 'https://example.test';
  const self = {location:{origin},addEventListener:(name,fn)=>handlers[name]=fn};
  const caches = {open: async()=>({match:async()=> 'cached'})};
  vm.runInNewContext(String(read('robot/sw.js')),{self,URL,caches,fetch:async()=>{throw Error('offline')}});
  function dispatch(path,method='GET') {
    let result;
    handlers.fetch({request:{url:new URL(path,origin).href,method},respondWith:p=>result=p});
    return result;
  }
  for(const path of ['/','/api/chat','/robot/?secret=x','https://other.test/robot/']) assert.equal(dispatch(path),undefined);
  assert.equal(dispatch('/robot/','POST'),undefined);
  assert.equal(await dispatch('/robot/'),'cached');
});

import * as vision from '../demo/studio/robot/vision.js';
function setup(getUserMedia) {
  const elements = new Map(), events = {};
  const html = String(read('robot/index.html'));
  const canvas = {
    createImageData:()=>({data:new Uint8ClampedArray(96*72*4)}),
    clearRect(){}, drawImage(){}, putImageData(){},
    getImageData(){return this.createImageData()}
  };
  function querySelector(key) {
    if (key.startsWith('#')) assert.ok(html.includes('id="'+key.split(' ')[0].slice(1)+'"'),key);
    if (!elements.has(key)) elements.set(key,{
      style:{}, classList:{add(){},remove(){}}, setAttribute(){},
      getContext:()=>canvas, nextElementSibling:{}, play:async()=>{},
      videoWidth:640, videoHeight:480, clientWidth:390, clientHeight:480, readyState:4
    });
    return elements.get(key);
  }
  const doc = {createElement:querySelector,querySelector,addEventListener:(event,fn)=>events[event]=fn};
  const source = String(read('robot/robot.js')).replace(/^import .*?;/,'');
  vm.runInNewContext(source,{...vision,window:doc,document:doc,navigator:{mediaDevices:{getUserMedia}},
    isSecureContext:true,matchMedia:()=>({matches:false}),setInterval:fn=>events.tick=fn,clearInterval(){}});
  return {doc,events,el:querySelector};
}
function camera(){
  const track = {getSettings:()=>({}),stop(){this.stopped=true}};
  return {track,getTracks:()=>[track],getVideoTracks:()=>[track]};
}
test('cancel discards late permission and stops every track', async()=>{
  const media=camera();
  const {el}=setup(async()=>media);
  const started=el('#toggle').onclick();
  el('#toggle').onclick();
  await started;
  assert.ok(media.track.stopped);
  assert.equal(el('video').srcObject,null);
});
test('local camera session, selection, comparison, map and visibility cleanup',async()=>{
  const media=camera();
  const {doc,events,el}=setup(async constraints=>{
    assert.equal(constraints.audio,false);
    return media;
  });
  assert.equal(el('video').srcObject,undefined);
  await el('#toggle').onclick();
  assert.equal(el('#state').textContent,'Live');
  el('video').onkeydown({key:'Enter',preventDefault(){}});
  assert.equal(el('#scope').textContent,'Valt område');
  events.tick();
  el('#compare').onclick();
  el('#heat').onclick();
  events.tick();
  assert.equal(el('#map').hidden,false);
  assert.equal(el('#change').textContent,'0 %');
  doc.hidden=true;
  events.visibilitychange();
  assert.ok(media.track.stopped);
  assert.equal(el('#map').hidden,true);
  assert.equal(el('#change').textContent,'—');
  assert.equal(el('#compare').disabled,true);
});
test('denial leaves a retryable idle screen',async()=>{
  const {el}=setup(async()=>{throw {name:'NotAllowedError'}});
  await el('#toggle').onclick();
  assert.match(el('#message').textContent,/Tillåt/);
  assert.equal(el('#toggle span').textContent,'Starta kamera');
});
