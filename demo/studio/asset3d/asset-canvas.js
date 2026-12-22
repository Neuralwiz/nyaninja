import {createViewport} from './asset-viewport.js';
// Host supplies authorized immutable bytes and the exact expected digest.
// No network, storage or mission authority lives in the canvas.
export function mountAssetCanvas(container,{onSelection=()=>{}}={}){
 const root=document.createElement('section');
 root.style.cssText='display:grid;grid-template-rows:minmax(240px,1fr) auto;min-height:320px;height:100%;background:#111318;color:#eee;border-radius:12px;overflow:hidden';
 const canvas=document.createElement('canvas');canvas.tabIndex=0;canvas.setAttribute('aria-label','Interactive 3D asset');canvas.style.cssText='width:100%;height:100%;min-height:240px;touch-action:none';
 const bar=document.createElement('div');bar.style.cssText='display:flex;align-items:center;gap:8px;padding:10px;flex-wrap:wrap';
 const status=document.createElement('span');status.setAttribute('role','status');
 const clips=document.createElement('select');clips.setAttribute('aria-label','Animation');
 const seek=document.createElement('input');seek.type='range';seek.min='0';seek.max='1';seek.step='.001';seek.setAttribute('aria-label','Animation position');
 const button=(label,fn)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.addEventListener('click',fn);bar.append(b);return b;};
 let disposed=false,generation=0,selection=null;
 const viewport=createViewport(canvas,{onFrame:()=>{if(disposed)return;const s=viewport.snapshot();if(s.duration&&document.activeElement!==seek)seek.value=String(s.t/s.duration);}});
 button('Play / pause',()=>viewport.toggle());button('Reset view',()=>viewport.reset('hero'));
 let skeleton=false;button('Skeleton',()=>viewport.setSkeleton(skeleton=!skeleton));
 bar.append(clips,seek,status);root.append(canvas,bar);container.append(root);
 clips.addEventListener('change',()=>viewport.setClip(clips.value));seek.addEventListener('input',()=>viewport.seek(Number(seek.value)));
 return {
 async load({bytes,sha256,projectId,assetId,versionId}){
  const ticket=++generation;
  if(disposed)throw Error('ASSET_CANVAS_DISPOSED');
  if(!viewport.available)throw Error('WEBGL_UNAVAILABLE');
  if(!projectId||!assetId||!versionId||! /^[a-f0-9]{64}$/.test(sha256))throw Error('ASSET_IDENTITY_REQUIRED');
  const copy=new Uint8Array(bytes).slice();
  if(copy.byteLength>16*1024*1024)throw Error('ASSET_PREVIEW_TOO_LARGE');
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',copy)),x=>x.toString(16).padStart(2,'0')).join('');
  if(disposed||ticket!==generation)return false;
  if(digest!==sha256)throw Error('ASSET_DIGEST_MISMATCH');
  const model=viewport.load(copy);
  clips.replaceChildren();
  for(const c of model?.clips||[]){const o=document.createElement('option');o.value=c.name;o.textContent=c.name;clips.append(o);}
  selection=Object.freeze({projectId,assetId,versionId,sha256});
  status.textContent=versionId;onSelection(selection);return true;
 },
 selection:()=>selection,
 snapshot:()=>viewport.snapshot(),
 dispose(){if(disposed)return;disposed=true;generation++;selection=null;viewport.dispose();root.remove();}
 };
}
