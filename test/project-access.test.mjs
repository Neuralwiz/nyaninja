import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
test('authorized owner binds the existing execution namespace without retaining the project key', () => {
 const storage=memoryStorage();
 const store=createProjectOwnerAccessStore({storage});
 assert.equal(store.getExecutionNamespaceId({projectId}),null);
 const expected='exec-'+createHash('sha256').update(projectId+':'+ownerKey).digest('hex');
 assert.equal(store.authorize({projectId,projectKey:ownerKey}).authorized,true);
 assert.equal(store.getExecutionNamespaceId({projectId}),expected);
 assert.equal(store.authorize({projectId,projectKey:otherKey}).authorized,false);
 assert.equal(store.getExecutionNamespaceId({projectId}),expected);
 const ownerRecord=storage.kv.get('nyaninja:project-owner:v1');
 assert.equal(ownerRecord.executionNamespaceId,expected);
 assert.equal(JSON.stringify(ownerRecord).includes(ownerKey),false);
 assert.equal(store.getExecutionNamespaceId({projectId:'d'.repeat(32)}),null);
});

test('legacy owner record gains the exact pre-existing execution namespace after owner proof', () => {
 const storage=memoryStorage();
 const store=createProjectOwnerAccessStore({storage});
 const keySha256=createHash('sha256').update('nyaninja:project-owner:v1:'+ownerKey).digest('hex');
 storage.kv.put('nyaninja:project-owner:v1',{schema:'nyaninja/project-owner/v1',projectId,keySha256,createdAt:new Date(0).toISOString()});
 assert.equal(store.getExecutionNamespaceId({projectId}),null);
 assert.equal(store.authorize({projectId,projectKey:otherKey}).authorized,false);
 assert.equal(store.getExecutionNamespaceId({projectId}),null);
 assert.equal(store.authorize({projectId,projectKey:ownerKey}).authorized,true);
 assert.equal(store.getExecutionNamespaceId({projectId}),
   'exec-'+createHash('sha256').update(projectId+':'+ownerKey).digest('hex'));
});

const missionId='mission-handoff-test';
const authorizationId='authorization_1234567890';
const planDigest='d'.repeat(64);
const claimId='claim_123456789012345';
const runId='run_1234567890';
const attemptId='attempt_1234567890';
function handoffInput(overrides={}) {
 return {projectId,missionId,authorizationId,planDigest,claimId,runId,attemptId,
   generation:7,authorizationExpiresAt:90_000,claimDeadlineAt:80_000,now:10_000,...overrides};
}

test('Mission continuation handoff is one-time, short-lived and bound to the exact execution identity', () => {
 const store=createProjectOwnerAccessStore({storage:memoryStorage()});
 store.authorize({projectId,projectKey:ownerKey});
 const issued=store.issueMissionContinuationHandoff(handoffInput());
 assert.equal(issued.expiresAt,70_000);
 assert.equal(issued.executionNamespaceId,store.getExecutionNamespaceId({projectId}));
 const accepted=store.consumeMissionContinuationHandoff({
   projectId,missionId,token:issued.token,authorizationId,planDigest,claimId,runId,attemptId,generation:7,now:20_000
 });
 assert.equal(accepted.authorized,true);
 assert.equal(accepted.handoff.executionNamespaceId,issued.executionNamespaceId);
 assert.equal(accepted.handoff.generation,7);
 assert.equal(store.consumeMissionContinuationHandoff({
   projectId,missionId,token:issued.token,now:20_001
 }).authorized,false);
});

test('Mission continuation handoff requires every immutable claim binding at consumption', () => {
 const store=createProjectOwnerAccessStore({storage:memoryStorage()});
 store.authorize({projectId,projectKey:ownerKey});
 const missing=store.issueMissionContinuationHandoff(handoffInput({claimId:'claim_missing_fields_123'}));
 assert.equal(store.consumeMissionContinuationHandoff({
   projectId,missionId,token:missing.token,now:20_000
 }).authorized,false);

 const changed=store.issueMissionContinuationHandoff(handoffInput({claimId:'claim_changed_fields_123'}));
 assert.equal(store.consumeMissionContinuationHandoff({
   projectId,missionId,token:changed.token,authorizationId,planDigest,
   claimId:'claim_other_fields_123',runId,attemptId,generation:7,now:20_000
 }).authorized,false);
 assert.equal(store.consumeMissionContinuationHandoff({
   projectId,missionId,token:changed.token,authorizationId,planDigest,
   claimId:'claim_changed_fields_123',runId,attemptId,generation:7,now:20_001
 }).authorized,false,'a mismatched presentation consumes the one-time token');
});

test('Mission continuation handoff rejects wrong mission, claim, generation and expiry without allowing replay', () => {
 const store=createProjectOwnerAccessStore({storage:memoryStorage()});
 store.authorize({projectId,projectKey:ownerKey});
 const wrongMission=store.issueMissionContinuationHandoff(handoffInput({claimId:'claim_wrongmission_123'}));
 assert.equal(store.consumeMissionContinuationHandoff({
   projectId,missionId:'other-mission',token:wrongMission.token,authorizationId,planDigest,claimId:'claim_wrongmission_123',runId,attemptId,generation:7,now:20_000
 }).authorized,false);
 assert.equal(store.consumeMissionContinuationHandoff({
   projectId,missionId,token:wrongMission.token,authorizationId,planDigest,claimId:'claim_wrongmission_123',runId,attemptId,generation:7,now:20_000
 }).authorized,false);
 const wrongClaim=store.issueMissionContinuationHandoff(handoffInput({claimId:'claim_wrongclaim_123'}));
 assert.equal(store.consumeMissionContinuationHandoff({
   projectId,missionId,token:wrongClaim.token,authorizationId,planDigest,claimId:'claim_other_123456789',runId,attemptId,generation:7,now:20_000
 }).authorized,false);
 const wrongGeneration=store.issueMissionContinuationHandoff(handoffInput({claimId:'claim_wronggen_12345'}));
 assert.equal(store.consumeMissionContinuationHandoff({
   projectId,missionId,token:wrongGeneration.token,authorizationId,planDigest,claimId:'claim_wronggen_12345',runId,attemptId,generation:8,now:20_000
 }).authorized,false);
 const expired=store.issueMissionContinuationHandoff(handoffInput({claimId:'claim_expired_123456',claimDeadlineAt:15_000}));
 assert.equal(expired.expiresAt,15_000);
 assert.equal(store.consumeMissionContinuationHandoff({
   projectId,missionId,token:expired.token,authorizationId,planDigest,claimId:'claim_expired_123456',runId,attemptId,generation:7,now:15_000
 }).authorized,false);
});

test('Mission continuation handoff can be revoked before consumption and cannot outlive owner authorization', () => {
 const store=createProjectOwnerAccessStore({storage:memoryStorage()});
 store.authorize({projectId,projectKey:ownerKey});
 const issued=store.issueMissionContinuationHandoff(handoffInput());
 assert.deepEqual(store.revokeMissionContinuationHandoff({projectId,claimId}),{revoked:true});
 assert.equal(store.consumeMissionContinuationHandoff({
   projectId,missionId,token:issued.token,authorizationId,planDigest,claimId,runId,attemptId,generation:7,now:20_000
 }).authorized,false);
 assert.throws(()=>store.issueMissionContinuationHandoff(handoffInput({
   claimId:'claim_too_late_123456',authorizationExpiresAt:10_000
 })),/MISSION_HANDOFF_ALREADY_EXPIRED/);
});

test('Mission continuation handoff is not issuable without the owner-bound execution namespace', () => {
 const store=createProjectOwnerAccessStore({storage:memoryStorage()});
 assert.throws(()=>store.issueMissionContinuationHandoff(handoffInput()),/MISSION_HANDOFF_EXECUTION_IDENTITY_UNAVAILABLE/);
});

test('project access credentials fail closed when malformed',()=>{
 const store=createProjectOwnerAccessStore({storage:memoryStorage()});
 assert.equal(store.authorize({projectId,projectKey:'bad'}).authorized,false);
 assert.throws(()=>projectAccessCookieHeader(projectId,'bad'),/PROJECT_ACCESS_CREDENTIAL_INVALID/);
});
test('sandbox preview capability is short-lived, project-scoped and does not expose the owner key', () => {
 const store=createProjectOwnerAccessStore({storage:memoryStorage()});
 const issued=store.issuePreviewCapability({projectId,projectKey:ownerKey,now:1000,ttlMs:60_000});
 assert.match(issued.token,/^[A-Za-z0-9_-]{43}$/);
 assert.equal(issued.expiresAt,61_000);
 assert.equal(store.authorizePreviewCapability({projectId,token:issued.token,now:2000}).authorized,true);
 assert.equal(store.authorizePreviewCapability({projectId,token:issued.token,now:61_000}).authorized,false);
 assert.equal(store.authorizePreviewCapability({projectId:'d'.repeat(32),token:issued.token,now:2000}).authorized,false);
 assert.throws(()=>store.issuePreviewCapability({projectId,projectKey:otherKey,now:1000}),/PROJECT_ACCESS_DENIED/);
});

test('issuing an asset-library preview capability does not revoke an already-open project preview', () => {
 const store=createProjectOwnerAccessStore({storage:memoryStorage()});
 const first=store.issuePreviewCapability({projectId,projectKey:ownerKey,now:1000,ttlMs:60_000});
 const second=store.issuePreviewCapability({projectId,projectKey:ownerKey,now:2000,ttlMs:60_000});
 assert.notEqual(first.token,second.token);
 assert.equal(store.authorizePreviewCapability({projectId,token:first.token,now:3000}).authorized,true);
 assert.equal(store.authorizePreviewCapability({projectId,token:second.token,now:3000}).authorized,true);
 assert.equal(store.authorizePreviewCapability({projectId,token:first.token,now:first.expiresAt}).authorized,false);
});

test('preview capability store migrates the legacy single-token record without invalidating it', () => {
 const storage=memoryStorage();
 const store=createProjectOwnerAccessStore({storage});
 const first=store.issuePreviewCapability({projectId,projectKey:ownerKey,now:1000,ttlMs:60_000});
 const tokenSha256=createHash('sha256').update('nyaninja:project-preview:v1:'+projectId+':'+first.token).digest('hex');
 storage.kv.put('nyaninja:project-preview-capability:v1',{schema:'nyaninja/project-preview-capability/v1',projectId,tokenSha256,expiresAt:first.expiresAt});
 const second=store.issuePreviewCapability({projectId,projectKey:ownerKey,now:2000,ttlMs:60_000});
 assert.equal(store.authorizePreviewCapability({projectId,token:first.token,now:3000}).authorized,true);
 assert.equal(store.authorizePreviewCapability({projectId,token:second.token,now:3000}).authorized,true);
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

test('a project binds to one owner workspace and cannot be stolen by another',()=>{
 const store=createProjectOwnerAccessStore({storage:memoryStorage()});
 const workspaceA='1'.repeat(32),workspaceB='2'.repeat(32);
 assert.equal(store.authorize({projectId,projectKey:ownerKey}).authorized,true);
 assert.deepEqual(store.bindWorkspace({projectId,projectKey:ownerKey,workspaceId:workspaceA}),{bound:true,workspaceId:workspaceA,claimed:false});
 assert.equal(store.getWorkspaceId({projectId}),workspaceA);
 assert.equal(store.bindWorkspace({projectId,projectKey:otherKey,workspaceId:workspaceB}).bound,false);
 assert.equal(store.bindWorkspace({projectId,projectKey:ownerKey,workspaceId:workspaceB}).reason,'PROJECT_WORKSPACE_CONFLICT');
 assert.equal(store.getWorkspaceId({projectId}),workspaceA);
 assert.equal(store.rebindWorkspace({projectId,fromWorkspaceId:workspaceA,toWorkspaceId:workspaceB}).bound,true);
 assert.equal(store.getWorkspaceId({projectId}),workspaceB);
 assert.equal(store.getWorkspaceBinding({projectId}).previousWorkspaceId,workspaceA);
 assert.equal(store.settleWorkspaceBinding({projectId,workspaceId:workspaceB}).settled,true);
 assert.equal(store.getWorkspaceBinding({projectId}).previousWorkspaceId,null);
});

test('runtime launch codes are single-use, short-lived and bound to one project and digest', () => {
  const store = createProjectOwnerAccessStore({ storage: memoryStorage() });
  const digest = 'd'.repeat(64);
  const namespace = 'exec-' + 'e'.repeat(64);
  const issued = store.issueRuntimeLaunch({
    projectId, kind: 'artifact', artifactDigest: digest, executionNamespaceId: namespace,
    capabilityToken: 'capability-token-value', path: 'dist/index.html', now: 1_000, ttlMs: 30_000
  });
  assert.equal(issued.expiresAt, 31_000);
  assert.equal(store.consumeRuntimeLaunch({ projectId: 'f'.repeat(32), code: issued.code, now: 2_000 }).authorized, false);
  const consumed = store.consumeRuntimeLaunch({ projectId, code: issued.code, now: 2_000 });
  assert.equal(consumed.authorized, true);
  assert.equal(consumed.artifactDigest, digest);
  assert.equal(store.consumeRuntimeLaunch({ projectId, code: issued.code, now: 2_001 }).authorized, false);
  assert.equal(store.authorizeRuntimeGrant({
    projectId, grantId: consumed.grantId, kind: 'artifact', artifactDigest: digest, now: 2_002
  }).authorized, true);
  assert.equal(store.authorizeRuntimeGrant({
    projectId, grantId: consumed.grantId, kind: 'artifact', artifactDigest: 'c'.repeat(64), now: 2_002
  }).authorized, false);
  assert.equal(store.authorizeRuntimeGrant({
    projectId, grantId: consumed.grantId, kind: 'artifact', artifactDigest: digest, now: issued.grantExpiresAt
  }).authorized, false);
  assert.equal(store.authorizeRuntimeGrant({
    projectId, grantId: 'x'.repeat(43), kind: 'artifact', artifactDigest: digest, now: 2_002
  }).authorized, false);
  const expired = store.issueRuntimeLaunch({
    projectId, kind: 'artifact', artifactDigest: digest, executionNamespaceId: namespace,
    capabilityToken: 'capability-token-value', path: 'dist/index.html', now: 1_000, ttlMs: 5_000
  });
  assert.equal(store.consumeRuntimeLaunch({ projectId, code: expired.code, now: 6_001 }).authorized, false);
});
