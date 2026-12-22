// Independent format validator adapter. Host supplies a pinned Khronos validateBytes implementation.
export async function verifyAssetRevision(candidate, validateBytes) {
 const {revision,bytes,graphJson}=candidate;
 const digest=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('');
 const copy=new Uint8Array(bytes).slice();
 if(await digest(copy)!==revision.glbSha256||await digest(new TextEncoder().encode(graphJson))!==revision.graphSha256)return {status:'failed',reason:'digest_mismatch'};
 if(typeof validateBytes!=='function')return {status:'not_run',reason:'validator_unavailable'};
 try {
  const report=await validateBytes(copy,{format:'glb',writeTimestamp:false,maxIssues:100});
  // A validator must attest to the exact bytes it received, not a mutated buffer.
  if(await digest(copy)!==revision.glbSha256)return {status:'failed',reason:'validator_mutated_bytes'};
  const issues=report?.issues;
  if(!Number.isInteger(issues?.numErrors)||issues.numErrors<0)return {status:'not_run',reason:'invalid_validator_report'};
  return {status:issues.numErrors>0?'failed':issues.truncated===true?'not_run':'passed',glbSha256:revision.glbSha256,errors:issues.numErrors,warnings:issues.numWarnings??null,messages:(issues.messages??[]).slice(0,100).map(m=>({code:m.code,pointer:m.pointer,message:m.message}))};
 }catch{return {status:'not_run',reason:'validator_failed'};}
}
