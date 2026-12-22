import test from 'node:test';
import assert from 'node:assert/strict';
import {createGitHubPublicRepositoryProvider} from '../src/runner/github-repository-provider.mjs';
test('public GitHub provider identifies HTTP 429 and secondary throttling',async()=>{
 for(const [status,headers] of [[429,{}],[403,{'retry-after':'60'}]]){
  const provider=createGitHubPublicRepositoryProvider({fetchImpl:async()=>new Response('',{status,headers})});
  await assert.rejects(()=>provider.createSnapshot({repository:'owner/repo'}),/GITHUB_RATE_LIMITED/);
 }
});
