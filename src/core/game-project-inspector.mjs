import { inspectDungeonTopology } from './game-dungeon-graph.mjs';
import { inspectNavGrid } from './game-nav-grid.mjs';

const EXT_SOURCE = new Set(['.js','.mjs','.cjs','.ts','.tsx','.jsx','.gd','.tscn','.tres','.godot']);
const EXT_ASSET = new Set(['.png','.jpg','.jpeg','.webp','.avif','.svg','.gif','.glb','.gltf','.obj','.fbx','.wav','.mp3','.ogg','.mp4','.webm']);
const SKIP=/(^|\/)(node_modules|\.git|dist|build|coverage|\.next|\.turbo)(\/|$)/i;
const ext=p=>{const m=/\.([^.\/]+)$/.exec(p);return m?'.'+m[1].toLowerCase():'';};
const safePath=p=>typeof p==='string'&&p.length<=240&&!p.startsWith('/')&&!p.split('/').includes('..');
const PRIORITY=[
 /^package\.json$/, /^index\.html$/, /(^|\/)project\.godot$/,
 /(^|\/)(vite|webpack|rollup|next|astro|playwright|vitest|jest)\.config\.[^/]+$/,
 /(^|\/)(src\/)?(main|index|game|app|App)\.[cm]?[jt]sx?$/i,
 /(^|\/)(src|game|games|engine)\/.*\.[cm]?[jt]sx?$/i, /(?:^|\/).*\.(?:gd|tscn|tres|godot)$/i, /\.[cm]?[jt]sx?$/i
];
const ENGINES=[
 ['phaser','Phaser',['phaser'],[/\bPhaser\./,/new Phaser\./]],
 ['three','Three.js',['three'],[/\bTHREE\./,/from ['"]three['"]/]],
 ['babylon','Babylon.js',['@babylonjs/core','babylonjs'],[/\bBABYLON\./,/from ['"]@babylonjs\//]],
 ['pixi','PixiJS',['pixi.js'],[/\bPIXI\./,/from ['"]pixi\.js['"]/]],
 ['kaboom','Kaboom',['kaboom'],[/\bkaboom\(/,/from ['"]kaboom['"]/]],
 ['playcanvas','PlayCanvas',['playcanvas'],[/\bpc\.Application/,/from ['"]playcanvas['"]/]],
 ['react-three-fiber','React Three Fiber',['@react-three/fiber'],[/from ['"]@react-three\/fiber['"]/]],
 ['melonjs','melonJS',['melonjs'],[/from ['"]melonjs['"]/]]
];
const SIGNALS=[
 ['movement',/\b(velocity|movePlayer|movement|accelerat|steer|walkSpeed|runSpeed)\b/i],
 ['jump_or_traversal',/\b(jump|gravity|doubleJump|platform|ledge|dash|climb)\b/i],
 ['combat',/\b(attack|damage|health|hitbox|hurtbox|projectile|weapon|enemy)\b/i],
 ['collision_or_physics',/\b(collid(?:e|es|ed|ing)|collision|collider|rigidbody|physics|overlap|raycast)\b/i],
 ['animation',/\b(animation|animate|spriteSheet|spritesheet|keyframe|animator)\b/i],
 ['inventory_or_items',/\b(inventory|item|loot|pickup|equipment|crafting)\b/i],
 ['progression',/\b(level|experience|skillTree|upgrade|quest|checkpoint|wave)\b/i],
 ['audio',/\b(audio|sound|music|AudioContext|playSound)\b/i],
 ['save_or_persistence',/\b(localStorage|indexedDB|saveGame|loadGame|serialize)\b/i],
 ['touch_input',/\b(touchstart|pointerdown|ontouch|virtualJoystick|gamepad)\b/i]
];
function choose(files){
 return files.filter(f=>safePath(f?.path)&&!SKIP.test(f.path)).map(f=>({...f,rank:PRIORITY.findIndex(r=>r.test(f.path))}))
  .filter(f=>f.rank>=0&&(EXT_SOURCE.has(ext(f.path))||['package.json','index.html'].includes(f.path)))
  .sort((a,b)=>a.rank-b.rank||a.path.localeCompare(b.path)).slice(0,14);
}
function engines(files,sources,manifest){
 const deps={...(manifest.dependencies??{}),...(manifest.devDependencies??{}),...(manifest.optionalDependencies??{})};
 const text=sources.map(x=>x.content).join('\n'),found=[];
 for(const [id,name,packages,patterns] of ENGINES){
  const pkg=packages.some(p=>Object.hasOwn(deps,p)),code=patterns.some(p=>p.test(text));
  if(pkg||code)found.push({id,name,confidence:pkg&&code?'high':'medium',evidence:[...(pkg?['package.json dependency']:[]),...(code?['source-code signature']:[])]});
 }
 if(files.some(f=>f.path==='project.godot')||sources.some(f=>f.path.endsWith('.godot')))found.push({id:'godot',name:'Godot',confidence:'high',evidence:['project.godot']});
 if(found.length)return found;
 if(/getContext\(['"]2d['"]\)|requestAnimationFrame/.test(text))return [{id:'custom-canvas',name:'Custom Canvas/Web APIs',confidence:'medium',evidence:['Canvas or animation-loop source signature']}];
 return [{id:'unknown',name:'Not identified',confidence:'low',evidence:[]}];
}
async function readBoundedJson(readFile,path,maxChars){
 let offset=0,content='';
 while(content.length<maxChars){
  const read=await readFile({path,offset,maxChars:Math.min(24000,maxChars-content.length)});
  if(typeof read?.content!=='string')return{content:'',truncated:false};
  if(!read.content.length&&read.nextOffset!=null)return{content,truncated:true};
  content+=read.content;
  if(read.nextOffset==null)return{content,truncated:false};
  offset=read.nextOffset;
 }
 return{content,truncated:true};
}
/** Bounded, evidence-based project map. Source matches are not runtime proof. */
export async function inspectGameProject({files=[],readFile}={}){
 if(!Array.isArray(files)||typeof readFile!=='function')throw new Error('GAME_PROJECT_INSPECTOR_INPUT_INVALID');
 const inventory=files.filter(f=>safePath(f?.path)&&!SKIP.test(f.path)),selected=choose(inventory),sources=[];
 let chars=0;
 for(const f of selected){
  if(chars>=30000)break;
  let read;try{read=await readFile({path:f.path,offset:0,maxChars:Math.min(6000,30000-chars)});}catch{continue;}
  if(typeof read?.content!=='string')continue;
  const content=read.content.slice(0,30000-chars);chars+=content.length;
  sources.push({path:f.path,sha256:read.sha256??f.sha256??null,version:read.version??f.version??null,content,truncated:read.nextOffset!=null});
 }
 const packageFile=sources.find(f=>f.path==='package.json');let manifest={},manifestStatus='missing';
 if(packageFile){try{const parsed=JSON.parse(packageFile.content);if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)){manifestStatus='invalid_shape';}else{manifest=parsed;manifestStatus='parsed';}}catch{manifestStatus='invalid_json';}}
 const joined=sources.map(f=>f.content).join('\n');
 const assets=inventory.filter(f=>EXT_ASSET.has(ext(f.path)));
 const html=sources.find(f=>f.path==='index.html'),entrypoints=[];
 if(html){for(const m of html.content.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi))entrypoints.push(m[1]);if(/<canvas\b/i.test(html.content))entrypoints.push('index.html:canvas');}
 for(const key of ['main','module','source','browser'])if(typeof manifest[key]==='string')entrypoints.push(manifest[key]);
 const scripts=manifest.scripts&&typeof manifest.scripts==='object'?Object.fromEntries(Object.entries(manifest.scripts).filter(([,v])=>typeof v==='string').slice(0,20)):{};
 const sourceEvidence=SIGNALS.map(([id,re])=>({id,evidence:sources.flatMap(file=>file.content.split(/\r?\n/).flatMap((line,index)=>re.test(line)?[{path:file.path,line:index+1,excerpt:line.trim().slice(0,240)}]:[])).slice(0,4)})).filter(row=>row.evidence.length);
 const graphFile=inventory.find(file=>/(^|\/)dungeon-graph\.json$/.test(file.path));
 let dungeonTopology=inspectDungeonTopology(null);
 if(graphFile){
  try{
   const read=await readBoundedJson(readFile,graphFile.path,24000);
   dungeonTopology=read.truncated
    ?{path:graphFile.path,status:'not_run',reason:'DUNGEON_GRAPH_TRUNCATED',caveat:'The dungeon graph was truncated, so topology stays not_run.'}
    :{path:graphFile.path,...inspectDungeonTopology(read.content)};
  }catch{dungeonTopology={path:graphFile.path,status:'not_run',reason:'DUNGEON_GRAPH_UNREADABLE',caveat:'The dungeon graph could not be read, so topology stays not_run.'};}
 }
 const navFile=inventory.find(file=>/(^|\/)nav-grid\.json$/.test(file.path));
 let navGrid=inspectNavGrid(null);
 if(navFile){
  try{
   const read=await readBoundedJson(readFile,navFile.path,80000);
   navGrid=read.truncated
    ?{path:navFile.path,status:'not_run',reason:'NAV_GRID_TRUNCATED',caveat:'The nav grid was truncated, so walkability stays not_run.'}
    :{path:navFile.path,...inspectNavGrid(read.content)};
  }catch{navGrid={path:navFile.path,status:'not_run',reason:'NAV_GRID_UNREADABLE',caveat:'The nav grid could not be read, so walkability stays not_run.'};}
 }
 return {
  schema:'nyaninja/game-project-inspection/v1',
  evidenceScope:'bounded-workspace-source-inspection-not-runtime-verification',
  inventory:{fileCount:inventory.length,sourceFileCount:inventory.filter(f=>EXT_SOURCE.has(ext(f.path))).length,assetCount:assets.length,assetTypes:[...new Set(assets.map(f=>ext(f.path)))].sort(),selectedForInspection:sources.length,inspectedChars:chars},
  project:{name:typeof manifest.name==='string'?manifest.name:null,packageManager:typeof manifest.packageManager==='string'?manifest.packageManager:null,manifestStatus,scripts,engines:engines(inventory,sources,manifest)},
  entrypoints:[...new Set(entrypoints)].slice(0,20),
  gameplaySignals:SIGNALS.map(([id,re])=>({id,status:re.test(joined)?'source_signal_found':'not_observed_in_inspected_files'})),
  sourceEvidence,
  dungeonTopology,
  navGrid,
  availableProjectCommands:Object.entries(scripts).map(([name,command])=>({name,command})),
  inspectedFiles:sources.map(f=>({path:f.path,sha256:f.sha256,version:f.version,chars:f.content.length,truncated:f.truncated})),
  suggestedNextReads:selected.filter(f=>!sources.some(s=>s.path===f.path)).map(f=>f.path).slice(0,12),
  cautions:['Source signals are not proof that mechanics work.','Engine signatures may be indirect or unused; inspect exact files before choosing an implementation path.','sourceEvidence excerpts are navigation aids; read the complete current file and callers before editing.','availableProjectCommands are declarations only; choose and execute only commands that fit the inspected project and task.','An unobserved signal may exist outside the bounded inspected files.','This inspection does not execute build scripts, launch a browser or verify gameplay.','dungeonTopology and navGrid are topology receipts only; a valid graph or reachable grid does not prove movement, combat, loot or a boss fight.']
 };
}
