import { createHash } from 'node:crypto';
import { normalizeOps, runRasterOps, runRasterSlice } from './game-asset-raster-tools.mjs';
import { inspectRasterImage } from './game-asset-animation-sequence.mjs';
const HASH=/^[a-f0-9]{64}$/, ID=/^[a-z0-9][a-z0-9._-]{1,63}$/;
const MAX_INPUT_BYTES=4*1024*1024, MAX_OUTPUT_BYTES=8*1024*1024;
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=code=>{throw new Error(code);};
const safePath=path=>typeof path==='string'&&path.length<=220&&path.startsWith('public/assets/')&&path.endsWith('.png')&&!path.includes('\\')&&path.split('/').every(part=>part&&part!=='.'&&part!=='..'&&!part.startsWith('.'))&&/^[A-Za-z0-9._/-]+$/.test(path);
const safePathBase=path=>typeof path==='string'&&path.length<=210&&path.startsWith('public/assets/')&&!/\.(?:png|jpe?g|webp|avif)$/i.test(path)&&!path.includes('\\')&&path.split('/').every(part=>part&&part!=='.'&&part!=='..'&&!part.startsWith('.'))&&/^[A-Za-z0-9._/-]+$/.test(path);
export const GAME_ASSET_PROCESS_INPUT_SCHEMA=Object.freeze({
 type:'object',properties:{
  sourceAssetId:{type:'string',pattern:'^[a-z0-9][a-z0-9._-]{1,63}$'},expectedSha256:{type:'string',pattern:'^[a-f0-9]{64}$'},
  operations:{type:'array',minItems:0,maxItems:12,items:{type:'object',properties:{
   op:{type:'string',enum:['crop','trim','cutout','resize','pad','flip','rotate','adjust','outline','seamless']},
   fraction:{type:'boolean'},x:{type:'number'},y:{type:'number'},width:{type:'number'},height:{type:'number'},tolerance:{type:'number'},
   margin:{type:'number'},feather:{type:'number'},color:{type:'array',minItems:3,maxItems:3,items:{type:'integer',minimum:0,maximum:255}},
   fit:{type:'string',enum:['contain','cover','stretch']},pixelArt:{type:'boolean'},square:{type:'boolean'},axis:{type:'string',enum:['x','y']},
   degrees:{type:'number'},brightness:{type:'number'},contrast:{type:'number'},saturation:{type:'number'},hue:{type:'number'},
   temperature:{type:'number'},gamma:{type:'number'},blend:{type:'number'}
  },required:['op'],additionalProperties:false}},
  outputAssetId:{type:'string',pattern:'^[a-z0-9][a-z0-9._-]{1,63}$'},outputPath:{type:'string',minLength:16,maxLength:220},
  outputRole:{type:'string',minLength:1,maxLength:180},
  slice:{type:'object',properties:{
   cols:{type:'integer',minimum:1,maximum:16},rows:{type:'integer',minimum:1,maximum:16},
   outputAssetIds:{type:'array',minItems:2,maxItems:64,items:{type:'string',pattern:'^[a-z0-9][a-z0-9._-]{1,63}$'}},
   outputPathBase:{type:'string',minLength:16,maxLength:210},animationState:{type:'string',pattern:'^[a-z][a-z0-9_-]{0,31}$'},
   sequenceId:{type:'string',minLength:2,maxLength:64},fps:{type:'integer',minimum:1,maximum:24},loop:{type:'boolean'},
   normalize:{type:'object',properties:{padding:{type:'integer',minimum:0,maximum:64},pixelArt:{type:'boolean'},alphaThreshold:{type:'integer',minimum:1,maximum:255}},additionalProperties:false},
   pivot:{type:'object',properties:{x:{type:'number',minimum:0,maximum:1},y:{type:'number',minimum:0,maximum:1}},required:['x','y'],additionalProperties:false}
  },required:['cols','rows','outputAssetIds','outputPathBase','animationState','sequenceId'],additionalProperties:false}
 },required:['sourceAssetId','expectedSha256','operations'],additionalProperties:false
});
export function createGameAssetRasterTool({projectCoordinator,bucket,projectId}={}) {
 if(typeof projectId!=='string'||!projectId||typeof projectCoordinator?.getProjectAsset!=='function'||typeof projectCoordinator?.putProjectAsset!=='function'||typeof bucket?.get!=='function')fail('GAME_ASSET_PROCESS_ADAPTERS_REQUIRED');
 return {
  name:'game_asset_process',
  description:'Inspect and non-destructively process an existing project-owned PNG/JPEG game asset using deterministic crop, alpha trim, background cutout, resize, padding, flip, rotate, colour adjustment, outline and seamless-texture operations. Can slice an exact grid sheet into separately stored PNG frames with stable bindings. Optional slice.normalize trims visible alpha bounds per frame, computes one shared scale from the largest pose and bottom-centre aligns every frame; it requires transparent/cutout artwork and does not infer semantic foot contact or judge motion quality. Reuses the existing private R2 inventory, hashes and CAS. For animation, call game_asset_sequence with returned IDs and hashes.',
  risk:'write',version:'1.0.0',capabilities:['workspace.read','workspace.write'],effects:['workspace.read','workspace.write'],
  inputSchema:GAME_ASSET_PROCESS_INPUT_SCHEMA,
  execute:async({sourceAssetId,expectedSha256,operations=[],outputAssetId,outputPath,outputRole,slice:sliceSpec}={})=>{
   if(!ID.test(sourceAssetId??'')||!HASH.test(expectedSha256??'')||!Array.isArray(operations)||operations.length>12)fail('GAME_ASSET_PROCESS_INPUT_INVALID');
   const normalizedOps=operations.length?normalizeOps(operations):[];
   if(!sliceSpec&&(!ID.test(outputAssetId??'')||!safePath(outputPath)))fail('GAME_ASSET_PROCESS_OUTPUT_INVALID');
   if(sliceSpec&&(!Array.isArray(sliceSpec.outputAssetIds)||sliceSpec.outputAssetIds.length!==sliceSpec.cols*sliceSpec.rows||
    sliceSpec.outputAssetIds.length<2||sliceSpec.outputAssetIds.length>64||new Set(sliceSpec.outputAssetIds).size!==sliceSpec.outputAssetIds.length||
    !sliceSpec.outputAssetIds.every(id=>ID.test(id))||!safePathBase(sliceSpec.outputPathBase)||
    !/^[a-z][a-z0-9_-]{0,31}$/.test(sliceSpec.animationState??'')||!ID.test(sliceSpec.sequenceId??'')||
    (sliceSpec.fps!==undefined&&(!Number.isSafeInteger(sliceSpec.fps)||sliceSpec.fps<1||sliceSpec.fps>24))||
    (sliceSpec.loop!==undefined&&typeof sliceSpec.loop!=='boolean')||
    (sliceSpec.normalize!==undefined&&(!sliceSpec.normalize||typeof sliceSpec.normalize!=='object'||Array.isArray(sliceSpec.normalize)||
     Object.keys(sliceSpec.normalize).some(key=>!['padding','pixelArt','alphaThreshold'].includes(key))||
     (sliceSpec.normalize.padding!==undefined&&(!Number.isSafeInteger(sliceSpec.normalize.padding)||sliceSpec.normalize.padding<0||sliceSpec.normalize.padding>64))||
     (sliceSpec.normalize.pixelArt!==undefined&&typeof sliceSpec.normalize.pixelArt!=='boolean')||
     (sliceSpec.normalize.alphaThreshold!==undefined&&(!Number.isSafeInteger(sliceSpec.normalize.alphaThreshold)||sliceSpec.normalize.alphaThreshold<1||sliceSpec.normalize.alphaThreshold>255))))||
    (sliceSpec.pivot!==undefined&&(!sliceSpec.pivot||typeof sliceSpec.pivot!=='object'||Array.isArray(sliceSpec.pivot)||
     Object.keys(sliceSpec.pivot).some(key=>!['x','y'].includes(key))||!Number.isFinite(sliceSpec.pivot.x)||!Number.isFinite(sliceSpec.pivot.y)||
     sliceSpec.pivot.x<0||sliceSpec.pivot.x>1||sliceSpec.pivot.y<0||sliceSpec.pivot.y>1))))fail('GAME_ASSET_SLICE_INPUT_INVALID');
   const source=await projectCoordinator.getProjectAsset({projectId,assetId:sourceAssetId});
   if(!source||source.sha256!==expectedSha256)fail('GAME_ASSET_CAS_CONFLICT');
   if(source.scope==='product'||!source.binding||typeof source.binding.gameObjectId!=='string'||!ID.test(source.assetId??'')||
    !HASH.test(source.sha256??'')||!['image/png','image/jpeg'].includes(source.contentType)||
    !Number.isSafeInteger(source.size)||source.size<1||source.size>MAX_INPUT_BYTES||typeof source.objectKey!=='string')fail('GAME_ASSET_PROCESS_SOURCE_UNSUPPORTED');
   const object=await bucket.get(source.objectKey);
   if(!object||object.size!==source.size||object.customMetadata?.sha256!==source.sha256||object.customMetadata?.projectId!==projectId)fail('PROJECT_ASSET_OBJECT_INTEGRITY_FAILED');
   const bytes=new Uint8Array(await object.arrayBuffer());
   if(bytes.byteLength!==source.size||sha256(bytes)!==source.sha256)fail('PROJECT_ASSET_HASH_MISMATCH');
   const dimensions=inspectRasterImage(bytes,source.contentType);
   if(!sliceSpec){
    const processed=await runRasterOps(bytes,operations);
    if(processed.png.byteLength>MAX_OUTPUT_BYTES)fail('GAME_ASSET_PROCESS_OUTPUT_TOO_LARGE');
    const saved=await projectCoordinator.putProjectAsset({projectId,assetId:outputAssetId,kind:source.kind,
     role:String(outputRole||((source.role||'game asset')+' · processed')).slice(0,180),path:outputPath,binding:source.binding,
     contentType:'image/png',bytes:processed.png,expectedSha256:null});
    return {schema:'nyaninja/game-asset-process/v1',status:'created',
     source:{assetId:source.assetId,sha256:source.sha256,dimensions},
     output:{assetId:saved.assetId??outputAssetId,path:saved.path??outputPath,sha256:saved.sha256,width:processed.width,height:processed.height,
      contentType:'image/png',bytes:processed.png.byteLength,operations:processed.ops},verification:'source_hash_verified_output_stored'};
   }
   if(!Number.isSafeInteger(sliceSpec.cols)||!Number.isSafeInteger(sliceSpec.rows)||sliceSpec.cols<1||sliceSpec.rows<1||
    sliceSpec.cols>16||sliceSpec.rows>16||dimensions.width%sliceSpec.cols!==0||dimensions.height%sliceSpec.rows!==0)fail('GAME_ASSET_SPRITE_SHEET_GRID_NOT_EXACT');
   const transformed=await runRasterOps(bytes,normalizedOps);
   if(transformed.width%sliceSpec.cols!==0||transformed.height%sliceSpec.rows!==0)fail('GAME_ASSET_SPRITE_SHEET_GRID_NOT_EXACT');
   const sliced=await runRasterSlice(transformed.png,{cols:sliceSpec.cols,rows:sliceSpec.rows,normalize:sliceSpec.normalize??null}),frames=sliced.frames,created=[];
   for(let index=0;index<frames.length;index++){
    const frame=frames[index],framePath=sliceSpec.outputPathBase+'-'+String(index).padStart(3,'0')+'.png';
    if(frame.png.byteLength>MAX_OUTPUT_BYTES||!safePath(framePath))return {schema:'nyaninja/game-asset-process/v1',status:'partial',created,failedFrameIndex:index,reason:'GAME_ASSET_PROCESS_OUTPUT_TOO_LARGE_OR_PATH_INVALID'};
    const binding={gameObjectId:source.binding.gameObjectId,animationState:sliceSpec.animationState,sequenceId:sliceSpec.sequenceId,frameIndex:index,...(sliceSpec.pivot?{pivot:sliceSpec.pivot}:{})};
    try{
     const saved=await projectCoordinator.putProjectAsset({projectId,assetId:sliceSpec.outputAssetIds[index],kind:source.kind,
      role:((source.role||'game asset')+' · '+sliceSpec.animationState+' frame '+index).slice(0,180),
      path:framePath,binding,contentType:'image/png',bytes:frame.png,expectedSha256:null});
     created.push({assetId:saved.assetId??sliceSpec.outputAssetIds[index],path:saved.path??framePath,sha256:saved.sha256,width:frame.width,height:frame.height,binding});
    }catch(error){return {schema:'nyaninja/game-asset-process/v1',status:'partial',created,failedFrameIndex:index,
     reason:/^[A-Z0-9_:-]{1,100}$/.test(String(error?.message??''))?error.message:'GAME_ASSET_FRAME_STORE_FAILED'};}
   }
   return {schema:'nyaninja/game-asset-process/v1',status:'created',source:{assetId:source.assetId,sha256:source.sha256,dimensions},
    spriteSheet:{width:transformed.width,height:transformed.height,cols:sliceSpec.cols,rows:sliceSpec.rows,frameCount:frames.length,
     frameWidth:frames[0]?.width??0,frameHeight:frames[0]?.height??0,operations:transformed.ops,...(sliced.normalization?{normalization:sliced.normalization}:{})},
    animation:{name:sliceSpec.sequenceId,state:sliceSpec.animationState,fps:sliceSpec.fps??8,loop:sliceSpec.loop!==false,...(sliceSpec.pivot?{pivot:sliceSpec.pivot}:{}),
     frames:created.map(frame=>({assetId:frame.assetId,expectedSha256:frame.sha256}))},
    frames,nextAction:'Call game_asset_sequence with animation.name, the same gameObjectId and animationState, and animation.frames in this exact order. Only that sequence tool verifies stored frame bytes and emits the runtime descriptor.',
    verification:'source_hash_verified_frames_stored'};
  }
 };
}
