import { buildSpriteSheet, SPRITE_ROLES } from './game-asset-procedural-sprites.mjs';

const ID=/^[a-z0-9][a-z0-9._-]{1,63}$/;
const ROLE_KIND={hero:'character',enemy:'enemy',boss:'enemy',pickup:'prop',tiles:'tileset'};
const fail=code=>{throw new Error(code);};

export const GAME_ASSET_PROCEDURAL_SPRITE_SCHEMA=Object.freeze({
 type:'object',
 properties:{
  assetId:{type:'string',pattern:'^[a-z0-9][a-z0-9._-]{1,63}$'},
  path:{type:'string',minLength:20,maxLength:220},
  role:{type:'string',enum:[...SPRITE_ROLES]},
  gameObjectId:{type:'string',minLength:2,maxLength:64},
  seed:{type:'string',minLength:1,maxLength:80},
  kind:{type:'string',enum:['walker','hopper','flyer','spiky','biped_brute','quadruped_beast','serpent','flyer_drake','construct','swarm_queen','colossus']},
  palette:{type:'object',additionalProperties:{type:'string',pattern:'^#[0-9a-fA-F]{6}$'}},
  materials:{type:'array',maxItems:6,items:{type:'object',properties:{name:{type:'string',minLength:1,maxLength:40},color:{type:'string',pattern:'^#[0-9a-fA-F]{6}$'}},required:['name','color'],additionalProperties:false}}
 },
 required:['assetId','path','role','gameObjectId','seed'],
 additionalProperties:false
});

export function createGameAssetProceduralSpriteTool({projectCoordinator,projectId}={}){
 if(typeof projectId!=='string'||!projectId||typeof projectCoordinator?.getProjectAsset!=='function'||
    typeof projectCoordinator?.putProjectAsset!=='function')fail('GAME_ASSET_PROCEDURAL_ADAPTERS_REQUIRED');
 return {
  name:'game_asset_generate_procedural_sprite',
  description:'Create a deterministic, original pixel-art sprite atlas without a paid image-model call. Adapted from Ninja 2D Asset Factory: bounded hero/enemy/boss/pickup/tiles recipes, real RGBA PNG atlas, named animation frames, pivots and frame-level motion/ground-contact/readability QA. Stores the PNG in the existing private project asset inventory with a stable game-object binding. This is a deliberately pixel-art/stylized fallback, not a substitute for high-fidelity raster art or arbitrary 3D assets. Save the returned atlas descriptor with the game source and consume it through NyaKit.loadAtlasAnimation using the exact stored assetId and SHA-256; this decodes the atlas once, crops named frames, preserves the authored pivot and emits hash-bound rendered-frame telemetry. A stored atlas alone is not gameplay integration.',
  risk:'write',version:'1.0.0',capabilities:['workspace.write'],effects:['workspace.write'],
  inputSchema:GAME_ASSET_PROCEDURAL_SPRITE_SCHEMA,
  execute:async({assetId,path,role,gameObjectId,seed,kind,palette,materials}={})=>{
   if(!ID.test(assetId??'')||!/^public\/assets\/(?!.*(?:^|\/)\.\.?\/)[A-Za-z0-9._/-]+\.png$/.test(path??'')||
      path.includes('\\')||path.split('/').some(part=>!part||part==='.'||part==='..'||part.startsWith('.'))||
      !SPRITE_ROLES.includes(role)||typeof gameObjectId!=='string'||gameObjectId.length<2||gameObjectId.length>64||
      typeof seed!=='string'||seed.length<1||seed.length>80)fail('GAME_ASSET_PROCEDURAL_INPUT_INVALID');
   const existing=await projectCoordinator.getProjectAsset({projectId,assetId});
   if(existing)fail('PROJECT_ASSET_ID_ALREADY_EXISTS');
   const sheet=await buildSpriteSheet({role,seed,kind,...(role==='boss'?{anatomy:kind}:{}),palette,materials});
   if(sheet.qa?.status==='failed')return {schema:'nyaninja/game-asset-procedural-sprite/v1',status:'rejected',reason:'SPRITE_QA_FAILED',
    qa:sheet.qa,stored:false};
   if(!(sheet.png instanceof Uint8Array)||sheet.png.byteLength<1||sheet.png.byteLength>8*1024*1024||
      !Number.isSafeInteger(sheet.atlas?.width)||!Number.isSafeInteger(sheet.atlas?.height)||sheet.atlas.width>1024||sheet.atlas.height>1024)fail('GAME_ASSET_PROCEDURAL_OUTPUT_INVALID');
   const saved=await projectCoordinator.putProjectAsset({projectId,assetId,kind:ROLE_KIND[role],role:'procedural pixel atlas · '+role,
    path,binding:{gameObjectId},contentType:'image/png',bytes:sheet.png,expectedSha256:null});
   return {schema:'nyaninja/game-asset-procedural-sprite/v1',status:'created',
    asset:{assetId:saved.assetId??assetId,path:saved.path??path,sha256:saved.sha256,width:sheet.atlas.width,height:sheet.atlas.height,
     bytes:sheet.png.byteLength,contentType:'image/png',gameObjectId},
    atlas:sheet.atlas,qa:sheet.qa,verification:'png_stored_and_recipe_qa_passed',
    nextAction:'Save this exact atlas descriptor beside the game source; call NyaKit.loadAtlasAnimation(asset.path, atlas, { height, assetEvidence: { assetId: asset.assetId, sha256: asset.sha256 } }); drive named states from real game events, then rebuild and verify distinct rendered frames in Browser Run.'};
  }
 };
}
