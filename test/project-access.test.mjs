import test from 'node:test';
import assert from 'node:assert/strict';
import {createProjectOwnerAccessStore,projectAccessCookieHeader,projectAccessCookieName,projectAccessKeyFromRequest} from '../src/runner/project-access.mjs';
function memoryStorage(){
 const values=new Map();
 return {kv:{get:key=>values.get(key),put:(key,value)=>values.set(key,structuredClone(value))},transactionSync:fn=>fn()};
}
const projectId='a'.repeat(32),ownerKey='b'.repeat(64),otherKey='c'.repeat(64);
test('project access key is atomically claimed and subsequent requests are owner-bound',()=>{
 const store=createProjectOwnerAccessStore({storage:memoryStorage()});
 assert.deepEqual(store.authorize({projectId,projectKey:ownerKey}),{authorized:true,claimed:true,reason:null});
 assert.deepEqual(store.authorize({projectId,projectKey:ownerKey}),{authorized:true,claimed:false,reason:null});
 assert.deepEqual(store.authorize({projectId,projectKey:otherKey}),{authorized:false,claimed:false,reason:'PROJECT_ACCESS_DENIED'});
 assert.deepEqual(store.authorize({projectId:'d'.repeat(32),projectKey:ownerKey}),{authorized:false,claimed:false,reason:'PROJECT_ACCESS_DENIED'});
});
test('project access credentials fail closed when malformed',()=>{
 const store=createProjectOwnerAccessStore({storage:memoryStorage()});
 assert.equal(store.authorize({projectId,projectKey:'bad'}).authorized,false);
 assert.throws(()=>projectAccessCookieHeader(projectId,'bad'),/PROJECT_ACCESS_CREDENTIAL_INVALID/);
});
test('preview cookie is scoped to the exact project and parsed without accepting duplicates',()=>{
 const cookie=projectAccessCookieHeader(projectId,ownerKey);
 assert.ok(cookie.includes('HttpOnly'));
 assert.ok(cookie.includes('SameSite=Strict'));
 assert.equal(projectAccessCookieName(projectId),'nyaninja_project_'+projectId);
 const request=new Request('https://ninja.example/v1/projects/'+projectId+'/preview',{headers:{cookie:cookie.split(';')[0]}});
 assert.equal(projectAccessKeyFromRequest(request,projectId),ownerKey);
 const duplicate=new Request('https://ninja.example/',{headers:{cookie:cookie.split(';')[0]+'; '+cookie.split(';')[0]}});
 assert.equal(projectAccessKeyFromRequest(duplicate,projectId),null);
 assert.equal(projectAccessKeyFromRequest(request,'f'.repeat(32)),null);
});


test('project access resolver accepts the matching first-party owner header and rejects conflicts', () => {
 const cookie=projectAccessCookieHeader(projectId,ownerKey).split(';')[0];
 const headerOnly=new Request('https://ninja.example/',{headers:{'x-nyaninja-project-key':ownerKey}});
 assert.equal(projectAccessKeyFromRequest(headerOnly,projectId),ownerKey);
 const both=new Request('https://ninja.example/',{headers:{cookie,'x-nyaninja-project-key':ownerKey}});
 assert.equal(projectAccessKeyFromRequest(both,projectId),ownerKey);
 const mismatch=new Request('https://ninja.example/',{headers:{cookie,'x-nyaninja-project-key':'f'.repeat(64)}});
 assert.equal(projectAccessKeyFromRequest(mismatch,projectId),null);
 const malformed=new Request('https://ninja.example/',{headers:{'x-nyaninja-project-key':'not-a-key'}});
 assert.equal(projectAccessKeyFromRequest(malformed,projectId),null);
});
