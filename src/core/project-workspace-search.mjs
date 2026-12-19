const TEXT_EXTENSIONS=new Set(['.js','.mjs','.cjs','.ts','.tsx','.jsx','.json','.html','.css','.scss','.md','.mdx','.yaml','.yml','.toml','.xml','.svg','.godot','.glsl','.vert','.frag','.wgsl','.txt']);
const SKIP=/(^|\/)(node_modules|\.git|dist|build|coverage|\.next|\.turbo|\.cache)(\/|$)/i;
const ext=p=>{const m=/\.([^.\/]+)$/.exec(p);return m?'.'+m[1].toLowerCase():'';};
const validPath=p=>typeof p==='string'&&p.length<=240&&!p.startsWith('/')&&!p.split('/').includes('..');
/** Bounded literal search over text files in the persistent project workspace. */
export async function searchProjectWorkspace({files=[],readFile,query,pathPrefix='',maxResults=20}={}){
 if(!Array.isArray(files)||typeof readFile!=='function'||typeof query!=='string'||!query.trim()||query.length>160||
    typeof pathPrefix!=='string'||pathPrefix.length>120||(pathPrefix!==''&&(pathPrefix.startsWith('/')||pathPrefix.split('/').includes('..')))||!Number.isInteger(maxResults)||maxResults<1||maxResults>30)
  throw new Error('PROJECT_WORKSPACE_SEARCH_INPUT_INVALID');
 const needle=query.trim().toLocaleLowerCase('en-US');
 const workspacePaths=new Set(files.filter(f=>validPath(f?.path)&&!SKIP.test(f.path)).map(f=>f.path));
 const resolveRelative=(from,specifier)=>{
  const parts=from.split('/').slice(0,-1);
  for(const segment of specifier.split('/')){
   if(!segment||segment==='.')continue;
   if(segment==='..'){if(!parts.length)return [];parts.pop();}else parts.push(segment);
  }
  const base=parts.join('/');
  const suffixes=['','.js','.mjs','.cjs','.ts','.tsx','.jsx','.json','/index.js','/index.mjs','/index.ts','/index.tsx','/index.jsx'];
  return [...new Set(suffixes.map(suffix=>base+suffix).filter(path=>workspacePaths.has(path)))];
 };
 const candidates=files.filter(f=>validPath(f?.path)&&!SKIP.test(f.path)&&TEXT_EXTENSIONS.has(ext(f.path))&&(!pathPrefix||f.path.startsWith(pathPrefix)))
  .sort((a,b)=>a.path.localeCompare(b.path));
 // Lexical hints, not parser-verified symbol identities.
 const declarationPattern=/^\s*(?:(?:export|default|declare|async|abstract)\s+)*(?:function\s*\*?\s*|class\s+|interface\s+|type\s+|enum\s+|(?:const|let|var)\s+)([\w$]+)/;
 const matches=[];const declarationCandidates=[];const importCandidates=[];let declarationCandidateCount=0,importCandidateCount=0;let filesScanned=0,totalMatches=0,totalChars=0,truncated=false;
 const unreadPaths=[];
 for(const file of candidates){
  if(filesScanned+unreadPaths.length>=60||totalChars>=360000){truncated=true;break;}
  const budget=Math.min(12000,360000-totalChars);
  let result;try{result=await readFile({path:file.path,offset:0,maxChars:budget});}catch{unreadPaths.push(file.path);truncated=true;continue;}
  if(typeof result?.content!=='string'||result.content.length>budget){unreadPaths.push(file.path);truncated=true;continue;}
  // Read subsequent pages while the existing global character budget permits.
  let content=result.content, next=result.nextOffset;
  const fileBudget=Math.min(360000-totalChars,Math.max(12000,Math.floor((360000-totalChars)/Math.min(10,Math.max(1,candidates.length-filesScanned-unreadPaths.length)))));
  while(Number.isSafeInteger(next)&&next>0&&content.length<fileBudget){
   const allowance=Math.min(12000,fileBudget-content.length);
   let page;try{page=await readFile({path:file.path,offset:next,maxChars:allowance});}catch{truncated=true;break;}
   if(typeof page?.content!=='string'||!page.content.length||page.sha256!==result.sha256||page.version!==result.version||next!==content.length||page.content.length>allowance){truncated=true;break;}
   content+=page.content;
   if(page.nextOffset!=null&&(!Number.isSafeInteger(page.nextOffset)||page.nextOffset<=next)){truncated=true;break;}
   next=page.nextOffset;
  }
  result={...result,content,nextOffset:next};
  filesScanned++;totalChars+=result.content.length;
  const lines=result.content.split(/\r?\n/),fileMatches=[];
  for(let index=0;index<lines.length;index++){
   const line=lines[index];
   // Static, single-line relative import/export hints only; no binding resolution.
   if(/\.(?:[cm]?js|jsx|tsx?)$/i.test(file.path)){
    const imported=/^\s*(?:import|export)\s+(.*?)\s+from\s+['"]([^'"]+)['"]/.exec(line);
    if(imported&&imported[2].startsWith('.')&&imported[1].split(/[^\w$]+/).includes(query.trim())){
     importCandidateCount++;
     if(importCandidates.length<maxResults)importCandidates.push({path:file.path,line:index+1,specifier:imported[2],targetCandidates:resolveRelative(file.path,imported[2]),bindingText:imported[1].slice(0,320),sha256:result.sha256??null,version:result.version??null});
    }
   }
   const column=line.toLocaleLowerCase('en-US').indexOf(needle);
   if(column<0)continue;
   totalMatches++;
   const declaredName=declarationPattern.exec(line)?.[1];
   if(declaredName===query.trim()&&/\.(?:[cm]?js|jsx|tsx?)$/i.test(file.path) ){declarationCandidateCount++;if(declarationCandidates.length<maxResults)declarationCandidates.push({path:file.path,line:index+1,name:declaredName,sha256:result.sha256??null,version:result.version??null});}
   if(matches.reduce((n,file)=>n+file.matches.length,0)+fileMatches.length<maxResults)fileMatches.push({line:index+1,text:line.slice(Math.max(0,column-100),Math.max(0,column-100)+Math.max(320,needle.length+100)).trim(),column:column+1,symbolHint:(()=>{const name=declarationPattern.exec(line)?.[1];return name&&name.toLocaleLowerCase('en-US')===needle?{kind:'lexical_declaration_candidate',name}:null;})(),contextBefore:lines.slice(Math.max(0,index-2),index).map(value=>value.slice(0,240)),contextAfter:lines.slice(index+1,index+3).map(value=>value.slice(0,240))});else truncated=true;
  }
  if(fileMatches.length)matches.push({path:file.path,sha256:result.sha256??file.sha256??null,version:result.version??file.version??null,matches:fileMatches});
  if(result.nextOffset!==null&&result.nextOffset!==undefined)truncated=true;
 }
 return {
  schema:'nyaninja/project-workspace-search/v1',
  query:query.trim(),pathPrefix:pathPrefix||null,
  filesScanned,totalChars,totalMatches,unreadPaths,returnedMatches:matches.reduce((n,f)=>n+f.matches.length,0),
  truncated:truncated||totalMatches>maxResults,matches,declarationCandidates,importCandidates,
  navigationCoverage:{declarationCandidateCount,importCandidateCount,partial:truncated||declarationCandidateCount>declarationCandidates.length||importCandidateCount>importCandidates.length,method:'lexical_manifest_candidates'},
  note:'Literal search with lexical declaration candidates; relative target candidates are manifest-based, not runtime-resolved; references and bindings are not parser-resolved. Returned excerpts are source context, not execution or correctness evidence.'
 };
}
