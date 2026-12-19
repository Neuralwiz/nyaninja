import {generate,plan,validate,tiles,commands,reset,step,edit,replay,limit,route} from './world.js';
import {sprite,draw} from './assets.js';
import initial from './scenario.js';

const $=id=>document.getElementById(id);
const local=location.pathname==='/robot/lab/'&&window.top===window;
const storageKey='nyaninja.robot.lab.draft.v1';
let data=validate(initial),state,tool='#',timer=null,trail,choices,guides=[],compare=false;
const history=[];
const glyph={F:'↑',R:'↷',L:'↶'};
const labels={crash:'Kollision',won:'Mål nått',ready:'Startklar',running:'Pausad'};
const notify=text=>{ $('feedback').textContent=text; };
function button(text,handler){
  const el=document.createElement('button');
  el.textContent=text;
  el.onclick=handler;
  return el;
}
function stop(){
  clearInterval(timer);
  timer=null;
}
function restart(){
  stop();
  state=reset(data.board);
  trail=[state.pos];
  notify('');
  render();
}
function render(){
  const done=state.status==='crash'||state.status==='won'||state.steps>=data.program.length;
  const running=timer!==null;
  $('run').textContent=running?'Pausa':done?'Kör igen':state.steps?'Fortsätt':'▶ Kör';
  $('run').disabled=!data.program;
  $('step').disabled=running||done;
  $('undo').disabled=!history.length;
  $('pop').disabled=$('clear').disabled=!data.program;
  $('status').textContent=running?'Kör':state.status==='running'&&done?'Slut på steg':labels[state.status];
  $('steps').textContent=state.steps+'/'+data.program.length;
  $('power').textContent=state.energy;
  $('remaining').textContent=state.left.length;
  $('guides').disabled=!guides.length;
  $('guides').setAttribute('aria-pressed',String(compare&&!!guides.length));
  $('guides').textContent=compare&&guides.length?'Blå · steg     /     Grön · energi     ×':'Visa båda vägarna';
  $('scene').querySelector('svg').innerHTML=draw(data.board,state,trail,compare?guides:[]);
  for(const [i,el] of [...$('grid').children].entries()){
    el.disabled=running;
    el.setAttribute('aria-label',String.fromCharCode(65+i%8)+(1+(i>>3))+' · '+tiles[data.board[i]]);
  }
  $('sequence').querySelector('.now')?.classList.remove('now');
  const current=$('sequence').children[state.steps];
  if(current){
    current.classList.add('now');
    $('sequence').scrollTop=current.offsetTop-$('sequence').offsetTop;
  }
}
function tick(){
  const cmd=data.program[state.steps];
  if(!cmd) return;
  state=step(data.board,state,cmd);
  if(state.pos!==trail.at(-1)) trail.push(state.pos);
  if(state.status==='won'){
    stop();
    notify('Alla celler hämtade. '+state.steps+' steg · '+state.energy+' energi.');
  } else if(state.status==='crash'){
    stop();
    notify('Steg '+state.steps+' försökte köra in i ett block eller utanför banan.');
  } else if(state.steps===data.program.length){
    stop();
    notify('Programmet tog slut. '+(state.left.length?'Hämta alla celler.':'Kör till den gröna porten.'));
  }
  render();
}
function refresh(newBoard){
  if(newBoard){
    choices=[plan(data.board,'steps'),plan(data.board)];
    guides=choices[0]?choices.map(code=>route(data.board,code)):[];
    if(!guides.length) compare=false;
  }
  $('sequence').replaceChildren(...Array.from(data.program,(cmd,i)=>{
    const chip=document.createElement('span');
    chip.textContent=glyph[cmd];
    chip.title=(i+1)+' · '+commands[cmd];
    return chip;
  }));
  if(!data.program) $('sequence').textContent='Lägg till ett steg eller välj en väg.';
  $('plans').replaceChildren();
  if(!choices[0]) $('plans').textContent='Ingen väg når alla celler och målet. Flytta ett block.';
  choices.forEach((code,i)=>{
    if(!code) return;
    const result=replay(data.board,code);
    const el=button(i?'Minst energi':'Minst steg',()=>change({...data,program:code}));
    const cost=document.createElement('b');
    cost.textContent=result.steps+' steg · '+result.energy+' energi';
    el.append(cost);
    $('plans').append(el);
  });
  const result=replay(data.board,data.program);
  $('hint').textContent=!data.program?'Välj en byggdel och tryck på banan.':
    result.status==='crash'?'Krock förutses vid steg '+result.steps+'.':
    result.status==='won'?'Ditt program når målet på '+result.steps+' steg med '+result.energy+' energi.':
    'Programmet behöver fler steg för att nå målet.';
  restart();
  if(local) try {sessionStorage.setItem(storageKey,JSON.stringify(data));}
  catch {notify('Kunde inte spara i fliken. Använd Spara för att behålla banan.');}
}
function change(next,undo=false){
  const checked=validate(next);
  const changed=checked.board!==data.board;
  if(!changed&&checked.program===data.program) return;
  if(!undo){
    history.push(data);
    if(history.length>60) history.shift();
  }
  data=checked;
  refresh(changed);
}
$('run').onclick=()=>{
  if(timer!==null){stop();render();return;}
  if(state.steps>=data.program.length||['won','crash'].includes(state.status)) restart();
  timer=setInterval(tick,310);
  render();
};
$('guides').onclick=()=>{compare=!compare;render();};
$('step').onclick=tick;
$('reset').onclick=restart;
$('undo').onclick=()=>{if(history.length) change(history.pop(),true);};
$('new').onclick=()=>{
  const board=generate(crypto.getRandomValues(new Uint32Array(1))[0]);
  change({version:1,board,program:plan(board,'steps')});
};
$('clear').onclick=()=>change({...data,program:''});
$('pop').onclick=()=>change({...data,program:data.program.slice(0,-1)});
$('moves').onclick=e=>{
  const cmd=e.target.dataset.cmd;
  if(!Object.hasOwn(commands,cmd)) return;
  if(data.program.length>=limit) return notify('Programmet är fullt.');
  change({...data,program:data.program+cmd});
};
for(const [tile,name] of Object.entries(tiles)){
  const el=button(name,()=>{
    tool=tile;
    for(const child of $('palette').children) child.setAttribute('aria-pressed',String(child===el));
    $('hint').textContent=name+' valt. Tryck på en ruta för att placera.';
  });
  el.insertAdjacentHTML('afterbegin',sprite(tile));
  el.setAttribute('aria-pressed',String(tile===tool));
  $('palette').append(el);
}
for(let i=0;i<64;i++){
  $('grid').append(button('',()=>{
    try { change({...data,board:edit(data.board,i,tool)}); }
    catch(error){ notify(error.message); }
  }));
}
$('save').onclick=()=>{
  const url=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'}));
  const a=document.createElement('a');
  a.href=url;
  a.download='rover.json';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
};
$('open').onclick=()=>$('file').click();
$('file').onchange=async()=>{
  const file=$('file').files[0];
  $('file').value='';
  if(!file) return;
  try {
    if(file.size>4096) throw Error();
    change(JSON.parse(await file.text()));
  } catch {notify('Ogiltig projektfil. Använd en JSON-fil från Robotlabbet.');}
};
$('studio').hidden=$('back').hidden=!local;
$('studio').onclick=()=>{
  stop();render();
  try {
    sessionStorage.setItem('nyaninja.robot.transfer.v1',JSON.stringify(data));
    location.assign('/#robot-import');
  } catch {notify('Kunde inte överföra världen. Spara en lokal kopia.');}
};
if(local) try {
  const saved=sessionStorage.getItem(storageKey);
  if(saved) data=validate(JSON.parse(saved));
} catch { /* Start with the packaged scenario. */ }
document.addEventListener('visibilitychange',()=>{if(document.hidden){stop();render();}});
window.addEventListener('pagehide',()=>{stop();render();});
refresh(true);
