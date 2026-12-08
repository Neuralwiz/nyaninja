/**
 * Ninja 2D Asset Factory (ninja-sprite/v1).
 *
 * Deterministic pixel-art sprite sheets from a recipe: hero, enemies, boss, pickups and
 * terrain tiles. Each sheet is real RGBA pixels with a 1 px outline and top-left light,
 * animation frames posed procedurally (idle, run, jump, fall, hurt, attack, death, spin),
 * packed into one PNG atlas with pivots and named animations. The atlas frame list is the
 * ninja-asset/v1 twoD.frames shape, so the Vault contract of a sheet is valid as-is.
 *
 * Pure and bounded: no DOM, no network, no model. Same recipe → byte-identical PNG.
 */
import {encodePng} from './game-asset-raster-tools.mjs';

export const SPRITE_SCHEMA='ninja-sprite/v1';
export const SPRITE_GENERATOR='ninja-sprite-factory';
export const SPRITE_GENERATOR_VERSION=1;
export const SPRITE_ROLES=Object.freeze(['hero','enemy','boss','pickup','tiles']);
const ENEMY_KINDS=['walker','hopper','flyer','spiky'];

/* ---------- tiny raster ---------- */
function canvas(w,h){return {w,h,px:new Uint8ClampedArray(w*h*4)};}
function hex(c){const v=parseInt(String(c).replace('#',''),16);return [(v>>16)&255,(v>>8)&255,v&255];}
function shade([r,g,b],k){return [r,g,b].map(v=>Math.max(0,Math.min(255,Math.round(k>=0?v+(255-v)*k:v*(1+k)))));}
function set(c,x,y,rgb,a=255){x|=0;y|=0;if(x<0||y<0||x>=c.w||y>=c.h)return;const i=(y*c.w+x)*4;c.px[i]=rgb[0];c.px[i+1]=rgb[1];c.px[i+2]=rgb[2];c.px[i+3]=a;}
function get(c,x,y){if(x<0||y<0||x>=c.w||y>=c.h)return 0;return c.px[(y*c.w+x)*4+3];}
function rect(c,x,y,w,h,rgb){for(let j=0;j<h;j++)for(let i=0;i<w;i++)set(c,x+i,y+j,rgb);}
/** Filled ellipse with a light from the top-left: a lit rim, a shadowed lower edge. */
function blob(c,cx,cy,rx,ry,rgb){
 for(let y=Math.floor(cy-ry);y<=Math.ceil(cy+ry);y++)for(let x=Math.floor(cx-rx);x<=Math.ceil(cx+rx);x++){
  const dx=(x+.5-cx)/rx,dy=(y+.5-cy)/ry,d=dx*dx+dy*dy;if(d>1)continue;
  const light=-(dx*.55+dy*.75);
  set(c,x,y,shade(rgb,light>.45?.22:light<-.45?-.28:0));
 }
}
function box(c,x,y,w,h,rgb){for(let j=0;j<h;j++)for(let i=0;i<w;i++)set(c,x+i,y+j,shade(rgb,j===0||i===0?.2:j===h-1||i===w-1?-.28:0));}
/** 1 px dark outline around every opaque pixel: the silhouette reads on any background. */
/** Selective outline: each outline pixel takes the neighbouring sprite colour, shaded by k.
 * It keeps the silhouette crisp on dark game backgrounds, where a black line would vanish. */
let OUTLINE_SHADE=-.12;
export function setOutlineShade(k){OUTLINE_SHADE=k;}
function outline(c){
 const add=[];
 for(let y=0;y<c.h;y++)for(let x=0;x<c.w;x++)if(!get(c,x,y)){
  for(const [dx,dy] of [[0,1],[0,-1],[-1,0],[1,0]])if(get(c,x+dx,y+dy)){const i=((y+dy)*c.w+x+dx)*4;add.push([x,y,[c.px[i],c.px[i+1],c.px[i+2]]]);break;}
 }
 for(const [x,y,rgb] of add){
  // Dark colours get a light rim (rim light), light colours a slightly darker line.
  const lum=(.2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2])/255;
  set(c,x,y,shade(rgb,lum<.42?Math.max(.38,.62-lum):OUTLINE_SHADE));
 }
}
function rng(seed){let s=0;for(const ch of String(seed))s=(s*31+ch.charCodeAt(0))>>>0;s=s||1;return ()=>{s^=s<<13;s>>>=0;s^=s>>>17;s^=s<<5;s>>>=0;return s/4294967296;};}

/* ---------- posed figures ---------- */
function humanoid(c,pose,p,w,h){
 // pose: {bob, legA, legB, arm, lean, squash, hurt, attack, down}
 const cx=w/2+pose.lean,foot=h-2,leg=Math.round(h*.24),torsoH=Math.round(h*.3),headR=Math.round(w*.22);
 const hip=foot-leg+pose.squash,shoulder=hip-torsoH+pose.bob;
 if(pose.down){ // lying down (death)
  box(c,3,foot-7,w-6,6,p.body);blob(c,w-6,foot-6,headR*.9,headR*.8,p.skin);return;
 }
 const k=w/32,legW=Math.max(3,Math.round(3*k)),torsoW=Math.round(10*k),armW=Math.max(3,Math.round(3*k));
 const legX=[cx-torsoW*.3-legW*.5+pose.legA*k,cx+torsoW*.3-legW*.5+pose.legB*k];
 for(const [i,lx] of legX.entries())box(c,Math.round(lx),hip,legW,leg-pose.squash-(i?pose.legLiftB:pose.legLiftA),p.legs);
 for(const lx of legX)rect(c,Math.round(lx)-1,foot-Math.max(2,Math.round(2*k))+1,legW+2,Math.max(2,Math.round(2*k)),shade(p.legs,-.35));
 box(c,Math.round(cx-torsoW/2),shoulder,torsoW,torsoH,p.body);
 rect(c,Math.round(cx-torsoW/2),hip-2,torsoW,Math.max(2,Math.round(2*k)),p.trim);
 const armX=pose.attack?cx+torsoW/2:cx+torsoW/2-1+pose.arm*.5;
 box(c,Math.round(armX),shoulder+2+Math.round(pose.arm),armW,Math.round(torsoH*.75),p.body);
 if(pose.attack)rect(c,Math.round(cx+torsoW/2+3*k),shoulder+3,Math.round(w*.32),Math.max(2,Math.round(2*k)),p.accent);
 blob(c,cx,shoulder-headR+1,headR,headR,p.skin);
 rect(c,Math.round(cx-headR),Math.round(shoulder-headR*2+1),headR*2,Math.max(2,Math.round(headR*.7)),p.hair);
 set(c,Math.round(cx+headR*.45),Math.round(shoulder-headR+1),[20,20,28]);
 if(p.cape)box(c,Math.round(cx-torsoW/2-2-pose.lean*.5),shoulder+1,Math.max(3,Math.round(3*k)),Math.round(torsoH*1.1),p.accent);
}
function creature(c,kind,pose,p,w,h){
 const foot=h-2;
 if(kind==='walker'){ // shelled walker: stompable shell on top, legs below
  const y=foot-8+pose.squash;blob(c,w/2,y-4+pose.bob,w*.4,h*.32,p.body);rect(c,Math.round(w*.18),Math.round(y-h*.32-4+pose.bob),Math.round(w*.64),2,p.trim);
  for(const lx of [w*.28+pose.legA,w*.62+pose.legB])box(c,Math.round(lx),foot-5,3,5,p.legs);
  set(c,Math.round(w*.7),Math.round(y-4+pose.bob),[245,245,240]);set(c,Math.round(w*.7)+1,Math.round(y-4+pose.bob),[20,20,28]);
 }else if(kind==='hopper'){
  const lift=pose.jump?6:0,breathe=Math.max(0,pose.bob); // the blob squashes as it breathes, its base stays on the ground
  blob(c,w/2,foot-h*.3-lift+pose.squash+breathe*.5,w*.42+breathe,h*.3-pose.squash*.5-breathe*.5,p.body);
  blob(c,w*.34,foot-h*.55-lift,3,3,[245,245,240]);blob(c,w*.66,foot-h*.55-lift,3,3,[245,245,240]);
  set(c,Math.round(w*.34),Math.round(foot-h*.55-lift),[20,20,28]);set(c,Math.round(w*.66),Math.round(foot-h*.55-lift),[20,20,28]);
  rect(c,Math.round(w*.22),foot-3-lift,Math.round(w*.56),2,p.legs);
 }else if(kind==='flyer'){
  const cy=h*.45+pose.bob,flap=pose.legA;
  blob(c,w/2,cy,w*.22,h*.22,p.body);
  for(const s of [-1,1])for(let i=0;i<w*.32;i++)rect(c,Math.round(w/2+s*(w*.18+i)),Math.round(cy-2-flap*(i/(w*.32))*3),1,Math.max(1,3-Math.floor(i/4)),p.accent);
  set(c,Math.round(w/2+2),Math.round(cy-1),[245,220,90]);
 }else{ // spiky: dangerous from above, not stompable
  const cy=foot-h*.32+pose.bob;blob(c,w/2,cy,w*.36,h*.3,p.body);
  for(let i=0;i<5;i++){const x=w*.22+i*w*.14;for(let k=0;k<4;k++)set(c,Math.round(x),Math.round(cy-h*.3-k),shade(p.accent,k*.1));}
  for(const lx of [w*.32+pose.legA,w*.6+pose.legB])box(c,Math.round(lx),foot-4,3,4,p.legs);
 }
}
function bossFigure(c,anatomy,pose,p,w,h){
 const foot=h-2,glow=pose.attack?p.glow:shade(p.glow,-.35);
 if(anatomy==='flyer_drake'){
  const cy=h*.42+pose.bob;blob(c,w/2,cy,w*.24,h*.2,p.body);blob(c,w*.72,cy-h*.12,w*.12,h*.1,p.body);
  for(const s of [-1,1])for(let i=0;i<w*.36;i++)rect(c,Math.round(w/2+s*(w*.12+i)),Math.round(cy-h*.08-pose.legA*(i/(w*.36))*6),1,Math.max(1,6-Math.floor(i/3)),p.accent);
  blob(c,w/2,cy+h*.08,w*.1,h*.06,glow);
 }else if(anatomy==='serpent'){
  const rise=pose.down?0:1,lunge=pose.attack?w*.04:0; // coils breathe with bob; death lays the body flat
  for(let i=0;i<6;i++)blob(c,w*.18+i*w*.12+(i>3?lunge:0),foot-h*.18-rise*Math.sin(i*.9+pose.legA)*h*.08+(i>2?pose.bob:0),w*.1,h*.12,i===5?p.accent:p.body);
  if(!pose.down)blob(c,w*.82+lunge,foot-h*.36+pose.bob,w*.06,h*.06,glow);
 }else if(anatomy==='quadruped_beast'){
  blob(c,w/2,foot-h*.36+pose.bob,w*.34,h*.2,p.body);blob(c,w*.82,foot-h*.5+pose.bob,w*.13,h*.13,p.body);
  for(const lx of [w*.26+pose.legA,w*.38-pose.legA,w*.6+pose.legB,w*.72-pose.legB])box(c,Math.round(lx),Math.round(foot-h*.2),4,Math.round(h*.2),p.legs);
  blob(c,w*.6,foot-h*.5+pose.bob,w*.08,h*.06,glow);
 }else if(anatomy==='construct'){
  box(c,Math.round(w*.26),Math.round(foot-h*.72+pose.bob),Math.round(w*.48),Math.round(h*.46),p.body);
  box(c,Math.round(w*.36),Math.round(foot-h*.9+pose.bob),Math.round(w*.28),Math.round(h*.16),p.legs);
  for(const lx of [w*.3,w*.58])box(c,Math.round(lx+pose.legA*.5),Math.round(foot-h*.26),Math.round(w*.12),Math.round(h*.26),p.legs);
  blob(c,w/2,foot-h*.5+pose.bob,w*.07,h*.07,glow);
 }else{ // biped brute / colossus / swarm queen fallback: a big humanoid
  humanoid(c,{...pose,legLiftA:0,legLiftB:0},{...p,skin:p.body,hair:p.accent,cape:false},w,h);
  blob(c,w/2,foot-h*.62+pose.bob,w*.06,h*.05,glow);
 }
}

/* ---------- animations ---------- */
const ANIMS={
 hero:{idle:[4,6],run:[6,12],jump:[1,1],fall:[1,1],hurt:[2,8],attack:[3,14],death:[3,6]},
 enemy:{idle:[2,4],move:[4,8],hurt:[2,8],death:[3,6]},
 boss:{idle:[4,5],move:[4,7],windup:[2,6],attack:[3,12],hurt:[2,8],death:[4,5]},
 pickup:{spin:[6,10]}
};
function poseFor(anim,i,n){
 const t=n>1?i/n:0,s=Math.sin(t*Math.PI*2);
 const base={bob:0,legA:0,legB:0,legLiftA:0,legLiftB:0,arm:0,lean:0,squash:0,attack:false,down:false,jump:false};
 if(anim==='idle')return {...base,bob:Math.round(Math.cos(t*Math.PI*2))}; // a 2-frame idle still breathes
 if(anim==='run'||anim==='move')return {...base,legA:Math.round(s*3),legB:Math.round(-s*3),legLiftA:s>0?1:0,legLiftB:s<0?1:0,arm:Math.round(-s*2),bob:Math.abs(s)>.7?-1:0,lean:1};
 if(anim==='jump')return {...base,legLiftA:2,legLiftB:1,arm:-3,squash:-2,jump:true};
 if(anim==='fall')return {...base,legA:-1,legB:2,arm:2,squash:-1};
 if(anim==='hurt')return {...base,lean:-2,arm:-2,bob:i%2?-1:0};
 if(anim==='windup')return {...base,lean:-2-i,bob:1+i,squash:1+i}; // anticipation deepens
 if(anim==='attack')return {...base,attack:i>0,lean:i>0?2:-1};
 if(anim==='death')return i===n-1?{...base,down:true}:{...base,lean:-i,bob:i,squash:i};
 return base;
}

/* ---------- recipes ---------- */
const DEFAULT_PALETTES={
 hero:{body:'#3d7bd9',legs:'#2a3550',skin:'#f1c39a',hair:'#6b3b20',trim:'#f4d35e',accent:'#d94b3d',cape:true},
 enemy:{body:'#9b5de5',legs:'#3b2a4f',accent:'#f15bb5',trim:'#fee440'},
 boss:{body:'#6b2737',legs:'#2b1b22',accent:'#c44536',glow:'#ffd166',trim:'#e0a458'},
 pickup:{body:'#ffd166',accent:'#fff3b0'}
};
function colors(p){return Object.fromEntries(Object.entries(p).map(([k,v])=>[k,typeof v==='string'&&/^#[0-9a-f]{6}$/i.test(v)?hex(v):v]));}

/** Normalize a recipe: bounded sizes, known kinds, valid palette. */
export function normalizeSpriteRecipe(input={}){
 const role=SPRITE_ROLES.includes(input.role)?input.role:'hero';
 const seed=String(input.seed||role).slice(0,80);
 const r=rng(seed);
 const kind=role==='enemy'?(ENEMY_KINDS.includes(input.kind)?input.kind:ENEMY_KINDS[Math.floor(r()*ENEMY_KINDS.length)]):role==='boss'?String(input.anatomy||'biped_brute').slice(0,32):role;
 const size=role==='hero'?{w:32,h:44}:role==='boss'?{w:96,h:96}:role==='pickup'?{w:16,h:16}:role==='tiles'?{w:24,h:24}:{w:32,h:28};
 const base=DEFAULT_PALETTES[role]||{};
 const palette={...base};
 for(const [k,v] of Object.entries(input.palette||{}))if(k in base&&/^#[0-9a-f]{6}$/i.test(String(v)))palette[k]=String(v).toLowerCase();
 const materials=role==='tiles'?(Array.isArray(input.materials)?input.materials:[]).slice(0,6).map(m=>({name:String(m.name||'sten').slice(0,40),color:/^#[0-9a-f]{6}$/i.test(String(m.color||''))?m.color:'#7a6a58'})):[];
 return {schema:SPRITE_SCHEMA,role,kind,seed,size,palette,...(materials.length?{materials}:{}),generatorVersion:SPRITE_GENERATOR_VERSION};
}

/* ---------- atlas packing ---------- */
function pack(frames,maxWidth=512){
 let x=1,y=1,row=0,width=0;
 for(const f of frames){
  if(x+f.c.w+1>maxWidth){x=1;y+=row+2;row=0;}
  f.x=x;f.y=y;x+=f.c.w+2;row=Math.max(row,f.c.h);width=Math.max(width,x);
 }
 return {width:Math.max(1,width),height:y+row+1};
}

/** Render a sheet: RGBA atlas pixels, frame list, animations, pivot. */
export function renderSpriteSheet(input){
 const recipe=normalizeSpriteRecipe(input);
 const p=colors(recipe.palette),{w,h}=recipe.size,frames=[],animations={};
 if(recipe.role==='tiles'){
  const mats=recipe.materials?.length?recipe.materials:[{name:'sten',color:'#7a6a58'}];
  for(const m of mats){
   const col=hex(m.color),r=rng(recipe.seed+m.name);
   for(const part of ['top','fill','left','right']){
    const c=canvas(w,h);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
     const n=r()*.12-.06;const edge=(part==='top'&&y<4)||(part==='left'&&x<3)||(part==='right'&&x>w-4);
     set(c,x,y,shade(col,(edge?.28:-.12)+n+(y%8===7||x%12===11?-.18:0)));
    }
    const name=m.name.replace(/[^a-z0-9åäö]+/gi,'_').toLowerCase()+'_'+part;
    frames.push({name,c,durationMs:0});
   }
  }
 }else{
  const table=ANIMS[recipe.role]||ANIMS.enemy;
  for(const [anim,[count,fps]] of Object.entries(table)){
   animations[anim]={frames:[],fps,loop:!['death','attack','jump','fall','windup'].includes(anim)};
   for(let i=0;i<count;i++){
    const c=canvas(w,h),pose=poseFor(anim,i,count);
    if(recipe.role==='hero')humanoid(c,pose,p,w,h);
    else if(recipe.role==='boss')bossFigure(c,recipe.kind,pose,p,w,h);
    else if(recipe.role==='pickup'){const k=Math.abs(Math.cos(i/count*Math.PI));blob(c,w/2,h/2,Math.max(1,w*.4*k),h*.4,p.body);if(k>.4)rect(c,Math.round(w/2-1),Math.round(h*.3),2,Math.round(h*.4),p.accent);}
    else creature(c,recipe.kind,{...pose,jump:anim==='move'&&i%2===1&&recipe.kind==='hopper'},p,w,h);
    if(anim==='hurt'&&i%2===0)for(let k=0;k<c.px.length;k+=4)if(c.px[k+3]){c.px[k]=255;c.px[k+1]=Math.min(255,c.px[k+1]+120);c.px[k+2]=Math.min(255,c.px[k+2]+120);}
    outline(c);
    const name=anim+'_'+i;frames.push({name,c,durationMs:Math.round(1000/fps)});animations[anim].frames.push(name);
   }
  }
 }
 const size=pack(frames);
 const atlas=canvas(size.width,size.height);
 for(const f of frames)for(let y=0;y<f.c.h;y++)for(let x=0;x<f.c.w;x++){
  const i=(y*f.c.w+x)*4;if(f.c.px[i+3])set(atlas,f.x+x,f.y+y,[f.c.px[i],f.c.px[i+1],f.c.px[i+2]],f.c.px[i+3]);
 }
 // The pivot is where the figure meets the ground: one row below the lowest pixel of its idle pose.
 const idleFrames=frames.filter(f=>/^idle_/.test(f.name));
 const lowest=Math.max(...idleFrames.map(f=>{for(let y=f.c.h-1;y>=0;y--)for(let x=0;x<f.c.w;x++)if(f.c.px[(y*f.c.w+x)*4+3])return y;return f.c.h-1;}));
 const pivot=recipe.role==='tiles'||recipe.role==='pickup'||!idleFrames.length?{x:.5,y:.5}:{x:.5,y:(lowest+1)/h};
 return {recipe,width:size.width,height:size.height,data:atlas.px,
  atlas:{schema:SPRITE_SCHEMA,width:size.width,height:size.height,frameSize:{width:w,height:h},pivot,
   frames:frames.map(f=>({name:f.name,x:f.x,y:f.y,width:f.c.w,height:f.c.h,durationMs:f.durationMs})),animations}};
}

/* ---------- sprite QA (ninja-sprite-qa/v1): motion, ground contact, small-scale readability ---------- */
export const SPRITE_QA_SCHEMA='ninja-sprite-qa/v1';
const GROUNDED_ANIMS=new Set(['idle','windup','attack','hurt']);
/** Measure a rendered sheet: frozen animations, feet off the pivot, figures that vanish at half size, empty frames. */
export function examineSpriteSheet(sheet){
 const {atlas,data,width}=sheet,{width:W,height:H}=atlas.frameSize,findings=[],animations={};
 const at=(f,x,y)=>((f.y+y)*width+f.x+x)*4;
 const byName=Object.fromEntries(atlas.frames.map(f=>[f.name,f]));
 const flying=sheet.recipe.kind==='flyer'||sheet.recipe.kind==='flyer_drake';
 const pivotRow=Math.round(atlas.pivot.y*H);
 for(const [name,anim] of Object.entries(atlas.animations)){
  const frames=anim.frames.map(n=>byName[n]).filter(Boolean),feet=[];let maxChange=0,frozen=frames.length>1;
  for(const [i,f] of frames.entries()){
   let opaque=0,lowest=-1,halfOpaque=0;
   for(let y=0;y<H;y++)for(let x=0;x<W;x++)if(data[at(f,x,y)+3]){opaque++;lowest=y;}
   for(let y=0;y+1<H;y+=2)for(let x=0;x+1<W;x+=2)if((data[at(f,x,y)+3]>0)+(data[at(f,x+1,y)+3]>0)+(data[at(f,x,y+1)+3]>0)+(data[at(f,x+1,y+1)+3]>0)>=2)halfOpaque++;
   feet.push(lowest);
   if(!opaque){findings.push({code:'SPRITE_FRAME_EMPTY',severity:'error',frame:f.name,message:'Bildrutan '+f.name+' är tom.'});continue;}
   if(halfOpaque/(opaque/4)<.6)findings.push({code:'SPRITE_UNREADABLE_SMALL',severity:'error',frame:f.name,message:'Figuren i '+f.name+' försvinner i halv storlek.'});
   if(i>0){let changed=0,union=0;const g=frames[i-1];
    for(let y=0;y<H;y++)for(let x=0;x<W;x++){const a=at(f,x,y),b=at(g,x,y);if(data[a+3]||data[b+3]){union++;
     if(data[a]!==data[b]||data[a+1]!==data[b+1]||data[a+2]!==data[b+2]||data[a+3]!==data[b+3])changed++;}}
    const change=union?changed/union:0;maxChange=Math.max(maxChange,change);if(change>0)frozen=false;}
  }
  if(frozen)findings.push({code:'SPRITE_ANIMATION_FROZEN',severity:'error',animation:name,message:'Animationen '+name+' har '+frames.length+' identiska bildrutor.'});
  if(!flying&&GROUNDED_ANIMS.has(name)&&sheet.recipe.role!=='pickup'&&feet.some(y=>y>=0&&y+1!==pivotRow))
   findings.push({code:'SPRITE_FEET_OFF_PIVOT',severity:'error',animation:name,message:'Fötterna i '+name+' står inte på marklinjen (pivot rad '+pivotRow+', fötter '+[...new Set(feet)].join('/')+').'});
  animations[name]={frames:frames.length,maxChange:Math.round(maxChange*100)/100,feet:[...new Set(feet)]};
 }
 return {schema:SPRITE_QA_SCHEMA,status:findings.some(f=>f.severity==='error')?'failed':'passed',pivotRow,animations,findings};
}

/** PNG bytes + atlas for one recipe. */
export async function buildSpriteSheet(input){
 const sheet=renderSpriteSheet(input);
 const png=await encodePng({width:sheet.width,height:sheet.height,data:sheet.data});
 return {recipe:sheet.recipe,atlas:sheet.atlas,png,qa:sheet.recipe.role==='tiles'?null:examineSpriteSheet(sheet)};
}


