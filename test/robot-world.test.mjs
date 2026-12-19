import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {plan,edit,generate,validate,step,reset,replay} from '../demo/studio/robot/lab/world.js';
import {packageLab} from '../demo/studio/robot/lab/transfer.js';
import {draw} from '../demo/studio/robot/lab/assets.js';
import initial from '../demo/studio/robot/lab/scenario.js';
const board=generate(1);
const load=async url=>new Response(await readFile(new URL(url.pathname.endsWith('/')?'index.html':url.href,url)));

test('repeatable worlds have a playable path and preserve the board',()=>{
  for(let n=0;n<100;n++){
    const b=generate(n);
    assert.equal(b,generate(n));
    const a=plan(b),c=plan(b,'steps');
    assert.equal(replay(b,a).status,'won');
    assert.equal(replay(b,c).status,'won');
    assert.ok(replay(b,a).energy<=replay(b,c).energy);
    assert.ok(c.length<=a.length);
  }
});
test('starter trade-off compares on identical rules',()=>{
  const cost=replay(board,plan(board));
  const short=replay(board,initial.program);
  assert.deepEqual([cost.steps,cost.energy,short.steps,short.energy],[21,35,18,50]);
  assert.match(draw(board,cost,[56,7]),/translate\(448 0\)/);
});
test('boundaries, missing cells, blocked worlds and program exhaustion',()=>{
  const b='......SG'+'*'+'.'.repeat(55);
  const start=reset(b);
  assert.equal(replay(b,'F').status,'running');
  assert.equal(replay(b,'FF').status,'crash');
  assert.equal(replay(b,'LF').status,'crash');
  assert.equal(start.pos,6);
  assert.throws(()=>step(b,start,'X'));
  assert.equal(plan('SG#*'+'#'.repeat(60)),null);
});
test('only bounded data can enter the game, including through the editor',()=>{
  assert.throws(()=>edit(board,56,'#'));
  assert.throws(()=>edit(edit(board,0,'*'),1,'*'));
  assert.throws(()=>validate({...initial,program:'F'.repeat(513)}));
  assert.throws(()=>validate({...initial,board:board.replace('G','<')}));
  assert.deepEqual(validate({...initial,script:'bad'}),initial);
  assert.equal(edit(board,0,'G')[7],'.');
});
test('handoff binds a fixed source list to the selected scenario and rejects missing sources',async()=>{
  const pkg=await packageLab({...initial,program:'RL',code:'discard'},load);
  assert.equal(pkg.files.length,6);
  assert.equal(pkg.files.at(-1).text,'export default '+JSON.stringify({...initial,program:'RL'})+';\n');
  assert.match(pkg.draft,/35 energi/);
  await assert.rejects(packageLab(initial,async()=>new Response('missing',{status:404})));
  await assert.rejects(packageLab({...initial,program:'<script>'},load));
});
test('real Studio importer creates a separate project, leaves the command unsent and refuses partial handoff',async()=>{
  const source=await readFile(new URL('../demo/studio/studio.js',import.meta.url),'utf8');
  const code=source.slice(source.indexOf('const IMPORT_TEXT='),source.indexOf('$("#importGameButton")?.addEventListener'));
  const {files,draft}=await packageLab(initial,load);
  for(const fail of [false,true]){
    const sent=[],projects=[],switches=[],sessionStorage=new Map();
    const storage=()=>{const m=new Map();return {getItem:k=>m.get(k),setItem:(k,v)=>m.set(k,v)}};
    const scope={crypto,localStorage:storage(),sessionStorage:{setItem:(k,v)=>sessionStorage.set(k,v)},
      $:()=>({classList:{contains:()=>false}}),toast(){},knownProjects:()=>projects,saveProjects(){},
      switchProject:(id,o)=>switches.push(o),fetch:async(url,init)=>{
        const {path}=JSON.parse(init.body);sent.push(path);
        assert.match(url,/^\/v1\/projects\/[a-f0-9]{32}\/import\/file$/);
        return Response.json({ok:!(fail&&path==='world.js')});
      }};
    const run=vm.runInNewContext(code+'\nimportGameFolder',scope);
    await run(files.map(f=>new File([f.text],f.name)),draft);
    assert.equal(sent.length,6);
    assert.equal(projects.length,fail?0:1);
    assert.equal(switches.length,fail?0:1);
    assert.equal(switches[0]?.draft,undefined);
    assert.equal(sessionStorage.get('nyaninja.import-prompt'),fail?undefined:draft);
  }
});

import * as world from '../demo/studio/robot/lab/world.js';
import * as assets from '../demo/studio/robot/lab/assets.js';
test('lab controls run, pause, edit, undo and hand off only the selected board and program',async()=>{
  const read=name=>readFile(new URL('../demo/studio/robot/lab/'+name,import.meta.url),'utf8');
  const html=await read('index.html');
  const elements=new Map(),storage=new Map();
  class Element {
    children=[];
    classList={add(){},remove(){}};
    append(...items){this.children.push(...items);}
    replaceChildren(...items){this.children=items;}
    insertAdjacentHTML(){}
    setAttribute(){}
    querySelector(selector){return selector==='svg'?this:null;}
  }
  for(const [,id] of html.matchAll(/id="(\w+)"/g))elements.set(id,new Element());
  const get=id=>elements.get(id);
  let tick,destination;
  const window={addEventListener(){}};
  window.top=window;
  const context={...world,...assets,initial,window,document:{getElementById:get,createElement:()=>new Element(),addEventListener(){}},
    location:{pathname:'/robot/lab/',assign:path=>destination=path},sessionStorage:{setItem:(k,v)=>storage.set(k,v),getItem:k=>storage.get(k)},
    setInterval:fn=>{tick=fn;return 1},clearInterval:()=>{tick=null}};
  vm.runInNewContext((await read('lab.js')).replace(/^import .*?;/gm,''),context);
  assert.equal(get('grid').children.length,64);
  get('guides').onclick();
  assert.match(get('scene').innerHTML,/#88b6ff/);
  get('run').onclick();tick();get('run').onclick();
  assert.equal(tick,null);
  get('step').onclick();
  assert.equal(get('steps').textContent,'2/18');
  get('grid').children[0].onclick();
  assert.equal(get('steps').textContent,'0/18');
  get('undo').onclick();
  get('plans').children[1].onclick();
  get('run').onclick();
  for(let n=0;n<30&&tick;n++)tick();
  assert.equal(get('power').textContent,35);
  assert.equal(get('status').textContent,'Mål nått');
  get('studio').onclick();
  assert.equal(destination,'/#robot-import');
  assert.deepEqual(JSON.parse(storage.get('nyaninja.robot.transfer.v1')),{...initial,program:plan(board)});
});
