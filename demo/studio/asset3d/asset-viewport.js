/** Ninja asset viewport: the real GLB bytes, CPU-skinned (asset-skin-core) and drawn with WebGL.
 * One renderer for Asset Studio and the chat Creative Studio. Nothing here invents geometry,
 * materials or clips: everything shown is read from the loaded GLB.
 */
import {createMotionClock} from './motion-clock.mjs';
import {prepareSkinnedModel,skinFrame} from './asset-skin-core.js';

const VS='attribute vec3 p;attribute vec3 n;attribute vec3 c;uniform mat4 mvp;uniform vec3 off;varying vec3 vn;varying vec3 vp;varying vec3 vc;void main(){vn=n;vc=c;vp=p+off;gl_Position=mvp*vec4(p+off,1.0);}';
// Key light + hemisphere environment (sky/ground) + spec + rim; tone mapped and gamma corrected.
const FS='precision mediump float;varying vec3 vn;varying vec3 vp;varying vec3 vc;uniform vec3 col;uniform vec3 emi;uniform float metal;uniform float rough;uniform vec3 eye;uniform float flat_;uniform vec3 sky;uniform vec3 ground;uniform float dim;'+
 'void main(){if(flat_>0.5){gl_FragColor=vec4(col,1.0);return;}vec3 N=normalize(vn);vec3 L=normalize(vec3(.45,.8,.55));vec3 V=normalize(eye-vp);vec3 H=normalize(L+V);'+
 'float d=max(dot(N,L),0.0);float s=pow(max(dot(N,H),0.0),mix(80.0,6.0,rough))*mix(.25,1.0,metal);float rim=pow(1.0-max(dot(N,V),0.0),3.0)*.35;'+
 'vec3 env=mix(ground,sky,N.y*.5+.5);vec3 base=col*vc*mix(1.0,.55,metal);vec3 c=base*(.12+.72*d)+base*env*.55+vec3(s)*mix(vec3(1.0),col,metal)+rim*sky*.8+emi;'+
 'c=c*dim;c=c/(c+vec3(.85));gl_FragColor=vec4(pow(c,vec3(1.0/2.2)),1.0);}';
export const BACKGROUNDS=Object.freeze({
 studio:{label:'Studio',clear:[.066,.072,.086],grid:[.2,.23,.27],sky:[.55,.62,.75],ground:[.16,.13,.11]},
 neutral:{label:'Neutral',clear:[.32,.33,.35],grid:[.42,.43,.45],sky:[.8,.8,.82],ground:[.3,.3,.3]},
 light:{label:'Ljus',clear:[.9,.9,.91],grid:[.78,.79,.81],sky:[1,1,1],ground:[.55,.52,.5]}
});
export const VIEWS=Object.freeze({front:{label:'Fram',yaw:0,pitch:.12},side:{label:'Sida',yaw:Math.PI/2,pitch:.12},
 back:{label:'Bak',yaw:Math.PI,pitch:.12},top:{label:'Topp',yaw:.0001,pitch:1.45},hero:{label:'3/4',yaw:.6,pitch:.18}});

/** Minimal WebGL stage. models: [{model,offset}] already skinned; bones: optional overlay segments. */
export function createStage(canvas){
 const gl=canvas.getContext('webgl',{antialias:true,preserveDrawingBuffer:true});
 if(!gl)return null;
 const sh=(type,src)=>{const s=gl.createShader(type);gl.shaderSource(s,src);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error('SHADER_FAILED');return s;};
 const prog=gl.createProgram();gl.attachShader(prog,sh(gl.VERTEX_SHADER,VS));gl.attachShader(prog,sh(gl.FRAGMENT_SHADER,FS));gl.linkProgram(prog);
 const loc={p:gl.getAttribLocation(prog,'p'),n:gl.getAttribLocation(prog,'n'),c:gl.getAttribLocation(prog,'c')};
 // Vertex colour defaults to white (no COLOR_0 → the material colour alone).
 const noColor=()=>{if(loc.c>=0){gl.disableVertexAttribArray(loc.c);gl.vertexAttrib3f(loc.c,1,1,1);}};
 const u=Object.fromEntries(['mvp','off','col','emi','metal','rough','eye','flat_','sky','ground','dim'].map(k=>[k,gl.getUniformLocation(prog,k)]));
 const uint=!!gl.getExtension('OES_element_index_uint');
 const buffers=new WeakMap();
 const grid=[];for(let i=-4;i<=4;i++){grid.push(i*.5,0,-2,i*.5,0,2,-2,0,i*.5,2,0,i*.5);}
 const gridBuf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,gridBuf);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(grid),gl.STATIC_DRAW);
 const lineBuf=gl.createBuffer(),zero=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,zero);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(3*4096),gl.STATIC_DRAW);
 const mat=(yaw,pitch,dist,aspect,target)=>{
  const ex=target[0]+Math.sin(yaw)*Math.cos(pitch)*dist,ey=target[1]+Math.sin(pitch)*dist,ez=target[2]+Math.cos(yaw)*Math.cos(pitch)*dist;
  const f=[target[0]-ex,target[1]-ey,target[2]-ez],fl=Math.hypot(...f);f.forEach((v,i)=>f[i]=v/fl);
  const s=[f[1]*0-f[2]*1,f[2]*0-f[0]*0,f[0]*1-f[1]*0],sl=Math.hypot(...s)||1;s.forEach((v,i)=>s[i]=v/sl);
  const up=[s[1]*f[2]-s[2]*f[1],s[2]*f[0]-s[0]*f[2],s[0]*f[1]-s[1]*f[0]];
  const view=[s[0],up[0],-f[0],0,s[1],up[1],-f[1],0,s[2],up[2],-f[2],0,-(s[0]*ex+s[1]*ey+s[2]*ez),-(up[0]*ex+up[1]*ey+up[2]*ez),f[0]*ex+f[1]*ey+f[2]*ez,1];
  const fov=1/Math.tan(.42),near=.05,far=80,proj=[fov/aspect,0,0,0,0,fov,0,0,0,0,(far+near)/(near-far),-1,0,0,2*far*near/(near-far),0];
  const out=new Float32Array(16);for(let c=0;c<4;c++)for(let r=0;r<4;r++){let v=0;for(let k=0;k<4;k++)v+=proj[k*4+r]*view[c*4+k];out[c*4+r]=v;}
  return {mvp:out,eye:[ex,ey,ez],right:s,up};
 };
 const elementBuffer=(data,count32)=>{const b=gl.createBuffer();gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,b);
  if(count32&&uint){gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,data,gl.STATIC_DRAW);return {b,type:gl.UNSIGNED_INT};}
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,Uint16Array.from(data),gl.STATIC_DRAW);return {b,type:gl.UNSIGNED_SHORT};};
 return {
  /** Camera basis for panning (right/up in world space). */
  basis(yaw,pitch,dist,target){return mat(yaw,pitch,dist,1,target);},
  draw({models,yaw,pitch,dist,target,bones=null,wireframe=false,background='studio',highlight=null}){
   const bg=BACKGROUNDS[background]||BACKGROUNDS.studio;
   const w=canvas.clientWidth||canvas.width,h=canvas.clientHeight||canvas.height,dpr=Math.min(2,window.devicePixelRatio||1);
   if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){canvas.width=Math.max(1,Math.round(w*dpr));canvas.height=Math.max(1,Math.round(h*dpr));}
   gl.viewport(0,0,canvas.width,canvas.height);gl.clearColor(...bg.clear,1);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
   gl.enable(gl.DEPTH_TEST);gl.enable(gl.CULL_FACE);gl.useProgram(prog);
   const {mvp,eye}=mat(yaw,pitch,dist,canvas.width/canvas.height,target);
   gl.uniformMatrix4fv(u.mvp,false,mvp);gl.uniform3fv(u.eye,eye);gl.uniform3fv(u.sky,bg.sky);gl.uniform3fv(u.ground,bg.ground);gl.uniform1f(u.dim,1);
   gl.uniform1f(u.flat_,1);gl.uniform3f(u.off,0,0,0);gl.uniform3fv(u.col,bg.grid);
   gl.bindBuffer(gl.ARRAY_BUFFER,gridBuf);gl.enableVertexAttribArray(loc.p);gl.vertexAttribPointer(loc.p,3,gl.FLOAT,false,0,0);
   gl.bindBuffer(gl.ARRAY_BUFFER,zero);gl.enableVertexAttribArray(loc.n);gl.vertexAttribPointer(loc.n,3,gl.FLOAT,false,0,0);
   noColor();gl.drawArrays(gl.LINES,0,grid.length/3);
   gl.uniform1f(u.flat_,wireframe?1:0);
   for(const {model,offset} of models){
    gl.uniform3fv(u.off,offset);
    for(const p of model.prims){
     let b=buffers.get(p);
     if(!b){const big=p.positions.length/3>65535;const tri=elementBuffer(p.indices,big);
      b={pos:gl.createBuffer(),nrm:gl.createBuffer(),idx:tri.b,type:tri.type,count:p.indices.length,lines:null,big,col:null};
      if(p.colors&&loc.c>=0){b.col=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,b.col);gl.bufferData(gl.ARRAY_BUFFER,p.colors,gl.STATIC_DRAW);}
      buffers.set(p,b);}
     if(b.col&&!wireframe){gl.bindBuffer(gl.ARRAY_BUFFER,b.col);gl.enableVertexAttribArray(loc.c);gl.vertexAttribPointer(loc.c,3,gl.FLOAT,false,0,0);}else noColor();
     gl.bindBuffer(gl.ARRAY_BUFFER,b.pos);gl.bufferData(gl.ARRAY_BUFFER,p.out.positions,gl.DYNAMIC_DRAW);gl.vertexAttribPointer(loc.p,3,gl.FLOAT,false,0,0);
     gl.bindBuffer(gl.ARRAY_BUFFER,b.nrm);gl.bufferData(gl.ARRAY_BUFFER,p.out.normals,gl.DYNAMIC_DRAW);gl.vertexAttribPointer(loc.n,3,gl.FLOAT,false,0,0);
     const m=p.material,faded=highlight&&m.name!==highlight;
     gl.uniform1f(u.dim,faded?.22:1);
     if(wireframe){
      if(!b.lines){const t=p.indices,l=new Uint32Array(t.length*2);for(let i=0;i<t.length;i+=3){l.set([t[i],t[i+1],t[i+1],t[i+2],t[i+2],t[i]],i*2);}
       const lb=elementBuffer(l,b.big);b.lines={idx:lb.b,type:lb.type,count:l.length};}
      gl.uniform3fv(u.col,faded?m.color.map(c=>c*.25):m.color);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,b.lines.idx);gl.drawElements(gl.LINES,b.lines.count,b.lines.type,0);
     }else{
      gl.uniform3fv(u.col,m.color);gl.uniform3fv(u.emi,m.emissive);gl.uniform1f(u.metal,m.metallic);gl.uniform1f(u.rough,m.roughness);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,b.idx);gl.drawElements(gl.TRIANGLES,b.count,b.type,0);
     }
    }
   }
   gl.uniform1f(u.dim,1);
   if(bones){
    const seg=[];for(const {list,offset} of bones)for(const b of list)if(b.parent>=0){const a=list[b.parent].at;seg.push(a[0]+offset[0],a[1],a[2]+offset[2],b.at[0]+offset[0],b.at[1],b.at[2]+offset[2]);}
    noColor();gl.disable(gl.DEPTH_TEST);gl.uniform1f(u.flat_,1);gl.uniform3f(u.off,0,0,0);gl.uniform3f(u.col,1,.55,.15);
    gl.bindBuffer(gl.ARRAY_BUFFER,lineBuf);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(seg),gl.DYNAMIC_DRAW);gl.vertexAttribPointer(loc.p,3,gl.FLOAT,false,0,0);
    gl.drawArrays(gl.LINES,0,seg.length/3);
   }
  },
  dispose(){gl.getExtension('WEBGL_lose_context')?.loseContext();}
 };
}

/** Frame a model: focus height and distance from its bind-pose bounds. */
export function frameModel(model){
 let top=0,low=Infinity,reach=0;
 for(const p of model.prims)for(let i=0;i<p.positions.length;i+=3){top=Math.max(top,p.positions[i+1]);low=Math.min(low,p.positions[i+1]);reach=Math.max(reach,Math.abs(p.positions[i]),Math.abs(p.positions[i+2]));}
 const height=Math.max(.1,top-(Number.isFinite(low)?low:0));
 // Small props (a skull, a sword) are framed closer than a body; wide dioramas further out.
 return {height,width:reach*2,focus:Math.max(top<1.2?top*.5:.5,top*.5),dist:Math.max(Math.min(2.8,Math.max(top,reach*2)*2.2),top*1.9,reach*2.4)};
}

/** Interactive viewport: orbit, pan, zoom (mouse, wheel, touch pinch), views, wireframe, skeleton,
 * background, material highlight and clip playback. Returns a controller; owns its RAF loop. */
export function createViewport(canvas,{onFrame=null}={}){
 let stage=null;try{stage=createStage(canvas);}catch{stage=null;}
 const clock=createMotionClock({hz:120,maxCatchUp:32});
 let origin=0,droppedTicks=0;
 const resetTime=(t=0)=>{origin=t;clock.seek(0);};
 const s={model:null,frame:null,clip:null,t:0,playing:true,speed:1,loop:true,yaw:.6,pitch:.18,dist:3.6,target:[0,.95,0],home:null,
  wireframe:false,skeleton:false,background:'studio',highlight:null,raf:0,last:0,pointers:new Map(),gesture:null,dirty:true,lastPose:null,tapAt:0};
 const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
 function reset(view='hero'){
  if(!s.home)return;const v=VIEWS[view]||VIEWS.hero;
  s.yaw=v.yaw;s.pitch=v.pitch;s.dist=s.home.dist;s.target=[0,s.home.focus,0];s.dirty=true;
 }
 function load(bytes){
  const model=prepareSkinnedModel(bytes);
  s.model=model;s.frame=frameModel(model);s.home={dist:s.frame.dist,focus:s.frame.focus};
  s.clip=model.clips.find(c=>/^idle$/i.test(c.name))||model.clips[0]||null;s.t=0;resetTime();droppedTicks=0;s.highlight=null;s.lastPose=null;reset('hero');start();
  return {clips:model.clips.map(c=>({name:c.name,duration:c.duration,index:c.index})),triangles:model.triangles,joints:model.joints.length,
   materials:[...new Map(model.prims.map(p=>[p.material.name,p.material])).values()].map(m=>({name:m.name,color:m.color,metallic:m.metallic,roughness:m.roughness,emissive:m.emissive})),
   height:s.frame.height,width:s.frame.width};
 }
 function tick(now){
  s.raf=requestAnimationFrame(tick);
  const dt=Math.min(.1,(now-(s.last||now))/1000);s.last=now;
  if(!s.model||!stage)return;
  const c=s.clip;
  if(c&&s.playing){clock.play();const step=clock.advance(dt*s.speed,()=>{});droppedTicks+=step.droppedTicks;const t=origin+(step.tick+step.alpha)/step.hz;if(t>=c.duration){if(s.loop)s.t=t%Math.max(c.duration,1e-3);else{s.t=c.duration;s.playing=false;clock.pause();}}else s.t=t;}
  const key=(c?c.index:-1)+':'+(c?Math.min(s.t,c.duration).toFixed(4):'0');
  let bones=null;
  if(key!==s.lastPose){const f=skinFrame(s.model,c?c.index:null,c?Math.min(s.t,c.duration):0);s.bonesCache=f.bones;s.lastPose=key;s.dirty=true;}
  if(s.skeleton)bones=[{list:s.bonesCache||[],offset:[0,0,0]}];
  if(!s.dirty&&!s.playing)return;
  stage.draw({models:[{model:s.model,offset:[0,0,0]}],yaw:s.yaw,pitch:s.pitch,dist:s.dist*aspectFit(),target:s.target,bones,wireframe:s.wireframe,background:s.background,highlight:s.highlight});
  s.dirty=false;onFrame?.(api.snapshot());
 }
 // A portrait viewport (phone, split view) sees less width at the same distance: back off to keep the whole body in frame.
 function aspectFit(){const a=(canvas.clientWidth||1)/(canvas.clientHeight||1);if(a!==s.aspect){s.aspect=a;s.dirty=true;}return Math.max(1,Math.min(2.2,1.15/a));}
 function start(){if(!s.raf&&stage){s.last=0;s.raf=requestAnimationFrame(tick);}}
 function pan(dx,dy){
  const b=stage.basis(s.yaw,s.pitch,s.dist,s.target),k=s.dist*.0016;
  for(let i=0;i<3;i++)s.target[i]+=(-b.right[i]*dx+b.up[i]*dy)*k;
  s.target[1]=clamp(s.target[1],-2,8);s.dirty=true;
 }
 const zoom=f=>{s.dist=clamp(s.dist*f,.6,40);s.dirty=true;};
 // Pointer gestures: one pointer orbits (or pans with right button/shift), two pointers pinch-zoom and pan.
 canvas.addEventListener('pointerdown',e=>{
  canvas.setPointerCapture(e.pointerId);s.pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
  if(s.pointers.size===1){
   const now=performance.now();if(e.pointerType==='touch'&&now-s.tapAt<300){reset('hero');s.tapAt=0;}else s.tapAt=now;
   s.gesture={mode:e.button===2||e.shiftKey?'pan':'orbit'};
  }else if(s.pointers.size===2){const [a,b]=[...s.pointers.values()];s.gesture={mode:'pinch',d:Math.hypot(a.x-b.x,a.y-b.y),c:{x:(a.x+b.x)/2,y:(a.y+b.y)/2}};}
 });
 canvas.addEventListener('pointermove',e=>{
  const prev=s.pointers.get(e.pointerId);if(!prev||!s.gesture)return;
  const next={x:e.clientX,y:e.clientY};s.pointers.set(e.pointerId,next);
  if(s.gesture.mode==='pinch'&&s.pointers.size===2){
   const [a,b]=[...s.pointers.values()],d=Math.hypot(a.x-b.x,a.y-b.y),c={x:(a.x+b.x)/2,y:(a.y+b.y)/2};
   if(s.gesture.d>0)zoom(s.gesture.d/Math.max(1,d));pan(c.x-s.gesture.c.x,c.y-s.gesture.c.y);s.gesture.d=d;s.gesture.c=c;return;
  }
  const dx=next.x-prev.x,dy=next.y-prev.y;
  if(s.gesture.mode==='pan')pan(dx,dy);
  else{s.yaw-=dx*.01;s.pitch=clamp(s.pitch+dy*.008,-1.2,1.5);s.dirty=true;}
 });
 const end=e=>{s.pointers.delete(e.pointerId);if(s.pointers.size===0)s.gesture=null;else if(s.pointers.size===1)s.gesture={mode:'orbit'};};
 canvas.addEventListener('pointerup',end);canvas.addEventListener('pointercancel',end);
 canvas.addEventListener('contextmenu',e=>e.preventDefault());
 canvas.addEventListener('wheel',e=>{e.preventDefault();zoom(e.deltaY>0?1.1:.9);},{passive:false});
 canvas.addEventListener('dblclick',()=>reset('hero'));
 canvas.addEventListener('keydown',e=>{
  const k=e.key;if(k==='ArrowLeft'){s.yaw+=.15;s.dirty=true;}else if(k==='ArrowRight'){s.yaw-=.15;s.dirty=true;}
  else if(k==='ArrowUp'){s.pitch=clamp(s.pitch+.1,-1.2,1.5);s.dirty=true;}else if(k==='ArrowDown'){s.pitch=clamp(s.pitch-.1,-1.2,1.5);s.dirty=true;}
  else if(k==='+'||k==='=')zoom(.9);else if(k==='-')zoom(1.1);else if(k==='0')reset('hero');
  else if(k===' '){e.preventDefault();api.toggle();}else return;e.preventDefault();
 });
 const api={
  available:!!stage,load,reset,
  view(name){reset(name);},
  setClip(name){if(!s.model)return;const c=s.model.clips.find(x=>x.name===name);if(c){s.clip=c;s.t=0;resetTime();droppedTicks=0;s.playing=true;s.dirty=true;}},
  play(){if(s.clip&&s.t>=s.clip.duration){s.t=0;resetTime();}s.playing=true;s.last=0;clock.play();},pause(){s.playing=false;clock.pause();},toggle(){s.playing?api.pause():api.play();},
  seek(fraction){if(!s.clip)return;s.playing=false;s.t=clamp(fraction,0,1)*s.clip.duration;resetTime(s.t);clock.pause();s.dirty=true;},
  setSpeed(v){const n=Number(v);if(Number.isFinite(n)&&n>0)s.speed=clamp(n,.1,2);},setLoop(v){s.loop=!!v;},
  setWireframe(v){s.wireframe=!!v;s.dirty=true;},setSkeleton(v){s.skeleton=!!v;s.dirty=true;},
  setBackground(v){if(BACKGROUNDS[v]){s.background=v;s.dirty=true;}},setHighlight(v){s.highlight=v||null;s.dirty=true;},
  zoom,pan,
  /** Small still of the current view (used as the gallery thumbnail of this exact asset). */
  thumbnail(size=256){
   if(!stage||!s.model)return null;s.dirty=true;
   stage.draw({models:[{model:s.model,offset:[0,0,0]}],yaw:s.yaw,pitch:s.pitch,dist:s.dist*aspectFit(),target:s.target,wireframe:false,background:s.background});
   const out=document.createElement('canvas'),w=canvas.width,h=canvas.height,side=Math.min(w,h);out.width=out.height=size;
   out.getContext('2d').drawImage(canvas,(w-side)/2,(h-side)/2,side,side,0,0,size,size);
   const webp=out.toDataURL('image/webp',.82);return webp.startsWith('data:image/webp')?webp:out.toDataURL('image/png');
  },
  snapshot(){const c=s.clip;return {loaded:!!s.model,clip:c?.name||null,t:Math.round(s.t*1000)/1000,duration:c?.duration||0,playing:s.playing,clock:clock.snapshot(),droppedTicks,
   yaw:Math.round(s.yaw*100)/100,pitch:Math.round(s.pitch*100)/100,dist:Math.round(s.dist*100)/100,target:s.target.map(v=>Math.round(v*100)/100),
   wireframe:s.wireframe,skeleton:s.skeleton,background:s.background,highlight:s.highlight,triangles:s.model?.triangles||0};},
  dispose(){cancelAnimationFrame(s.raf);s.raf=0;stage?.dispose();}
 };
 return api;
}
