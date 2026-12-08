import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {decodeRaster,encodePng} from '../src/core/game-asset-raster-tools.mjs';
import {createGameAssetRasterTool} from '../src/core/game-asset-raster-tool.mjs';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function fixture(width=4,height=4){const data=new Uint8ClampedArray(width*height*4);for(let y=0;y<height;y++)for(let x=0;x<width;x++){const i=(y*width+x)*4;data[i]=x*40+30;data[i+1]=y*40+20;data[i+2]=90;data[i+3]=255;}return encodePng({width,height,data});}
function setup(bytes){
 const digest=hash(bytes),source={assetId:'hero-source',kind:'character',role:'hero sprite',path:'public/assets/hero/source.png',contentType:'image/png',size:bytes.length,sha256:digest,objectKey:digest,binding:{gameObjectId:'hero'}};
 const assets=new Map([[source.assetId,source]]),stored=[];
 const projectCoordinator={getProjectAsset:async({assetId})=>assets.get(assetId)??null,putProjectAsset:async input=>{const sha=hash(input.bytes);assets.set(input.assetId,{...input,sha256:sha});stored.push({...input,sha256:sha});return {assetId:input.assetId,path:input.path,sha256:sha,version:1};}};
 const bucket={get:async key=>key===digest?{size:bytes.length,customMetadata:{sha256:digest,projectId:'project-1'},arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)}:null};
 return {tool:createGameAssetRasterTool({projectCoordinator,bucket,projectId:'project-1'}),stored,source};
}
test('creates a hash-bound, non-destructive cropped PNG derivative',async()=>{
 const bytes=await fixture(),{tool,stored,source}=setup(bytes);
 const result=await tool.execute({sourceAssetId:source.assetId,expectedSha256:source.sha256,operations:[{op:'crop',x:1,y:1,width:2,height:2}],outputAssetId:'hero-crop',outputPath:'public/assets/hero/crop.png'});
 assert.equal(result.status,'created');assert.equal(result.source.sha256,source.sha256);assert.deepEqual([result.output.width,result.output.height],[2,2]);
 assert.equal(result.output.contentType,'image/png');assert.equal(stored.length,1);assert.equal(stored[0].binding.gameObjectId,'hero');assert.equal(stored[0].expectedSha256,null);
});
test('slices a sheet into real frame assets with contiguous animation bindings',async()=>{
 const bytes=await fixture(8,8),{tool,stored,source}=setup(bytes);
 const result=await tool.execute({sourceAssetId:source.assetId,expectedSha256:source.sha256,operations:[],slice:{cols:2,rows:2,
  outputAssetIds:['hero-walk-0','hero-walk-1','hero-walk-2','hero-walk-3'],outputPathBase:'public/assets/hero/walk',animationState:'walk',sequenceId:'walk',fps:10,loop:true,pivot:{x:0.5,y:0.94}}});
 assert.equal(result.status,'created');assert.equal(result.frames.length,4);assert.deepEqual(stored.map(x=>x.binding.frameIndex),[0,1,2,3]);
 assert.ok(stored.every(x=>x.binding.gameObjectId==='hero'&&x.binding.animationState==='walk'));
 assert.ok(stored.every(x=>x.binding.pivot?.x===0.5&&x.binding.pivot?.y===0.94));
 assert.deepEqual(result.animation.pivot,{x:0.5,y:0.94});
 assert.ok(result.animation.frames.every(x=>/^[a-f0-9]{64}$/.test(x.expectedSha256)));assert.match(result.nextAction,/game_asset_sequence/);
});
test('rejects invalid authored pivots before writing any animation frames',async()=>{
 const bytes=await fixture(8,8),{tool,stored,source}=setup(bytes);
 await assert.rejects(()=>tool.execute({sourceAssetId:source.assetId,expectedSha256:source.sha256,operations:[],slice:{cols:2,rows:2,outputAssetIds:['hero-walk-0','hero-walk-1','hero-walk-2','hero-walk-3'],outputPathBase:'public/assets/hero/walk',animationState:'walk',sequenceId:'walk',pivot:{x:1.2,y:0.5}}}),/GAME_ASSET_SLICE_INPUT_INVALID/);
 assert.equal(stored.length,0);
});
test('rejects stale hashes, inexact grids and unsafe output paths before writing',async()=>{
 const bytes=await fixture(7,8),{tool,stored,source}=setup(bytes);
 await assert.rejects(()=>tool.execute({sourceAssetId:source.assetId,expectedSha256:'0'.repeat(64),operations:[{op:'trim'}],outputAssetId:'hero-crop',outputPath:'public/assets/hero/crop.png'}),/GAME_ASSET_CAS_CONFLICT/);
 await assert.rejects(()=>tool.execute({sourceAssetId:source.assetId,expectedSha256:source.sha256,operations:[],slice:{cols:2,rows:2,outputAssetIds:['a1','a2','a3','a4'],outputPathBase:'public/assets/hero/walk',animationState:'walk',sequenceId:'walk'}}),/GAME_ASSET_SPRITE_SHEET_GRID_NOT_EXACT/);
 await assert.rejects(()=>tool.execute({sourceAssetId:source.assetId,expectedSha256:source.sha256,operations:[{op:'trim'}],outputAssetId:'hero-crop',outputPath:'public/assets/../outside.png'}),/GAME_ASSET_PROCESS_OUTPUT_INVALID/);
 assert.equal(stored.length,0);
});
test('rejects unsupported raster encodings instead of guessing',async()=>{
 const bytes=await fixture(),{source}=setup(bytes),badSource={...source,contentType:'image/webp'};
 const projectCoordinator={getProjectAsset:async()=>badSource,putProjectAsset:async()=>{throw new Error('SHOULD_NOT_WRITE');}};
 const bucket={get:async()=>({size:bytes.length,customMetadata:{sha256:source.sha256,projectId:'project-1'},arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)})};
 const tool=createGameAssetRasterTool({projectCoordinator,bucket,projectId:'project-1'});
 await assert.rejects(()=>tool.execute({sourceAssetId:source.assetId,expectedSha256:source.sha256,operations:[{op:'trim'}],outputAssetId:'hero-new',outputPath:'public/assets/hero/new.png'}),/GAME_ASSET_PROCESS_SOURCE_UNSUPPORTED/);
});

async function alphaStrip(){
 const width=8,height=4,data=new Uint8ClampedArray(width*height*4);
 const paint=(x0,y0,x1,y1,color)=>{for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){const i=(y*width+x)*4;data.set([...color,255],i);}};
 paint(1,0,3,2,[220,80,40]);paint(4,0,8,4,[80,180,120]);
 return encodePng({width,height,data});
}
function alphaBounds(image){
 let x0=image.width,y0=image.height,x1=-1,y1=-1;
 for(let y=0;y<image.height;y++)for(let x=0;x<image.width;x++)if(image.data[(y*image.width+x)*4+3]>12){x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);}
 return x1<0?null:{x:x0,y:y0,width:x1-x0+1,height:y1-y0+1};
}
test('normalizes sprite strips with one shared scale and a stable bottom-centre geometric anchor',async()=>{
 const bytes=await alphaStrip(),{tool,stored,source}=setup(bytes);
 const result=await tool.execute({sourceAssetId:source.assetId,expectedSha256:source.sha256,operations:[],slice:{
  cols:2,rows:1,outputAssetIds:['hero-walk-normal-0','hero-walk-normal-1'],outputPathBase:'public/assets/hero/walk-normal',
  animationState:'walk',sequenceId:'walk-normal',normalize:{padding:1,pixelArt:true}
 }});
 assert.equal(result.status,'created');
 const report=result.spriteSheet.normalization;
 assert.equal(report.mode,'shared-scale-bottom-center');assert.equal(report.sharedScale,0.5);
 assert.equal(report.semanticFootContact,'not_inferred');assert.equal(report.contentArea.ratio,0.25);
 const images=await Promise.all(stored.map(row=>decodeRaster(row.bytes)));
 const boxes=images.map(alphaBounds);
 assert.deepEqual(images.map(row=>[row.width,row.height]),[[4,4],[4,4]]);
 assert.deepEqual(boxes,[{x:1,y:2,width:1,height:1},{x:1,y:1,width:2,height:2}]);
 assert.ok(boxes.every(box=>Math.abs(box.x+box.width/2-2)<=0.5&&box.y+box.height===3));
 assert.ok(stored.every(row=>row.binding.animationState==='walk'));
});
test('refuses transparent-strip normalization when any frame has no visible pixels',async()=>{
 const width=8,height=4,data=new Uint8ClampedArray(width*height*4);
 for(let y=0;y<4;y++)for(let x=0;x<4;x++){const i=(y*width+x)*4;data.set([200,90,40,255],i);}
 const bytes=await encodePng({width,height,data}),{tool,stored,source}=setup(bytes);
 await assert.rejects(()=>tool.execute({sourceAssetId:source.assetId,expectedSha256:source.sha256,operations:[],slice:{
  cols:2,rows:1,outputAssetIds:['hero-empty-0','hero-empty-1'],outputPathBase:'public/assets/hero/empty',
  animationState:'walk',sequenceId:'walk-empty',normalize:{padding:1}
 }}),/RASTER_SPRITE_FRAME_EMPTY/);
 assert.equal(stored.length,0);
});

test('requires a transparent or cutout background before sprite-strip normalization',async()=>{
 const bytes=await fixture(8,4),{tool,stored,source}=setup(bytes);
 await assert.rejects(()=>tool.execute({sourceAssetId:source.assetId,expectedSha256:source.sha256,operations:[],slice:{
  cols:2,rows:1,outputAssetIds:['hero-opaque-0','hero-opaque-1'],outputPathBase:'public/assets/hero/opaque',
  animationState:'walk',sequenceId:'walk-opaque',normalize:{padding:1}
 }}),/RASTER_SPRITE_FRAME_TRANSPARENCY_REQUIRED/);
 assert.equal(stored.length,0);
});
