import { createHash } from 'node:crypto';
const SHA256=/^[a-f0-9]{64}$/;
const MAX_FILE_CHARS=256*1024,MAX_PATCH_CHARS=48000,READ_CHUNK_CHARS=24000;
const encoder=new TextEncoder();
function assertSha(value){if(typeof value!=='string'||!SHA256.test(value))throw new Error('WORKSPACE_EDIT_EXPECTED_SHA256_REQUIRED');}

export function applyExactReplacement(source,{oldString,newString,replaceAll=false}={}){
 if(typeof source!=='string'||typeof oldString!=='string'||!oldString.length||typeof newString!=='string'||typeof replaceAll!=='boolean')throw new Error('WORKSPACE_EDIT_INPUT_INVALID');
 let matches=0,offset=0;while((offset=source.indexOf(oldString,offset))!==-1){matches++;offset+=oldString.length;}
 if(!matches)throw new Error('WORKSPACE_EDIT_MATCH_NOT_FOUND');
 if(matches>1&&!replaceAll)throw new Error('WORKSPACE_EDIT_MATCH_NOT_UNIQUE');
 return {content:replaceAll?source.split(oldString).join(newString):source.replace(oldString,newString),matches};
}

export function applyUnifiedPatch(source,patch,path){
 if(typeof source!=='string'||typeof patch!=='string'||!patch.trim()||patch.length>MAX_PATCH_CHARS)throw new Error('WORKSPACE_PATCH_INPUT_INVALID');
 const lines=patch.replace(/\r\n/g,'\n').split('\n'),start=lines.findIndex(x=>x.startsWith('--- '));
 const headers=start<0?[]:lines.slice(start,start+2);
 if(headers.length!==2||!headers[0].startsWith('--- a/')||!headers[1].startsWith('+++ b/'))throw new Error('WORKSPACE_PATCH_FILE_HEADER_INVALID');
 if(headers[0].slice(6).split('\t')[0]!==path||headers[1].slice(6).split('\t')[0]!==path)throw new Error('WORKSPACE_PATCH_PATH_MISMATCH');
 const trailing=source.endsWith('\n'),original=source.split('\n');if(trailing)original.pop();
 const output=[];let cursor=0,i=start+2,hunks=0;
 while(i<lines.length){
  const h=/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)$/.exec(lines[i]);
  if(!h){if(!lines[i]){i++;continue;}throw new Error('WORKSPACE_PATCH_HUNK_HEADER_INVALID');}
  hunks++;const oldStart=+h[1],oldCount=h[2]===undefined?1:+h[2],newCount=h[4]===undefined?1:+h[4],target=oldCount===0?oldStart:oldStart-1;
  if(target<cursor||target>original.length)throw new Error('WORKSPACE_PATCH_HUNK_RANGE_INVALID');
  output.push(...original.slice(cursor,target));cursor=target;i++;let consumed=0,produced=0;
  while(i<lines.length&&!lines[i].startsWith('@@ ')){
   const line=lines[i++];if(line==='\\ No newline at end of file')continue;
   if(line===''&&i===lines.length)break;if(!line)throw new Error('WORKSPACE_PATCH_LINE_INVALID');
   const kind=line[0],value=line.slice(1);
   if(kind===' '){if(original[cursor]!==value)throw new Error('WORKSPACE_PATCH_CONTEXT_MISMATCH');output.push(value);cursor++;consumed++;produced++;}
   else if(kind==='-'){if(original[cursor]!==value)throw new Error('WORKSPACE_PATCH_REMOVE_MISMATCH');cursor++;consumed++;}
   else if(kind==='+'){output.push(value);produced++;}
   else throw new Error('WORKSPACE_PATCH_LINE_INVALID');
  }
  if(consumed!==(h[2]===undefined?1:+h[2])||produced!==newCount)throw new Error('WORKSPACE_PATCH_HUNK_COUNT_MISMATCH');
 }
 if(!hunks)throw new Error('WORKSPACE_PATCH_HAS_NO_HUNKS');
 output.push(...original.slice(cursor));return output.join('\n')+(trailing?'\n':'');
}

async function readWhole(coordinator,path){
 let offset=0,content='',sha=null;
 for(let n=0;n<16;n++){
  const part=await coordinator.readWorkspaceFile({path,offset,maxChars:READ_CHUNK_CHARS});
  if(!part||typeof part.content!=='string'||!SHA256.test(part.sha256??''))throw new Error('WORKSPACE_EDIT_FILE_READ_INCOMPLETE');
  if(sha&&sha!==part.sha256)throw new Error('WORKSPACE_EDIT_FILE_CHANGED_DURING_READ');
  sha=part.sha256;content+=part.content;if(content.length>MAX_FILE_CHARS)throw new Error('WORKSPACE_EDIT_FILE_TOO_LARGE');
  if(part.nextOffset===null||part.nextOffset===undefined)return {content,sha256:sha};
  if(!Number.isSafeInteger(part.nextOffset)||part.nextOffset<=offset)throw new Error('WORKSPACE_EDIT_READ_CURSOR_INVALID');
  offset=part.nextOffset;
 }
 throw new Error('WORKSPACE_EDIT_READ_LIMIT_EXCEEDED');
}
async function save(coordinator,emit,{path,expectedSha256,content,operation,diff,matches}){
 const saved=await coordinator.writeWorkspaceFile({path,content,mode:'replace',expectedSha256});
 const result={status:'written',operation,path,previousSha256:expectedSha256,sha256:saved.sha256,version:saved.version,bytes:encoder.encode(content).byteLength,diff,...(matches===undefined?{}:{matches})};
 emit?.({type:'workspace.edit_completed',path,operation,previousSha256:expectedSha256,sha256:saved.sha256,version:saved.version,bytes:result.bytes,diff});
 return result;
}
export function createWorkspaceEditTools({projectCoordinator,emit=()=>{}}={}){
 if(!projectCoordinator||typeof projectCoordinator.readWorkspaceFile!=='function'||typeof projectCoordinator.writeWorkspaceFile!=='function')return [];
 const base={risk:'write',version:'1.0.0',capabilities:['workspace.write'],effects:['workspace.write']};
 return [
  {...base,name:'workspace_edit_file',description:'Precisely replace an exact unique string in an existing project file. Requires the exact sha256 from a prior read; rejects zero or ambiguous matches unless replaceAll is explicit. Reads large files in bounded chunks and persists through workspace CAS.',inputSchema:{type:'object',properties:{path:{type:'string',minLength:1,maxLength:240},oldString:{type:'string',minLength:1,maxLength:48000},newString:{type:'string',maxLength:48000},expectedSha256:{type:'string',pattern:'^[a-f0-9]{64}$'},replaceAll:{type:'boolean'}},required:['path','oldString','newString','expectedSha256'],additionalProperties:false},execute:async({path,oldString,newString,expectedSha256,replaceAll=false})=>{
   assertSha(expectedSha256);emit({type:'workspace.edit_started',path,operation:'replace'});const current=await readWhole(projectCoordinator,path);
   if(current.sha256!==expectedSha256)throw new Error('WORKSPACE_EDIT_SHA256_CONFLICT');
   const edited=applyExactReplacement(current.content,{oldString,newString,replaceAll});if(edited.content===current.content)throw new Error('WORKSPACE_EDIT_NO_CHANGE');
   return save(projectCoordinator,emit,{path,expectedSha256,content:edited.content,operation:'replace',diff:{kind:'exact-replacement',oldString,newString,matches:edited.matches},matches:edited.matches});
  }},
  {...base,name:'workspace_apply_patch',description:'Apply a single-file unified diff with strict path, context and hunk-count validation, then persist using the supplied SHA-256 compare-and-swap value.',inputSchema:{type:'object',properties:{path:{type:'string',minLength:1,maxLength:240},patch:{type:'string',minLength:1,maxLength:48000},expectedSha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},required:['path','patch','expectedSha256'],additionalProperties:false},execute:async({path,patch,expectedSha256})=>{
   assertSha(expectedSha256);emit({type:'workspace.edit_started',path,operation:'patch'});const current=await readWhole(projectCoordinator,path);
   if(current.sha256!==expectedSha256)throw new Error('WORKSPACE_EDIT_SHA256_CONFLICT');
   const content=applyUnifiedPatch(current.content,patch,path);if(content===current.content)throw new Error('WORKSPACE_EDIT_NO_CHANGE');
   return save(projectCoordinator,emit,{path,expectedSha256,content,operation:'patch',diff:{kind:'unified-diff',patch}});
  }}
 ];
}
