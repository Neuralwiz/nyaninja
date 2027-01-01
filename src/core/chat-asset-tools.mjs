/**
 * Operator tools for the chat-native 3D factory.
 * The model chooses when to create, revise or bind. Doctor, hash binding and
 * gameplay not_run stay executable inside the existing produce/bind path.
 */
import { bindGodotModel } from './godot-model-binding.mjs';
import { produceChatAsset, chatAssetFocusFromInventory } from './chat-asset-produce.mjs';

import { createHash } from 'node:crypto';
import { inspectChatAssetGlb } from './chat-asset-doctor.mjs';
import { repairDegenerateGlb } from './chat-asset-topology-repair.mjs';
import { inspectMotion } from '../asset3d/motion-inspector.mjs';
import { bindStoredGlbDna, boundMotionSummary } from '../asset3d/stored-glb-dna.mjs';
import { compactConstructionCapabilityNote, normalizeCompileGraphArguments, voxelBudgetSuggestion } from '../asset3d/asset-graph-repair.mjs';

const ACTIONS = new Set(['create', 'modify', 'save', 'compare']);
const MODEL_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const REFERENCE_IMAGE_TYPES = new Set([...MODEL_IMAGE_TYPES, 'image/avif']);
const MAX_REFERENCE_BYTES = 24 * 1024 * 1024;
const MAX_MODEL_IMAGE_BYTES = 900_000;
const MAX_MODEL_IMAGES_BYTES = 2_400_000;

function fail(code) {
  throw new Error(code);
}

export function applyGraphReplacements(sourceGraph,changes) {
        if(!Array.isArray(changes)||!changes.length||changes.length>32||JSON.stringify(changes).length>64000)fail('GRAPH_REVISION_CHANGE_LIMIT');
        const graph=JSON.parse(JSON.stringify(sourceGraph));
        for(const change of changes){
          if(!change||typeof change!=='object'||Array.isArray(change))fail('GRAPH_REVISION_PATH_INVALID');
          const p=change.path;
          if(!Array.isArray(p)||!p.length||p.length>8||!['name','cell','materials','joints','primitives','clips'].includes(p[0])||p.some(k=>typeof k!=='string'||['__proto__','prototype','constructor','length'].includes(k)))fail('GRAPH_REVISION_PATH_INVALID');
          let target=graph;
          for(const k of p.slice(0,-1)){
            if(!target||typeof target!=='object'||!Object.hasOwn(target,k))fail('GRAPH_REVISION_PATH_MISSING');
            target=target[k];
          }
          const key=p.at(-1);
          if(!target||typeof target!=='object'||!Object.hasOwn(target,key)||!Object.hasOwn(change,'value'))fail('GRAPH_REVISION_PATH_MISSING');
          target[key]=JSON.parse(JSON.stringify(change.value));
        }
        if(JSON.stringify(graph)===JSON.stringify(sourceGraph))return null;
  return graph;
}

export function chatAssetFromToolReceipts(receipts) {
  const rows = (Array.isArray(receipts) ? receipts : []).filter(receipt =>
    receipt?.kind === 'tool' && receipt.status === 'ok' &&
    (['chat_asset_produce', 'chat_asset_bind', 'chat_asset_import_candidate', 'chat_asset_import_chunks', 'chat_asset_import_engine_manifest', 'chat_asset_compile_graph', 'chat_asset_revise_graph', 'chat_asset_repair_draft', 'creative_compute_produce'].includes(receipt.name)) &&
    receipt.output?.chatAsset && typeof receipt.output.chatAsset === 'object'
  );
  return rows.at(-1)?.output?.chatAsset ?? null;
}

export function chatAssetCapabilityNote(assets, message = '', { construction = true } = {}) {
  const focus = chatAssetFocusFromInventory(assets, message);
  if (construction !== true) {
    return focus
      ? 'CHAT 3D INVENTORY. Focused stored model: ' + focus.assetId + (focus.sha256 ? ' hash ' + focus.sha256 : '') + '. Reuse the stored candidate; do not invent a second asset store.'
      : null;
  }
  return compactConstructionCapabilityNote(focus
    ? 'Focused stored model: ' + focus.assetId + (focus.sha256 ? ' hash ' + focus.sha256 : '') + '.'
    : 'No stored chat model is in focus yet.');
}

async function readWorkspaceFiles(projectCoordinator) {
  if (typeof projectCoordinator?.getWorkspaceReferenceSnapshot === 'function') {
    const snapshot = await projectCoordinator.getWorkspaceReferenceSnapshot();
    return Array.isArray(snapshot?.files) ? snapshot.files : [];
  }
  if (typeof projectCoordinator?.getWorkspaceSnapshot === 'function') {
    const snapshot = await projectCoordinator.getWorkspaceSnapshot();
    return Array.isArray(snapshot?.files) ? snapshot.files : [];
  }
  return [];
}

async function readWorkspaceText(projectCoordinator, path) {
  if (typeof projectCoordinator?.readWorkspaceFile !== 'function') return null;
  let offset = 0;
  let content = '';
  let sha256 = null;
  for (;;) {
    const file = await projectCoordinator.readWorkspaceFile({ path, offset, maxChars: 24000 });
    if (!file || typeof file.content !== 'string') return content.length ? content : null;
    if (sha256 && file.sha256 !== sha256) return null;
    sha256 = file.sha256;
    content += file.content;
    if (file.nextOffset == null) return content;
    offset = file.nextOffset;
  }
}

export function readProjectAssetBytes(projectCoordinator, projectId, bucket) {
  if (typeof bucket?.get !== 'function') return undefined;
  return async asset => {
    const stored = asset?.objectKey ? asset : await projectCoordinator.getProjectAsset({ projectId, assetId: asset.assetId });
    if (!stored?.objectKey) throw new Error('PROJECT_ASSET_OBJECT_MISSING');
    const object = await bucket.get(stored.objectKey);
    if (!object) throw new Error('PROJECT_ASSET_OBJECT_MISSING');
    return new Uint8Array(await object.arrayBuffer());
  };
}

function toolResult(produced) {
  if (!produced?.handled) {
    return { status: 'not_run', reason: 'CHAT_ASSET_NOT_APPLICABLE', chatAsset: null, gameplay: 'not_run' };
  }
  return {
    status: produced.status,
    reason: produced.reason,
    unsupported: produced.unsupported,
    continueMission: produced.continueMission === true,
    answer: produced.answer,
    chatAsset: produced.chatAsset ?? null,
    bind: produced.bind ?? null,
    gameplay: produced.bind ? 'not_run' : undefined
  };
}

export function createChatAssetTools({
  projectCoordinator, projectId, ownerGoal = '', bucket, emit, getMissionRunFence, beforeGodotBind, renderStoredGlbPreview = null
} = {}) {
  if (typeof projectId !== 'string' || !projectId ||
      typeof projectCoordinator?.listProjectAssets !== 'function' ||
      typeof projectCoordinator?.putProjectAsset !== 'function') {
    fail('CHAT_ASSET_ADAPTERS_REQUIRED');
  }

  const run = async ({ brief, action, project = null, candidateId, candidateSha256 }) => {
    const assets = await projectCoordinator.listProjectAssets({ projectId });
    const files = action === 'use' ? await readWorkspaceFiles(projectCoordinator) : [];
    if (action === 'use' && (candidateId !== undefined || candidateSha256 !== undefined ||
        files.some(file => file.path === 'project.godot'))) {
      const result = await bindGodotModel({ projectId, project, files, assets, candidateId, candidateSha256,
        coordinator: projectCoordinator, getMissionRunFence, beforeGodotBind,
        readBytes: readProjectAssetBytes(projectCoordinator, projectId, bucket) });
      if (result.bind && result.mutation) emit?.({ type: 'chat.asset_bound', assetId: candidateId,
        sha256: candidateSha256, doctor: result.chatAsset.doctor, gameObjectId: result.bind.gameObjectId });
      return result;
    }
    const produced = await produceChatAsset({
      message: brief,
      action,
      requestedProject: project,
      assets,
      projectId,
      ownerGoal,
      files,
      putProjectAsset: input => projectCoordinator.putProjectAsset(input),
      readProjectAssetBytes: readProjectAssetBytes(projectCoordinator, projectId, bucket),
      writeWorkspaceFile: typeof projectCoordinator.writeWorkspaceFile === 'function'
        ? input => projectCoordinator.writeWorkspaceFile({
          ...input,
          ...(typeof getMissionRunFence === 'function' ? { missionRunFence: getMissionRunFence() } : {})
        })
        : undefined
    });
    if (produced?.handled && produced.chatAsset && typeof emit === 'function') {
      emit({
        type: produced.bind ? 'chat.asset_bound' : 'chat.asset_ready',
        assetId: produced.chatAsset.assetId ?? null,
        sha256: produced.chatAsset.sha256 ?? null,
        doctor: produced.chatAsset.doctor ?? null,
        gameObjectId: produced.bind?.gameObjectId ?? null
      });
    }
    return toolResult(produced);
  };

  const storeCandidate = async ({ bytes, baselineId, sourceEvidence, candidateName = 'Experimental model', generationProof = 'not_run' }) => {
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const report = inspectChatAssetGlb(bytes, { profile: 'generic' });
        if (report.status !== 'passed') return { status: 'failed', structuralEvidence: report };
        const assets = await projectCoordinator.listProjectAssets({ projectId });
        const baseline = baselineId ? assets.find(a => a.assetId === baselineId && a.contentType === 'model/gltf-binary') : null;
        if (baselineId && !baseline) {
          return {
            status: 'not_run',
            reason: 'CHAT_ASSET_BASELINE_NOT_FOUND',
            continueMission: true,
            chatAsset: null,
            baselineId,
            next: 'The supplied baseline asset ID is not in this project inventory. For a new construction, omit baselineId and compile again. For a revision, use the exact stored asset ID from a prior receipt. Do not invent an ID.'
          };
        }
        let baselineStructural = null;
        if (baseline) {
          const readBaseline = readProjectAssetBytes(projectCoordinator, projectId, bucket);
          if (!readBaseline) fail('CHAT_ASSET_READ_UNAVAILABLE');
          const baselineBytes = await readBaseline(baseline);
          if (createHash('sha256').update(baselineBytes).digest('hex') !== baseline.sha256) fail('CHAT_ASSET_BASELINE_HASH_MISMATCH');
          baselineStructural = inspectChatAssetGlb(baselineBytes, { profile: 'generic' });
        }
        if (baseline?.sha256 === sha256) return { status: 'unchanged', continueMission: true, sha256 };
        const identity = sourceEvidence?.graphSha256 ? createHash('sha256').update(JSON.stringify([sha256, sourceEvidence.graphSha256, baselineId ?? null])).digest('hex') : (baselineId ? createHash('sha256').update(JSON.stringify([sha256, baselineId])).digest('hex') : sha256);
        const assetId = 'candidate-' + identity.slice(0, 32);
        const existing = assets.find(a => a.assetId === assetId);
        if (existing && existing.sha256 !== sha256) fail('CHAT_ASSET_HASH_MISMATCH');
        const path = 'public/assets/' + assetId + '.glb';
        if (!existing) await projectCoordinator.putProjectAsset({ projectId, assetId, path,
          kind: 'model', scope: 'product', role: 'Experimental GLB candidate' + (baselineId ? ':parent=' + baselineId : '') + (sourceEvidence?.graphSha256 ? ':graph=' + sourceEvidence.graphSha256 : ''), contentType: 'model/gltf-binary',
          bytes: new Uint8Array(bytes), expectedSha256: null });
        const stored = await projectCoordinator.getProjectAsset({ projectId, assetId });
        const read = readProjectAssetBytes(projectCoordinator, projectId, bucket);
        if (!stored || stored.sha256 !== sha256 || !read) fail('CHAT_ASSET_STORED_REVISION_UNAVAILABLE');
        const persisted = await read(stored);
        if (createHash('sha256').update(persisted).digest('hex') !== sha256) fail('CHAT_ASSET_HASH_MISMATCH');
        let parentVersionId = typeof baseline?.versionId === 'string' && /^[a-f0-9]{64}$/.test(baseline.versionId)
          ? baseline.versionId : null;
        if (!parentVersionId && baselineId && typeof projectCoordinator.readWorkspaceFile === 'function') {
          try {
            const prior = await readWorkspaceText(projectCoordinator, 'assets/construction/dna/by-asset/' + baselineId + '.json');
            const parsed = prior ? JSON.parse(prior) : null;
            if (typeof parsed?.versionId === 'string' && /^[a-f0-9]{64}$/.test(parsed.versionId)) {
              parentVersionId = parsed.versionId;
            } else if (typeof parsed?.revision?.versionId === 'string' && /^[a-f0-9]{64}$/.test(parsed.revision.versionId)) {
              parentVersionId = parsed.revision.versionId;
            }
          } catch {
            parentVersionId = null;
          }
        }
        let blendSha256 = sourceEvidence?.blendSha256 ?? null;
        let sceneDigest = sourceEvidence?.sceneDigest ?? null;
        if (typeof projectCoordinator.readWorkspaceFile === 'function') {
          try {
            const blendManifest = await readWorkspaceText(projectCoordinator, 'assets/application/persist/blend-manifest.json');
            const parsed = blendManifest ? JSON.parse(blendManifest) : null;
            if (!blendSha256 && typeof parsed?.blendSha256 === 'string') blendSha256 = parsed.blendSha256;
          } catch { /* Blend persistence is optional for non-Blender imports. */ }
          try {
            const pointerText = await readWorkspaceText(projectCoordinator, 'assets/construction/dna/by-asset/' + assetId + '.json');
            const pointer = pointerText ? JSON.parse(pointerText) : null;
            if (pointer?.glbSha256 === sha256 && typeof pointer.versionId === 'string') {
              const sidecarText = await readWorkspaceText(projectCoordinator, 'assets/construction/dna/' + pointer.versionId + '.json');
              const sidecar = sidecarText ? JSON.parse(sidecarText) : null;
              if (sidecar?.revision?.glbSha256 === sha256) {
                if (!parentVersionId && typeof sidecar.revision.parentVersionId === 'string') {
                  parentVersionId = sidecar.revision.parentVersionId;
                }
                if (!sceneDigest && typeof sidecar.provenance?.sceneDigest === 'string') {
                  sceneDigest = sidecar.provenance.sceneDigest;
                }
                if (!blendSha256 && typeof sidecar.provenance?.blendSha256 === 'string') {
                  blendSha256 = sidecar.provenance.blendSha256;
                }
              }
            }
          } catch { /* First publication has no DNA sidecar yet. */ }
        }
        // Workspace sidecars are writable observations, not trusted identity.
        // Re-derive DNA from the persisted GLB bytes on every publication.
        const bound = await bindStoredGlbDna({
          projectId, assetId, bytes: persisted, parentVersionId,
          sceneDigest, blendSha256, graphSha256: sourceEvidence?.graphSha256 ?? null
        });
        const dnaPath = 'assets/construction/dna/' + bound.revision.versionId + '.json';
        const assetPointerPath = 'assets/construction/dna/by-asset/' + assetId + '.json';
        const dnaJson = JSON.stringify({
          schema: 'nyaninja/stored-glb-dna/v1',
          projectId,
          missionId: typeof getMissionRunFence === 'function' ? getMissionRunFence()?.missionId ?? null : null,
          assetId,
          revision: bound.revision,
          dna: bound.dna,
          provenance: bound.provenance,
          sceneDigest: bound.provenance.sceneDigest,
          blendSha256: bound.provenance.blendSha256,
          glbSha256: sha256,
          independentVerification: bound.independentVerification,
          formatVerification: bound.format,
          motion: boundMotionSummary(bound.motion),
          visualQuality: 'not_run'
        });
        let godotBinding;
        if (typeof projectCoordinator.writeWorkspaceFile === 'function') {
          const files = await readWorkspaceFiles(projectCoordinator);
          if (files.some(file => file.path === 'project.godot')) {
            godotBinding = { tool: 'chat_asset_bind', candidateId: assetId, candidateSha256: sha256,
              instruction: 'If this model belongs in the game, supply these identifiers and a brief to create its PackedScene.' };
          }
          const writeSidecar = async (sidecarPath, content) => {
            const existing = files.find(file => file.path === sidecarPath || file.path === '/workspace/' + sidecarPath);
            const contentSha = createHash('sha256').update(content).digest('hex');
            let expectedSha256 = typeof existing?.sha256 === 'string' ? existing.sha256 : null;
            if (existing && !expectedSha256 && typeof projectCoordinator.readWorkspaceFile === 'function') {
              try {
                const current = await projectCoordinator.readWorkspaceFile({ path: sidecarPath, offset: 0, maxChars: 1 });
                expectedSha256 = typeof current?.sha256 === 'string' ? current.sha256 : null;
              } catch { expectedSha256 = null; }
            }
            if (expectedSha256 === contentSha) return;
            try {
              await projectCoordinator.writeWorkspaceFile({
                path: sidecarPath, content,
                mode: existing || expectedSha256 ? 'replace' : 'create',
                expectedSha256,
                ...(typeof getMissionRunFence === 'function' ? { missionRunFence: getMissionRunFence() } : {})
              });
            } catch (error) {
              if (!['PROJECT_WORKSPACE_FILE_ALREADY_EXISTS', 'PROJECT_WORKSPACE_CONCURRENT_MODIFICATION'].includes(error?.message)) throw error;
            }
          };
          if (!files.some(file => file.path === dnaPath || file.path === '/workspace/' + dnaPath)) {
            await writeSidecar(dnaPath, dnaJson);
          }
          await writeSidecar(assetPointerPath, JSON.stringify({
            schema: 'nyaninja/stored-glb-dna-pointer/v1',
            assetId, versionId: bound.revision.versionId, glbSha256: sha256
          }));
          if (typeof projectCoordinator.readWorkspaceFile === 'function') {
            const pointerText = await readWorkspaceText(projectCoordinator, assetPointerPath);
            const pointer = pointerText ? JSON.parse(pointerText) : null;
            if (pointer?.versionId !== bound.revision.versionId || pointer?.glbSha256 !== sha256) {
              fail('CHAT_ASSET_DNA_POINTER_STALE');
            }
          }
        }
        const chatAsset = { assetId, path, sha256, name: candidateName, version: stored.version ?? 1,
          parentId: baselineId ?? null, graphSha256: sourceEvidence?.graphSha256 ?? bound.revision.graphSha256,
          versionId: bound.revision.versionId, parentVersionId: bound.revision.parentVersionId,
          clips: report.clips, triangles: report.triangles, joints: report.joints, doctor: report.status, visualQuality: 'not_run', generationProof };
        if (typeof emit === 'function') emit({ type: 'chat.asset_ready', assetId, sha256, doctor: report.status, visualQuality: 'not_run', generationProof });
        return { status: 'candidate_stored', assetId, path, sha256, baselineId: baselineId ?? null,
          chatAsset, continueMission: true, ...sourceEvidence, structuralEvidence: report,
          ...(godotBinding ? { godotBinding } : {}),
          assetDna: bound.dna, assetRevision: bound.revision, dnaPath,
          motionEvidence: bound.motion, formatVerification: bound.format,
          independentVerification: bound.independentVerification,
          ...(baselineStructural ? { revisionObservation: { baselineSha256: baseline.sha256, candidateSha256: sha256,
            baselineStatus: baselineStructural.status, candidateStatus: report.status,
            removedClips: (baselineStructural.clips ?? []).filter(clip => !(report.clips ?? []).includes(clip)),
            addedClips: (report.clips ?? []).filter(clip => !(baselineStructural.clips ?? []).includes(clip)),
            visualQuality: 'not_run', motionQuality: 'not_run', improvement: 'not_verified',
            next: 'compare_against_owner_requirements' } } : {}),
          generationProof, visualEvidence: 'not_run' };
  };

  return [
    {
      name: 'chat_asset_read_graph',
      description: 'Read the exact editable construction graph associated with a stored model. Use before revising original geometry; preserve identity and improve observed weaknesses.',
      risk: 'read', version: '1.0.0', capabilities: ['workspace.read'], effects: [],
      inputSchema: { type: 'object', properties: { assetId: { type: 'string', minLength: 1, maxLength: 64 } }, required: ['assetId'], additionalProperties: false },
      execute: async ({ assetId }) => {
        const assets = await projectCoordinator.listProjectAssets({ projectId });
        const asset = assets.find(a => a.assetId === assetId && a.contentType === 'model/gltf-binary');
        if (!asset) fail('CHAT_ASSET_NOT_FOUND');
        const graphSha256 = /:graph=([a-f0-9]{64})$/.exec(asset.role ?? '')?.[1];
        if (!graphSha256) return { status: 'not_run', reason: 'EDITABLE_GRAPH_UNAVAILABLE', continueMission: true };
        const path = 'assets/construction/' + graphSha256 + '.json';
        const parts = [];
        let offset = 0;
        while (offset <= 512000) {
          const part = await projectCoordinator.readWorkspaceFile({ path, offset, maxChars: 24000 });
          if (part?.sha256 !== graphSha256 || typeof part.content !== 'string') fail('CHAT_ASSET_GRAPH_HASH_MISMATCH');
          parts.push(part.content);
          offset += part.content.length;
          if (part.content.length < 24000) break;
        }
        const json = parts.join('');
        if (json.length > 512000 || createHash('sha256').update(json).digest('hex') !== graphSha256) fail('CHAT_ASSET_GRAPH_HASH_MISMATCH');
        return { status: 'passed', assetId, sha256: asset.sha256, graphSha256, graph: JSON.parse(json) };
      }
    },
    {
      name:'chat_asset_revise_graph',
      description:'Apply bounded replacements to an exact editable baseline graph and compile a new candidate using the existing pipeline. Preserve untouched geometry and indices. Use read_graph first; never guess baseline hashes. No automatic visual improvement claim.',
      risk:'write',version:'1.0.0',capabilities:['workspace.read','workspace.write'],effects:['workspace.write'],
      inputSchema:{type:'object',properties:{
        baselineId:{type:'string',maxLength:64},baselineSha256:{type:'string',pattern:'^[a-f0-9]{64}$'},graphSha256:{type:'string',pattern:'^[a-f0-9]{64}$'},
        changes:{type:'array',minItems:1,maxItems:32,items:{type:'object',properties:{path:{type:'array',minItems:1,maxItems:8,items:{type:'string',maxLength:80}},value:{}},required:['path','value'],additionalProperties:false}}
      },required:['baselineId','baselineSha256','graphSha256','changes'],additionalProperties:false},
      execute:async({baselineId,baselineSha256,graphSha256,changes})=>{
        const tools=createChatAssetTools({projectCoordinator,projectId,ownerGoal,bucket,emit,getMissionRunFence});
        const source=await tools.find(t=>t.name==='chat_asset_read_graph').execute({assetId:baselineId});
        if(source.status!=='passed'||source.sha256!==baselineSha256||source.graphSha256!==graphSha256)fail('GRAPH_REVISION_BASELINE_MISMATCH');
        const graph=applyGraphReplacements(source.graph,changes);
        if(!graph)return {status:'not_run',reason:'GRAPH_REVISION_UNCHANGED',continueMission:true};
        return tools.find(t=>t.name==='chat_asset_compile_graph').execute({graph,baselineId});
      }
    },
    {
      name:'chat_asset_repair_draft',
      description:'Repair a rejected graph by exact draft hash and bounded replacements, then recompile.',
      risk:'write',version:'1.0.0',capabilities:['workspace.read','workspace.write'],effects:['workspace.write'],
      inputSchema:{type:'object',properties:{
        draftSha256:{type:'string',pattern:'^[a-f0-9]{64}$'},
        changes:{type:'array',minItems:1,maxItems:32,items:{type:'object',properties:{path:{type:'array',minItems:1,maxItems:8,items:{type:'string',maxLength:80}},value:{}},required:['path','value'],additionalProperties:false}}
      },required:['draftSha256','changes'],additionalProperties:false},
      execute:async({draftSha256,changes})=>{
        if(!/^[a-f0-9]{64}$/.test(draftSha256))fail('GRAPH_DRAFT_HASH_INVALID');
        const path='assets/construction/drafts/'+draftSha256+'.json';
        let json='';
        while(json.length<=128000){
          const part=await projectCoordinator.readWorkspaceFile({path,offset:json.length,maxChars:24000});
          if(part?.sha256!==draftSha256||typeof part.content!=='string')fail('CHAT_ASSET_DRAFT_HASH_MISMATCH');
          json+=part.content;
          if(part.content.length<24000)break;
        }
        if(Buffer.byteLength(json,'utf8')>128000||createHash('sha256').update(json).digest('hex')!==draftSha256)fail('CHAT_ASSET_DRAFT_HASH_MISMATCH');
        const graph=applyGraphReplacements(JSON.parse(json),changes);
        if(!graph)return {status:'not_run',reason:'GRAPH_REVISION_UNCHANGED',continueMission:true};
        const tools=createChatAssetTools({projectCoordinator,projectId,ownerGoal,bucket,emit,getMissionRunFence});
        return tools.find(t=>t.name==='chat_asset_compile_graph').execute({graph});
      }
    },
    {
      name:'chat_asset_graph_budget',
      description:'Cheap deterministic preflight for graph spatial resolution. Supply conservative full solid bounds including smoothing margin. Returns voxel count and smallest permitted cell estimate; not a full graph validation or a model.',
      risk:'read',version:'1.0.0',capabilities:['workspace.read'],effects:[],
      inputSchema:{type:'object',properties:{span:{type:'array',minItems:3,maxItems:3,items:{type:'number',minimum:0.001,maximum:40}},cell:{type:'number',minimum:0.025,maximum:0.25}},required:['span','cell'],additionalProperties:false},
      execute:async({span,cell})=>{
        if(!Array.isArray(span)||span.length!==3||!span.every(v=>Number.isFinite(v)&&v>=0.001&&v<=40)||!Number.isFinite(cell)||cell<0.025||cell>0.25)fail('GRAPH_BUDGET_INVALID');
        const count=c=>span.reduce((n,v)=>n*(Math.ceil(v/c)+1),1);
        let suggested=null;
        if(count(0.25)<=400000){
          let lo=0.025,hi=0.25;
          for(let i=0;i<32;i++){const mid=(lo+hi)/2;if(count(mid)>400000)lo=mid;else hi=mid;}
          suggested=Math.min(0.25,Math.ceil(hi*10000)/10000);
        }
        return {status:'passed',estimatedVoxels:count(cell),withinBudget:count(cell)<=400000,minimumCellEstimate:suggested,limit:400000,assessment:'declared_bounds_only',graphValidation:'not_run'};
      }
    },
    {
      name: 'chat_asset_compile_graph',
      description: 'Compile original geometry, custom joint hierarchy, PBR materials and authored animation clips directly from a complete morphology graph. Choose this path or Blender construction from the brief and observed capabilities. Stores actual GLB in the existing project inventory. Structural success is not visual or physics proof. Joined parts, ground contact, hanging supports and other physical relations still need Blender measurement before those claims can pass.',
      risk: 'write', version: '1.0.0', capabilities: ['workspace.write'], effects: ['workspace.write'],
      normalizeArguments: input => normalizeCompileGraphArguments(input).arguments,
      inputSchema: { type: 'object', properties: {
        graph: { type: 'object', description: 'Required fields: schema exactly nyaninja.asset-graph/v1, name, cell 0.025–0.25, materials [{name,color:[r,g,b],metallic,roughness}], joints [{name,head:[x,y,z],parent:-1 for first joint, earlier index otherwise}], primitives [{kind,joint,material,k:0, plus capsule a,b,ra,rb OR ellipsoid c,r OR box c,h,round}], clips [{name,duration,loop,tracks:[{joint,euler:[[0,0,0],[0,0,0]]}]}]. All indices zero-based, all vectors numeric triples, all tracks same keyframe count. Empty clips allowed. Euler keys are radians. No fixed anatomy. Start with coarse cell and refine within 400000 voxel budget.', required: ['schema','name','cell','materials','joints','primitives','clips'], properties: {
          schema: { type: 'string', enum: ['nyaninja.asset-graph/v1'] },
          name: { type: 'string', minLength: 1, maxLength: 80 },
          cell: { type: 'number', minimum: 0.025, maximum: 0.25 },
          materials: { type: 'array', minItems: 1, maxItems: 32, items: { type: 'object', required: ['name','color','metallic','roughness'], properties: { name: {type:'string'}, color: {type:'array',minItems:3,maxItems:3,items:{type:'number',minimum:0,maximum:1}}, metallic:{type:'number',minimum:0,maximum:1}, roughness:{type:'number',minimum:0,maximum:1} } } },
          joints: { type: 'array', maxItems: 96, items: { type:'object', required:['name','head','parent'], properties:{name:{type:'string'},head:{type:'array',minItems:3,maxItems:3,items:{type:'number',minimum:-8,maximum:8}},parent:{type:'integer',minimum:-1,maximum:95}} } },
          primitives: { type:'array',minItems:1,maxItems:128,items:{type:'object',required:['kind','joint','material','k'],properties:{kind:{type:'string',enum:['capsule','ellipsoid','box']},joint:{type:'integer',minimum:0,maximum:95},material:{type:'integer',minimum:0,maximum:31},k:{type:'number',minimum:0,maximum:0.06},a:{type:'array',minItems:3,maxItems:3,items:{type:'number',minimum:-8,maximum:8}},b:{type:'array',minItems:3,maxItems:3,items:{type:'number',minimum:-8,maximum:8}},ra:{type:'number',minimum:0.02,maximum:3},rb:{type:'number',minimum:0.02,maximum:3},c:{type:'array',minItems:3,maxItems:3,items:{type:'number',minimum:-8,maximum:8}},r:{type:'array',minItems:3,maxItems:3,items:{type:'number',minimum:0.02,maximum:3}},h:{type:'array',minItems:3,maxItems:3,items:{type:'number',minimum:0.02,maximum:3}},round:{type:'number',minimum:0,maximum:3},q:{type:'array',minItems:4,maxItems:4,items:{type:'number',minimum:-1,maximum:1}},sub:{type:'boolean'}}} },
          clips: {type:'array',maxItems:16,items:{type:'object',required:['name','duration','tracks'],properties:{name:{type:'string'},duration:{type:'number',minimum:0.1,maximum:12},loop:{type:'boolean'},rootMotion:{type:'array',minItems:2,maxItems:120,items:{type:'array',minItems:3,maxItems:3,items:{type:'number',minimum:-8,maximum:8}}},tracks:{type:'array',minItems:1,maxItems:96,items:{type:'object',required:['joint','euler'],properties:{joint:{type:'integer',minimum:0,maximum:95},euler:{type:'array',minItems:2,maxItems:120,items:{type:'array',minItems:3,maxItems:3,items:{type:'number'}}}}}}}}}
        } },
        baselineId: { type: 'string', minLength: 1, maxLength: 64 }
      }, required: ['graph'], additionalProperties: false },
      execute: async (input) => {
        const normalized = normalizeCompileGraphArguments(input);
        let graph = normalized.arguments.graph;
        const baselineId = normalized.arguments.baselineId;
        const repairs = [...normalized.repairs];
        const { buildAssetRevision } = await import('../asset3d/asset-revision.ts');
        let candidate;
        try { candidate = await buildAssetRevision({ projectId, assetId: 'graph-candidate', graph }); }
        catch (error) {
          const suggested = voxelBudgetSuggestion(error?.message);
          if (suggested && graph && typeof graph === 'object' && suggested !== graph.cell) {
            graph = { ...graph, cell: suggested };
            repairs.push({ kind: 'raised_cell_to_voxel_budget', cell: suggested, provisionalFidelity: true });
            try { candidate = await buildAssetRevision({ projectId, assetId: 'graph-candidate', graph }); }
            catch (retryError) { error = retryError; }
          }
          if (!candidate) {
          if (!String(error?.message).startsWith('ASSET_GRAPH_INVALID:')) throw error;
          const draftJson = JSON.stringify(graph);
          let draft = null;
          // Rejected input is editable workspace data, never a published asset.
          if (Buffer.byteLength(draftJson, 'utf8') <= 128000 &&
              typeof projectCoordinator.writeWorkspaceFile === 'function' &&
              typeof projectCoordinator.readWorkspaceFile === 'function') {
            const sha256 = createHash('sha256').update(draftJson).digest('hex');
            const path = 'assets/construction/drafts/' + sha256 + '.json';
            try {
              await projectCoordinator.writeWorkspaceFile({ path, content: draftJson, mode: 'create', expectedSha256: null,
                ...(typeof getMissionRunFence === 'function' ? { missionRunFence: getMissionRunFence() } : {}) });
            } catch (writeError) {
              if (!['PROJECT_WORKSPACE_FILE_ALREADY_EXISTS', 'PROJECT_WORKSPACE_CONCURRENT_MODIFICATION'].includes(writeError?.message)) throw writeError;
            }
            const stored = await projectCoordinator.readWorkspaceFile({ path, offset: 0, maxChars: 1 });
            if (stored?.sha256 !== sha256) fail('CHAT_ASSET_DRAFT_HASH_MISMATCH');
            draft = { path, sha256 };
          }
          return { status: 'not_run', reason: 'ASSET_GRAPH_INVALID', diagnostic: String(error.message), continueMission: true, chatAsset: null, draft, graphRepairs: repairs, next: 'No asset was stored. If draft is present, call chat_asset_repair_draft with draft.sha256 and bounded replacements for the indexed diagnostic. Do not read or revise a nonexistent asset ID.' };
          }
        }
        const { inspectMotion } = await import('../asset3d/motion-inspector.mjs');
        let motion;
        try { motion = inspectMotion(candidate.bytes); }
        catch (error) { motion = {status:'not_run',reason:String(error?.message ?? error).slice(0,200)}; }
        if (typeof projectCoordinator.writeWorkspaceFile !== 'function' || typeof projectCoordinator.readWorkspaceFile !== 'function') fail('CHAT_ASSET_GRAPH_STORAGE_UNAVAILABLE');
        const graphSha256 = candidate.revision.graphSha256;
        const graphPath = 'assets/construction/' + graphSha256 + '.json';
        const files = await readWorkspaceFiles(projectCoordinator);
        if (!files.some(file => file.path === graphPath)) {
          try {
            await projectCoordinator.writeWorkspaceFile({ path: graphPath, content: candidate.graphJson, mode: 'create', expectedSha256: null,
            ...(typeof getMissionRunFence === 'function' ? { missionRunFence: getMissionRunFence() } : {}) });
          } catch (error) {
            // Another authorized run may have created the same content-addressed graph.
            // Only reconcile explicit creation conflicts; all other errors remain fatal.
            if (!['PROJECT_WORKSPACE_FILE_ALREADY_EXISTS', 'PROJECT_WORKSPACE_CONCURRENT_MODIFICATION'].includes(error?.message)) throw error;
          }
        }
        const storedGraph = await projectCoordinator.readWorkspaceFile({ path: graphPath, offset: 0, maxChars: 1 });
        if (storedGraph?.sha256 !== graphSha256) fail('CHAT_ASSET_GRAPH_HASH_MISMATCH');
        let candidateBytes = candidate.bytes;
        const compiledDoctor = inspectChatAssetGlb(candidateBytes, { profile: 'generic' });
        if (compiledDoctor.errors?.includes('TOPOLOGY_DEGENERATE')) {
          const repaired = repairDegenerateGlb(candidateBytes);
          if (repaired.repaired) candidateBytes = repaired.bytes;
          else {
            return {
              status: 'failed',
              reason: 'TOPOLOGY_DEGENERATE',
              continueMission: true,
              structuralEvidence: compiledDoctor,
              preservedBaselineId: baselineId ?? null,
              diagnostic: 'Compiled mesh contains degenerate triangles (' + repaired.removed + '). The previous stored asset was left unchanged. Repair the graph or switch construction method.',
              next: 'Do not replace the last valid scene. Repair the indexed geometry or use another authorized construction path.'
            };
          }
        }
        const stored = await storeCandidate({ bytes: candidateBytes, baselineId, candidateName: graph.name,
          sourceEvidence: { graphPath, graphSha256, motionEvidence: { ...motion, glbSha256: candidate.revision.glbSha256 } },
          generationProof: 'compiled' });
        return repairs.length ? { ...stored, graphRepairs: repairs, provisionalFidelity: repairs.some(item => item.provisionalFidelity === true) } : stored;
      }
    },
    {
      name: 'chat_asset_import_render',
      description: 'Import an actual PNG or JPEG render from a canonical base64 workspace file into the shared product asset store. Supply the exact workspace file hash and decoded image hash from terminal output. Does not certify rendering provenance.',
      risk: 'write', version: '1.0.0', capabilities: ['workspace.read','workspace.write'], effects: ['workspace.write'],
      inputSchema: { type: 'object', properties: {
        sourcePath: { type: 'string', minLength: 1, maxLength: 220 },
        sourceSha256: { type: 'string', minLength: 64, maxLength: 64 },
        imageSha256: { type: 'string', minLength: 64, maxLength: 64 }
      }, required: ['sourcePath','sourceSha256','imageSha256'], additionalProperties: false },
      execute: async ({ sourcePath, sourceSha256, imageSha256 }) => {
        if (!/^[a-f0-9]{64}$/.test(sourceSha256) || !/^[a-f0-9]{64}$/.test(imageSha256)) fail('RENDER_HASH_INVALID');
        let encoded = '';
        for (let offset = 0; offset < 350000;) {
          const part = await projectCoordinator.readWorkspaceFile({ path: sourcePath, offset, maxChars: 24000 });
          if (part?.sha256 !== sourceSha256 || typeof part.content !== 'string') fail('RENDER_SOURCE_HASH_MISMATCH');
          encoded += part.content;
          offset += part.content.length;
          if (part.content.length < 24000) break;
        }
        if (!encoded.length || encoded.length > 349528 || createHash('sha256').update(encoded).digest('hex') !== sourceSha256) fail('RENDER_SOURCE_HASH_MISMATCH');
        const bytes = Buffer.from(encoded, 'base64');
        if (bytes.length > 262144 || bytes.toString('base64') !== encoded || createHash('sha256').update(bytes).digest('hex') !== imageSha256) fail('RENDER_BYTES_INVALID');
        const png = bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
        const jpeg = bytes.length > 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
        if (!png && !jpeg) fail('RENDER_FORMAT_INVALID');
        const assetId = 'render-' + imageSha256.slice(0,32);
        const path = 'public/assets/' + assetId + (png ? '.png' : '.jpg');
        const contentType = png ? 'image/png' : 'image/jpeg';
        const existing = await projectCoordinator.getProjectAsset({ projectId, assetId });
        if (!existing) await projectCoordinator.putProjectAsset({ projectId, assetId, path, scope: 'product', kind: 'background', role: 'Construction render', contentType, binding: null, bytes: new Uint8Array(bytes), expectedSha256: null });
        const stored = await projectCoordinator.getProjectAsset({ projectId, assetId });
        const read = readProjectAssetBytes(projectCoordinator, projectId, bucket);
        if (!stored || stored.sha256 !== imageSha256 || !read || createHash('sha256').update(await read(stored)).digest('hex') !== imageSha256) fail('RENDER_STORAGE_HASH_MISMATCH');
        return { status: 'passed', assetId, path, sha256: imageSha256, contentType, renderingProvenance: 'not_run' };
      }
    },
    {
      name: 'chat_asset_production_inputs',
      description: 'Resolve exact project-owned reference images and model inputs for terminal construction. Returns verified paths and hashes for hydration checks without sending binary data to the model.',
      risk: 'read', version: '1.0.0', capabilities: ['workspace.read'], effects: [],
      inputSchema: { type: 'object', properties: {
        assetIds: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string', minLength: 1, maxLength: 64 } }
      }, required: ['assetIds'], additionalProperties: false },
      execute: async ({ assetIds }) => {
        if (!Array.isArray(assetIds) || !assetIds.length || assetIds.length > 8) fail('PRODUCTION_INPUTS_INVALID');
        const inventory = await projectCoordinator.listProjectAssets({ projectId });
        const read = readProjectAssetBytes(projectCoordinator, projectId, bucket);
        if (!read) fail('CHAT_ASSET_READ_UNAVAILABLE');
        const inputs = [];
        let total = 0;
        for (const assetId of [...new Set(assetIds)]) {
          const asset = inventory.find(a => a.assetId === assetId);
          if (!asset || !(REFERENCE_IMAGE_TYPES.has(asset.contentType) || asset.contentType === 'model/gltf-binary')) fail('PRODUCTION_INPUT_UNAVAILABLE');
          if (typeof asset.path !== 'string' || !asset.path.startsWith('public/assets/') || asset.path.split('/').some(p => !p || p === '.' || p === '..') || asset.path.includes(String.fromCharCode(92))) fail('PRODUCTION_INPUT_PATH_INVALID');
          if (Number.isFinite(asset.size) && total + asset.size > MAX_REFERENCE_BYTES) fail('VISUAL_REFERENCE_SIZE_LIMIT');
          const bytes = await read(asset);
          total += bytes.byteLength;
          if (total > MAX_REFERENCE_BYTES) fail('VISUAL_REFERENCE_SIZE_LIMIT');
          const sha256 = createHash('sha256').update(bytes).digest('hex');
          if (sha256 !== asset.sha256) fail('CHAT_ASSET_HASH_MISMATCH');
          inputs.push({ assetId, path: asset.path, sha256, contentType: asset.contentType, size: bytes.byteLength });
        }
        const manifest = { schema: 'nyaninja-production-inputs/v1', projectId, inputs };
        return { ...manifest, manifestSha256: createHash('sha256').update(JSON.stringify(manifest)).digest('hex'), storageVerification: 'passed', terminalHydration: 'not_run' };
      }
    },
    {
      name: 'chat_visual_reference_manifest',
      description: 'Resolve exact stored raster references and GLB candidates for visual comparison. Verifies bytes and returns a stable evidence key; does not perform vision analysis or assert similarity.',
      risk: 'read', version: '1.0.0', capabilities: ['workspace.read'], effects: [],
      inputSchema: { type: 'object', properties: {
        assetIds: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string', minLength: 1, maxLength: 64 } },
        question: { type: 'string', minLength: 1, maxLength: 2000 }
      }, required: ['assetIds', 'question'], additionalProperties: false },
      execute: async ({ assetIds, question }) => {
        if (!Array.isArray(assetIds) || !assetIds.length || assetIds.length > 8 ||
            typeof question !== 'string' || !question.trim() || question.length > 2000) fail('VISUAL_REFERENCE_INPUT_INVALID');
        const inventory = await projectCoordinator.listProjectAssets({ projectId });
        const read = readProjectAssetBytes(projectCoordinator, projectId, bucket);
        if (!read) fail('CHAT_ASSET_READ_UNAVAILABLE');
        const references = [];
        const verifiedObjects = new Map();
        let totalBytes = 0;
        for (const id of [...new Set(assetIds)]) {
          const asset = inventory.find(a => a.assetId === id);
          if (!asset || !(REFERENCE_IMAGE_TYPES.has(asset.contentType) || asset.contentType === 'model/gltf-binary')) fail('VISUAL_REFERENCE_UNAVAILABLE');
          const objectKey = asset.objectKey;
          let verified = objectKey ? verifiedObjects.get(objectKey) : null;
          if (!verified) {
            if (Number.isFinite(asset.size) && asset.size > MAX_REFERENCE_BYTES) fail('VISUAL_REFERENCE_SIZE_LIMIT');
            const bytes = await read(asset);
            totalBytes += bytes.byteLength;
            if (totalBytes > MAX_REFERENCE_BYTES) fail('VISUAL_REFERENCE_SIZE_LIMIT');
            verified = { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.byteLength };
            if (objectKey) verifiedObjects.set(objectKey, verified);
          }
          if (verified.sha256 !== asset.sha256) fail('CHAT_ASSET_HASH_MISMATCH');
          references.push({ assetId: id, sha256: verified.sha256, path: asset.path, contentType: asset.contentType, size: verified.size });
        }
        const manifest = { schema: 'nyaninja-visual-reference/v1', projectId, question, references };
        return { ...manifest, referenceKey: createHash('sha256').update(JSON.stringify(manifest)).digest('hex'),
          analysisEvidence: 'not_run', visualEvidence: 'not_run' };
      }
    },
    {
      name: 'chat_asset_reference_brief',
      description: 'Create a revision-bound original design brief from an exact stored raster reference and observed visual characteristics. Returns a portable brief for construction and comparison; does not itself analyze pixels or persist the brief.',
      risk: 'read', version: '1.0.0', capabilities: ['workspace.read'], effects: [],
      inputSchema: { type: 'object', properties: {
        assetId: { type: 'string', minLength: 1, maxLength: 64 },
        observations: { type: 'string', minLength: 1, maxLength: 6000 },
        preserve: { type: 'string', minLength: 1, maxLength: 3000 },
        differentiate: { type: 'string', minLength: 1, maxLength: 3000 },
        acceptance: { type: 'string', minLength: 1, maxLength: 3000 }
      }, required: ['assetId','observations','preserve','differentiate','acceptance'], additionalProperties: false },
      execute: async ({ assetId, observations, preserve, differentiate, acceptance }) => {
        for (const [value,limit] of [[assetId,64],[observations,6000],[preserve,3000],[differentiate,3000],[acceptance,3000]]) {
          if (typeof value !== 'string' || !value.trim() || value.length > limit) fail('REFERENCE_BRIEF_INVALID');
        }
        const inventory = await projectCoordinator.listProjectAssets({ projectId });
        const asset = inventory.find(a => a.assetId === assetId);
        if (!asset || !REFERENCE_IMAGE_TYPES.has(asset.contentType)) fail('VISUAL_REFERENCE_UNAVAILABLE');
        const read = readProjectAssetBytes(projectCoordinator, projectId, bucket);
        if (!read) fail('CHAT_ASSET_READ_UNAVAILABLE');
        if (Number.isFinite(asset.size) && asset.size > MAX_REFERENCE_BYTES) fail('VISUAL_REFERENCE_SIZE_LIMIT');
        const bytes = await read(asset);
        if (bytes.byteLength > MAX_REFERENCE_BYTES) fail('VISUAL_REFERENCE_SIZE_LIMIT');
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        if (sha256 !== asset.sha256) fail('CHAT_ASSET_HASH_MISMATCH');
        const brief = { schema: 'nyaninja-reference-brief/v1', projectId, reference: { assetId, sha256 }, observations, preserve, differentiate, acceptance };
        return { ...brief, briefSha256: createHash('sha256').update(JSON.stringify(brief)).digest('hex'), observationEvidence: 'agent_reported', visualComparison: 'not_run', persistence: 'not_run',
          referenceImage: MODEL_IMAGE_TYPES.has(asset.contentType) && bytes.byteLength <= MAX_MODEL_IMAGE_BYTES ? 'data:' + asset.contentType + ';base64,' + Buffer.from(bytes).toString('base64') : null };
      },
      toModelOutput: ({ output }) => {
        const { referenceImage, ...summary } = output ?? {};
        return [{ type: 'input_text', text: 'Reference brief (agent-reported observations). Recheck against the actual image when supplied. ' + JSON.stringify(summary) }, ...(referenceImage ? [{ type: 'input_image', image_url: referenceImage }] : [])];
      },
      toReceiptOutput: ({ output }) => {
        const { referenceImage, ...summary } = output ?? {};
        return { ...summary, referenceImageSupplied: Boolean(referenceImage) };
      }
    },
    {
      name: 'chat_asset_engine_plan',
      description: 'Resolve a proposed simulation scene against exact project GLB revisions and return a Godot construction plan. Does not execute or export Godot.',
      risk: 'read',
      version: '1.0.0',
      capabilities: ['workspace.read'],
      effects: [],
      inputSchema: {
        type: 'object',
        properties: {
          instances: { type: 'array', minItems: 1, maxItems: 32, items: {
            type: 'object', properties: {
              assetId: { type: 'string', minLength: 1, maxLength: 64 },
              position: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'number' } }
            }, required: ['assetId', 'position'], additionalProperties: false
          }}
        }, required: ['instances'], additionalProperties: false
      },
      execute: async ({ instances }) => {
        if (!Array.isArray(instances) || !instances.length || instances.length > 32) fail('ENGINE_INSTANCES_INVALID');
        const inventory = await projectCoordinator.listProjectAssets({ projectId });
        const read = readProjectAssetBytes(projectCoordinator, projectId, bucket);
        if (!read) fail('CHAT_ASSET_READ_UNAVAILABLE');
        const verified = new Map();
        const nodes = [];
        for (const instance of instances) {
          if (!Array.isArray(instance.position) || instance.position.length !== 3 ||
              !instance.position.every(n => Number.isFinite(n) && Math.abs(n) <= 100000)) fail('ENGINE_TRANSFORM_INVALID');
          const asset = inventory.find(a => a.assetId === instance.assetId && a.contentType === 'model/gltf-binary');
          if (!asset) fail('CHAT_ASSET_NOT_FOUND');
          if (!verified.has(asset.assetId)) {
            const bytes = await read(asset);
            const sha256 = createHash('sha256').update(bytes).digest('hex');
            if (sha256 !== asset.sha256) fail('CHAT_ASSET_HASH_MISMATCH');
            verified.set(asset.assetId, sha256);
          }
          nodes.push({ id: 'instance_' + nodes.length, assetId: asset.assetId, sha256: verified.get(asset.assetId),
            path: asset.path, position: instance.position, engineClass: 'PackedScene' });
        }
        const plan = { schema: 'nyaninja-engine-plan/v1', projectId, engine: 'godot', nodes };
        const resources = [...verified.entries()].map(([assetId, sha256], i) => ({
          assetId, sha256, sourcePath: inventory.find(a => a.assetId === assetId).path,
          targetPath: 'models/' + sha256 + '.glb', resourceId: String(i + 1)
        }));
        const scene = [
          '[gd_scene load_steps=' + (resources.length + 2) + ' format=3]',
          '[ext_resource type="Script" path="res://inspection_stage.gd" id="inspection"]',
          ...resources.map(a => '[ext_resource type="PackedScene" path="res://' + a.targetPath + '" id="' + a.resourceId + '"]'),
          '[node name="Construct" type="Node3D"]',
          'script = ExtResource("inspection")',
          ...nodes.flatMap(n => [
            '[node name="' + n.id + '" parent="." instance=ExtResource("' + resources.find(a => a.assetId === n.assetId).resourceId + '")]',
            'position = Vector3(' + n.position.join(', ') + ')'
          ])
        ].join('\n\n') + '\n';
        const project = 'config_version=5\n\n[application]\nconfig/name="NyaNinja Construct"\nrun/main_scene="res://main.tscn"\n\n[rendering]\nrenderer/rendering_method="gl_compatibility"\nrenderer/rendering_method.mobile="gl_compatibility"\n';
        // Adapted from VOWROT's hitstop controller: local simulation gates,
        // never global Engine.time_scale. Monotonic time prevents self-freeze.
        const simulationClock = [
          'extends Node',
          'var _until_usec: int = 0',
          'func freeze(ms: float) -> void:',
          '\tif not is_finite(ms) or ms <= 0.0:',
          '\t\treturn',
          '\t_until_usec = maxi(_until_usec, Time.get_ticks_usec() + int(minf(ms, 60000.0) * 1000.0))',
          'func is_frozen() -> bool:',
          '\treturn Time.get_ticks_usec() < _until_usec',
          'func reset() -> void:',
          '\t_until_usec = 0',
          ''
        ].join('\n');
        const configuredProject = project.replace('[rendering]', '[autoload]\nSimulationClock="*res://simulation_clock.gd"\n\n[rendering]');
        const inspectionStage = [
          'extends Node3D',
          'func _ready() -> void:',
          '\tvar bounds := AABB()',
          '\tvar found := false',
          '\tfor item in find_children("*", "MeshInstance3D", true, false):',
          '\t\tvar mesh := item as MeshInstance3D',
          '\t\tif mesh.mesh == null:',
          '\t\t\tcontinue',
          '\t\tvar box := mesh.global_transform * mesh.get_aabb()',
          '\t\tbounds = bounds.merge(box) if found else box',
          '\t\tfound = true',
          '\tvar center := bounds.get_center() if found else Vector3.ZERO',
          '\tvar radius := maxf(bounds.size.length() * 0.5, 0.1)',
          '\tvar camera := Camera3D.new()',
          '\tadd_child(camera)',
          '\tcamera.global_position = center + Vector3(1.0, 0.65, 1.4).normalized() * radius * 3.5',
          '\tcamera.near = maxf(radius * 0.001, 0.001)',
          '\tcamera.far = maxf(radius * 20.0, 10.0)',
          '\tcamera.look_at(center)',
          '\tcamera.make_current()',
          '\tvar key := DirectionalLight3D.new()',
          '\tadd_child(key)',
          '\tkey.rotation_degrees = Vector3(-45, -35, 0)',
          '\tkey.light_energy = 1.2',
          '\tkey.shadow_enabled = true',
          '\tvar fill := DirectionalLight3D.new()',
          '\tadd_child(fill)',
          '\tfill.rotation_degrees = Vector3(-25, 145, 0)',
          '\tfill.light_energy = 0.65',
          '\tif "--capture-inspection" in OS.get_cmdline_user_args():',
          '\t\tawait capture_views(camera, center, radius)',
          'func capture_views(camera: Camera3D, center: Vector3, radius: float) -> void:',
          '\tif DisplayServer.get_name() == "headless":',
          '\t\tpush_error("Inspection requires a rendering display")',
          '\t\tget_tree().quit(2)',
          '\t\treturn',
          '\tvar directory := "user://inspection/" + str(Time.get_ticks_usec())',
          '\tvar views: Array = []',
          '\tif DirAccess.make_dir_recursive_absolute(directory) != OK:',
          '\t\tget_tree().quit(3)',
          '\t\treturn',
          '\tfor i in range(6):',
          '\t\tvar angle := TAU * float(i) / 6.0',
          '\t\tcamera.global_position = center + Vector3(cos(angle), 0.35, sin(angle)).normalized() * radius * 3.5',
          '\t\tcamera.look_at(center)',
          '\t\tawait get_tree().process_frame',
          '\t\tawait RenderingServer.frame_post_draw',
          '\t\tvar image := get_viewport().get_texture().get_image()',
          '\t\tif image == null or image.is_empty() or image.save_png(directory + "/view_%02d.png" % i) != OK:',
          '\t\t\tget_tree().quit(4)',
          '\t\t\treturn',
          '\t\tvar filename := directory + "/view_%02d.png" % i',
          '\t\tvar digest := FileAccess.get_sha256(filename)',
          '\t\tif digest.length() != 64:',
          '\t\t\tget_tree().quit(5)',
          '\t\t\treturn',
          '\t\tviews.append({"index": i, "file": filename.get_file(), "sha256": digest, "width": image.get_width(), "height": image.get_height(), "angle": angle})',
          '\tvar manifest := FileAccess.open(directory + "/manifest.json", FileAccess.WRITE)',
          '\tif manifest == null:',
          '\t\tget_tree().quit(6)',
          '\t\treturn',
          '\tmanifest.store_string(JSON.stringify({"schema": "nyaninja-inspection/v1", "views": views}))',
          '\tmanifest.close()',
          '\tprint("INSPECTION_CAPTURE_COMPLETE ", ProjectSettings.globalize_path(directory))',
          '\tget_tree().quit(0)',
          ''
        ].join('\n');
        const sourceFiles = [{ path: 'project.godot', content: configuredProject }, { path: 'main.tscn', content: scene },
          { path: 'inspection_stage.gd', content: inspectionStage },
          { path: 'simulation_clock.gd', content: simulationClock }]
          .map(file => ({ ...file, sha256: createHash('sha256').update(file.content).digest('hex') }));
        return { ...plan, planSha256: createHash('sha256').update(JSON.stringify(plan)).digest('hex'),
          sourceFiles, resources, sourceManifestSha256: createHash('sha256').update(JSON.stringify({ files: sourceFiles.map(({path,sha256}) => ({path,sha256})), resources })).digest('hex'),
          status: 'source_generated', engineReady: false, runtimeEvidence: 'not_run', visualEvidence: 'not_run',
          next: 'Discover the Godot editor and matching export templates using existing terminal tools. Generate original project source, import pinned GLBs, execute tests and verify web export before claiming success.' };
      }
    },
    {
      name: 'chat_asset_inspect',
      description: 'Read the exact stored GLB revision and verify its SHA-256, then inspect structural diagnostics, triangle count, rig and animation clips. Use before open-ended improvements. Includes exported material channels and measured joint motion where supported. This is structural evidence, not visual quality evidence.',
      risk: 'read',
      version: '1.0.0',
      capabilities: ['workspace.read'],
      effects: [],
      inputSchema: {
        type: 'object',
        properties: { assetId: { type: 'string', minLength: 1, maxLength: 64 } },
        required: ['assetId'],
        additionalProperties: false
      },
      execute: async ({ assetId }) => {
        const assets = await projectCoordinator.listProjectAssets({ projectId });
        const asset = assets.find(item => item.assetId === assetId && item.contentType === 'model/gltf-binary');
        if (!asset) fail('CHAT_ASSET_NOT_FOUND');
        const read = readProjectAssetBytes(projectCoordinator, projectId, bucket);
        if (!read) fail('CHAT_ASSET_READ_UNAVAILABLE');
        const bytes = await read(asset);
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        if (sha256 !== asset.sha256) fail('CHAT_ASSET_HASH_MISMATCH');
        const { readGlb } = await import('../../demo/studio/asset3d/asset-gltf-core.js');
        const { inspectMotion } = await import('../asset3d/motion-inspector.mjs');
        const { doc } = readGlb(bytes);
        const materials = (doc.materials ?? []).map(m => ({
          name: m.name ?? null,
          baseColorTexture: m.pbrMetallicRoughness?.baseColorTexture?.index ?? null,
          metallicRoughnessTexture: m.pbrMetallicRoughness?.metallicRoughnessTexture?.index ?? null,
          normalTexture: m.normalTexture?.index ?? null,
          emissiveTexture: m.emissiveTexture?.index ?? null,
          metallic: m.pbrMetallicRoughness?.metallicFactor ?? 1,
          roughness: m.pbrMetallicRoughness?.roughnessFactor ?? 1,
          extensions: Object.keys(m.extensions ?? {})
        }));
        let motionEvidence;
        try { motionEvidence = inspectMotion(bytes); }
        catch (error) { motionEvidence = { status: 'not_run', reason: String(error.message).slice(0,160) }; }
        return { assetId, sha256, path: asset.path, role: asset.role, size: bytes.byteLength,
          materialEvidence: { count: materials.length, materials: materials.slice(0,64), truncated: materials.length > 64, textures: doc.textures?.length ?? 0, images: doc.images?.length ?? 0, visualQuality: 'not_run' },
          motionEvidence: { ...motionEvidence, glbSha256: sha256 },
          structuralEvidence: inspectChatAssetGlb(bytes, { category: asset.kind === 'enemy' ? 'boss' : 'character', profile: 'generic' }),
          visualEvidence: 'not_run' };
      }
    },
    {
      name: 'chat_asset_import_engine_manifest',
      description: 'Import an engine-exported GLB using a compact durable workspace manifest generated by the execution computer. Reuses the existing hash-checked chunk importer and inline candidate publication. Does not prove engine provenance or visual quality.',
      risk: 'write', version: '1.0.0', capabilities: ['workspace.write'], effects: ['workspace.write'],
      inputSchema: { type: 'object', properties: {
        manifestPath: { type: 'string', minLength: 1, maxLength: 240 },
        manifestSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        baselineId: { type: 'string', minLength: 1, maxLength: 64 },
        sceneDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        blendSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' }
      }, required: ['manifestPath','manifestSha256'], additionalProperties: false },
      execute: async ({ manifestPath, manifestSha256, baselineId, sceneDigest, blendSha256 }) => {
        if (typeof manifestPath !== 'string' || !/^[a-f0-9]{64}$/.test(manifestSha256)) fail('ENGINE_MANIFEST_INVALID');
        const part = await projectCoordinator.readWorkspaceFile({ path: manifestPath, offset: 0, maxChars: 24000 });
        if (part?.sha256 !== manifestSha256 || typeof part.content !== 'string' ||
            createHash('sha256').update(part.content).digest('hex') !== manifestSha256) fail('ENGINE_MANIFEST_HASH_MISMATCH');
        const manifest = JSON.parse(part.content);
        if (manifest?.schema !== 'nyaninja/engine-glb-export/v1') fail('ENGINE_MANIFEST_INVALID');
        const importer = createChatAssetTools({ projectCoordinator, projectId, ownerGoal, bucket, emit, getMissionRunFence }).find(tool => tool.name === 'chat_asset_import_chunks');
        return importer.execute({ chunks: manifest.chunks, glbSha256: manifest.glbSha256, baselineId, sceneDigest, blendSha256 });
      }
    },
    {
      name: 'chat_asset_import_chunks',
      description: 'Import independently constructed GLB from ordered canonical base64 workspace chunks, without returning binary data to the model. Supports up to 8 MiB total; verify each source and the assembled GLB hash before storing. Does not prove visual quality.',
      risk: 'write', version: '1.0.0', capabilities: ['workspace.write'], effects: ['workspace.write'],
      inputSchema: { type: 'object', properties: {
        chunks: { type: 'array', minItems: 1, maxItems: 64, items: { type: 'object', properties: {
          path: { type: 'string', minLength: 1, maxLength: 240 }, sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' }
        }, required: ['path','sha256'], additionalProperties: false } },
        glbSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        baselineId: { type: 'string', minLength: 1, maxLength: 64 },
        sceneDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        blendSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' }
      }, required: ['chunks','glbSha256'], additionalProperties: false },
      execute: async ({ chunks, glbSha256, baselineId, sceneDigest, blendSha256 }) => {
        if (!Array.isArray(chunks) || !chunks.length || chunks.length > 64 || !/^[a-f0-9]{64}$/.test(glbSha256)) fail('CHAT_ASSET_CHUNKS_INVALID');
        if (typeof projectCoordinator.readWorkspaceFile !== 'function') fail('CHAT_ASSET_SOURCE_READ_UNAVAILABLE');
        const decoded = [];
        let total = 0;
        for (const chunk of chunks) {
          if (!chunk || typeof chunk.path !== 'string' || !/^[a-f0-9]{64}$/.test(chunk.sha256)) fail('CHAT_ASSET_CHUNKS_INVALID');
          const parts = [];
          let offset = 0;
          while (offset < 350000) {
            const part = await projectCoordinator.readWorkspaceFile({ path: chunk.path, offset, maxChars: 24000 });
            if (part?.sha256 !== chunk.sha256 || typeof part.content !== 'string') fail('CHAT_ASSET_PAYLOAD_REVISION_UNAVAILABLE');
            parts.push(part.content);
            offset += part.content.length;
            if (part.content.length < 24000) break;
          }
          const encoded = parts.join('');
          if (!encoded || encoded.length > 349528 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || createHash('sha256').update(encoded).digest('hex') !== chunk.sha256) fail('CHAT_ASSET_PAYLOAD_INVALID');
          const bytes = Buffer.from(encoded, 'base64');
          if (bytes.toString('base64') !== encoded || bytes.length > 262144) fail('CHAT_ASSET_PAYLOAD_INVALID');
          total += bytes.length;
          if (total > 8 * 1024 * 1024) fail('CHAT_ASSET_IMPORT_BUDGET');
          decoded.push(bytes);
        }
        const bytes = Buffer.concat(decoded, total);
        if (createHash('sha256').update(bytes).digest('hex') !== glbSha256) fail('CHAT_ASSET_HASH_MISMATCH');
        return storeCandidate({ bytes, baselineId, sourceEvidence: { chunkCount: chunks.length, glbSha256, sceneDigest: sceneDigest ?? null, blendSha256: blendSha256 ?? null } });
      }
    },
    {
      name: 'chat_asset_import_candidate',
      description: 'Import a small independently constructed GLB candidate from a canonical base64 workspace file. Verify exact source and payload revisions, inspect actual GLB structure and preserve the baseline. This is an experimental candidate, not generation or visual proof.',
      risk: 'write',
      version: '1.0.0',
      capabilities: ['workspace.write'],
      effects: ['workspace.write'],
      inputSchema: {
        type: 'object',
        properties: {
          payloadPath: { type: 'string', minLength: 1, maxLength: 240 },
          payloadSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
          baselineId: { type: 'string', minLength: 1, maxLength: 64 }
        },
        required: ['payloadPath', 'payloadSha256'],
        additionalProperties: false
      },
      execute: async ({ payloadPath, payloadSha256, baselineId }) => {
        if (typeof projectCoordinator.readWorkspaceFile !== 'function') fail('CHAT_ASSET_SOURCE_READ_UNAVAILABLE');
        const parts = [];
        let offset = 0;
        while (offset < 350000) {
          const part = await projectCoordinator.readWorkspaceFile({ path: payloadPath, offset, maxChars: 24000 });
          if (!part || part.sha256 !== payloadSha256 || typeof part.content !== 'string') fail('CHAT_ASSET_PAYLOAD_REVISION_UNAVAILABLE');
          parts.push(part.content);
          offset += part.content.length;
          if (part.content.length < 24000) break;
        }
        const encoded = parts.join('');
        if (!encoded || encoded.length > 349528 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) fail('CHAT_ASSET_PAYLOAD_INVALID');
        const bytes = Buffer.from(encoded, 'base64');
        if (bytes.toString('base64') !== encoded || bytes.length > 262144) fail('CHAT_ASSET_PAYLOAD_INVALID');
        if (createHash('sha256').update(encoded).digest('hex') !== payloadSha256) fail('CHAT_ASSET_PAYLOAD_HASH_MISMATCH');
        return storeCandidate({ bytes, baselineId, sourceEvidence: { payloadPath, payloadSha256 } });
      }
    },
    {
      name: 'chat_asset_render_preview',
      description: 'Render one already stored candidate GLB into a PNG preview with the existing Linux Blender computer, then publish that image in the project asset store. Does not regenerate the model. Visual quality remains unverified.',
      risk: 'write', version: '1.0.0', capabilities: ['workspace.read', 'workspace.write', 'process.execute'], effects: ['workspace.write', 'process'],
      availability: typeof renderStoredGlbPreview === 'function',
      availabilityReason: typeof renderStoredGlbPreview === 'function' ? null : 'GLB_PREVIEW_EXECUTION_UNAVAILABLE',
      inputSchema: { type: 'object', properties: {
        candidateId: { type: 'string', minLength: 1, maxLength: 64 },
        candidateSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        view: { type: 'string', enum: ['front', 'side', 'three-quarter'] }
      }, required: ['candidateId', 'candidateSha256'], additionalProperties: false },
      execute: async ({ candidateId, candidateSha256, view = 'three-quarter' }) => {
        if (typeof renderStoredGlbPreview !== 'function') fail('GLB_PREVIEW_EXECUTION_UNAVAILABLE');
        if (!['front', 'side', 'three-quarter'].includes(view)) fail('GLB_PREVIEW_VIEW_INVALID');
        const inventory = await projectCoordinator.listProjectAssets({ projectId });
        const candidate = inventory.find(asset => asset.assetId === candidateId && asset.contentType === 'model/gltf-binary');
        const read = readProjectAssetBytes(projectCoordinator, projectId, bucket);
        if (!candidate || !read || candidate.sha256 !== candidateSha256) fail('RENDER_CANDIDATE_REVISION_UNAVAILABLE');
        const bytes = await read(candidate);
        if (createHash('sha256').update(bytes).digest('hex') !== candidateSha256) fail('CHAT_ASSET_HASH_MISMATCH');
        const rendered = await renderStoredGlbPreview({ candidate, candidateSha256, view });
        if (!rendered || rendered.status !== 'rendered') {
          const error = new Error(rendered?.reason || 'GLB_PREVIEW_FAILED');
          error.implementationId = typeof rendered?.implementationId === 'string' ? rendered.implementationId : 'glb-preview-png-capture-v1';
          error.environmentDigest = typeof rendered?.environmentDigest === 'string' ? rendered.environmentDigest : null;
          error.candidateSha256 = candidateSha256;
          if (Array.isArray(rendered?.missing) && rendered.missing.length) error.missing = rendered.missing.slice(0, 8);
          throw error;
        }
        const imageBytes = Buffer.from(rendered.imageBase64, 'base64');
        if (imageBytes.length < 32 || imageBytes.length > 262144 || createHash('sha256').update(imageBytes).digest('hex') !== rendered.imageSha256) fail('RENDER_BYTES_INVALID');
        if (!imageBytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) fail('RENDER_FORMAT_INVALID');
        const assetId = 'render-' + rendered.imageSha256.slice(0, 32);
        const path = 'public/assets/' + assetId + '.png';
        const existing = await projectCoordinator.getProjectAsset({ projectId, assetId });
        if (!existing) await projectCoordinator.putProjectAsset({
          projectId, assetId, path, scope: 'product', kind: 'background',
          role: 'Construction preview:' + candidateId + ':' + candidateSha256.slice(0, 12) + ':' + view,
          contentType: 'image/png', binding: null, bytes: new Uint8Array(imageBytes), expectedSha256: null
        });
        const stored = await projectCoordinator.getProjectAsset({ projectId, assetId });
        if (!stored || stored.sha256 !== rendered.imageSha256 || createHash('sha256').update(await read(stored)).digest('hex') !== rendered.imageSha256) fail('RENDER_STORAGE_HASH_MISMATCH');
        const current = await projectCoordinator.listProjectAssets({ projectId });
        const unchanged = current.find(asset => asset.assetId === candidateId);
        if (!unchanged || unchanged.sha256 !== candidateSha256) fail('GLB_PREVIEW_CANDIDATE_CHANGED');
        if (typeof emit === 'function') emit({ type: 'chat.asset_preview_ready', assetId, sha256: rendered.imageSha256, candidateId, candidateSha256 });
        return {
          status: 'passed', assetId, path, sha256: rendered.imageSha256, contentType: 'image/png',
          candidateId, candidateSha256, view, frame: rendered.frame ?? 1,
          camera: rendered.camera ?? null, renderEngine: rendered.renderEngine ?? 'CYCLES',
          blenderVersion: rendered.blenderVersion ?? null, width: rendered.width ?? null, height: rendered.height ?? null,
          renderingProvenance: 'blender_glb_import', visualQuality: 'not_run', candidateUnchanged: true,
          implementationId: rendered.implementationId ?? 'glb-preview-png-capture-v1',
          environmentDigest: rendered.environmentDigest ?? null,
          executionIdentity: rendered.executionIdentity ?? null,
          captureManifest: rendered.captureManifest ?? null,
          artifactProduction: 'captured',
          publication: 'published',
          independentVerification: 'not_run'
        };
      }
    },
    {
      name: 'chat_asset_render_evidence',
      description: 'Verify exact stored candidate GLB and already published raster inspection views. This tool does not render. Create missing views with chat_asset_render_preview first. Input identity is verified; visual quality remains unverified.',
      risk: 'read', version: '1.0.0', capabilities: ['workspace.read'], effects: [],
      inputSchema: { type: 'object', properties: {
        candidateId: { type: 'string', minLength: 1, maxLength: 64 },
        candidateSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        viewIds: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'string', minLength: 1, maxLength: 64 } }
      }, required: ['candidateId','candidateSha256','viewIds'], additionalProperties: false },
      execute: async ({ candidateId, candidateSha256, viewIds }) => {
        if (!Array.isArray(viewIds) || !viewIds.length || viewIds.length > 6) fail('RENDER_VIEWS_INVALID');
        const inventory = await projectCoordinator.listProjectAssets({ projectId });
        const candidate = inventory.find(a => a.assetId === candidateId && a.contentType === 'model/gltf-binary');
        const read = readProjectAssetBytes(projectCoordinator, projectId, bucket);
        if (!candidate || !read || candidate.sha256 !== candidateSha256) fail('RENDER_CANDIDATE_REVISION_UNAVAILABLE');
        let total = 0;
        const verify = async asset => {
          if (Number.isFinite(asset.size) && asset.size > MAX_REFERENCE_BYTES - total) fail('VISUAL_REFERENCE_SIZE_LIMIT');
          const bytes = await read(asset);
          total += bytes.byteLength;
          if (total > MAX_REFERENCE_BYTES) fail('VISUAL_REFERENCE_SIZE_LIMIT');
          const sha256 = createHash('sha256').update(bytes).digest('hex');
          if (sha256 !== asset.sha256) fail('CHAT_ASSET_HASH_MISMATCH');
          return { metadata: { assetId: asset.assetId, sha256, contentType: asset.contentType, size: bytes.byteLength }, bytes };
        };
        const { metadata: model } = await verify(candidate);
        const views = [], modelImages = [];
        let imageBytes = 0;
        const seen = new Set();
        for (const id of new Set(viewIds)) {
          const asset = inventory.find(a => a.assetId === id && REFERENCE_IMAGE_TYPES.has(a.contentType));
          if (!asset) fail('RENDER_VIEW_UNAVAILABLE');
          const { metadata: view, bytes: pixels } = await verify(asset);
          if (!seen.has(view.sha256)) {
            seen.add(view.sha256); views.push(view);
            if (MODEL_IMAGE_TYPES.has(asset.contentType) && view.size <= MAX_MODEL_IMAGE_BYTES && imageBytes + view.size <= MAX_MODEL_IMAGES_BYTES) {
              imageBytes += pixels.byteLength;
              modelImages.push({ assetId: view.assetId, sha256: view.sha256, url: 'data:' + asset.contentType + ';base64,' + Buffer.from(pixels).toString('base64') });
            }
          }
        }
        const manifest = { schema: 'nyaninja-render-evidence/v1', projectId, model, views };
        return { ...manifest, evidenceSha256: createHash('sha256').update(JSON.stringify(manifest)).digest('hex'), inputEvidence: 'verified', renderingProvenance: 'not_run', visualQuality: 'not_run', suppliedViewIds: modelImages.map(image => image.assetId), omittedViewIds: views.filter(view => !modelImages.some(image => image.assetId === view.assetId)).map(view => view.assetId), modelImages };
      },
      toModelOutput: ({ output }) => {
        const { modelImages = [], ...summary } = output ?? {};
        return [{ type: 'input_text', text: 'Inspect the attached actual raster views. Their file identities are verified, but their rendering provenance is not. Do not claim inspection of omitted views. ' + JSON.stringify(summary) }, ...modelImages.flatMap(image => [{ type: 'input_text', text: 'View ' + image.assetId + ' SHA-256 ' + image.sha256 }, { type: 'input_image', image_url: image.url }])];
      },
      toReceiptOutput: ({ output }) => {
        const { modelImages = [], ...summary } = output ?? {};
        return summary;
      }
    },
    {
      name: 'chat_asset_reference_comparison',
      description: 'Bind an exact reference image and an exact candidate GLB to a previously produced design brief. Records verified input identities and agent-reported comparison notes, not independent visual proof.',
      risk: 'read', version: '1.0.0', capabilities: ['workspace.read'], effects: [],
      inputSchema: { type: 'object', properties: {
        brief: { type: 'object', properties: {
          schema: { type: 'string', enum: ['nyaninja-reference-brief/v1'] },
          projectId: { type: 'string' },
          reference: { type: 'object', properties: { assetId: { type: 'string' }, sha256: { type: 'string' } }, required: ['assetId','sha256'], additionalProperties: false },
          observations: { type: 'string' }, preserve: { type: 'string' }, differentiate: { type: 'string' }, acceptance: { type: 'string' }
        }, required: ['schema','projectId','reference','observations','preserve','differentiate','acceptance'], additionalProperties: false },
        briefSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        candidateId: { type: 'string', minLength: 1, maxLength: 64 },
        comparisonNotes: { type: 'string', minLength: 1, maxLength: 6000 }
      }, required: ['brief','briefSha256','candidateId','comparisonNotes'], additionalProperties: false },
      execute: async ({ brief, briefSha256, candidateId, comparisonNotes }) => {
        if (brief?.schema !== 'nyaninja-reference-brief/v1' || brief.projectId !== projectId ||
            typeof comparisonNotes !== 'string' || !comparisonNotes.trim() || comparisonNotes.length > 6000) fail('REFERENCE_COMPARISON_INVALID');
        for (const [value,limit] of [[brief.reference?.assetId,64],[brief.observations,6000],[brief.preserve,3000],[brief.differentiate,3000],[brief.acceptance,3000],[candidateId,64]]) {
          if (typeof value !== 'string' || !value.trim() || value.length > limit) fail('REFERENCE_COMPARISON_INVALID');
        }
        const canonical = { schema: brief.schema, projectId, reference: { assetId: brief.reference.assetId, sha256: brief.reference.sha256 }, observations: brief.observations, preserve: brief.preserve, differentiate: brief.differentiate, acceptance: brief.acceptance };
        if (createHash('sha256').update(JSON.stringify(canonical)).digest('hex') !== briefSha256) fail('REFERENCE_BRIEF_HASH_MISMATCH');
        const inventory = await projectCoordinator.listProjectAssets({ projectId });
        const reference = inventory.find(a => a.assetId === canonical.reference.assetId && REFERENCE_IMAGE_TYPES.has(a.contentType));
        const candidate = inventory.find(a => a.assetId === candidateId && a.contentType === 'model/gltf-binary');
        const read = readProjectAssetBytes(projectCoordinator, projectId, bucket);
        if (!reference || !candidate || !read || reference.sha256 !== canonical.reference.sha256) fail('REFERENCE_COMPARISON_REVISION_UNAVAILABLE');
        for (const asset of [reference,candidate]) {
          if (Number.isFinite(asset.size) && asset.size > MAX_REFERENCE_BYTES) fail('VISUAL_REFERENCE_SIZE_LIMIT');
          const bytes = await read(asset);
          if (bytes.byteLength > MAX_REFERENCE_BYTES) fail('VISUAL_REFERENCE_SIZE_LIMIT');
          if (createHash('sha256').update(bytes).digest('hex') !== asset.sha256) fail('CHAT_ASSET_HASH_MISMATCH');
        }
        const comparison = { schema: 'nyaninja-reference-comparison/v1', projectId, briefSha256, reference: canonical.reference, candidate: { assetId: candidateId, sha256: candidate.sha256 }, comparisonNotes };
        return { ...comparison, comparisonSha256: createHash('sha256').update(JSON.stringify(comparison)).digest('hex'), inputEvidence: 'verified', comparisonEvidence: 'agent_reported', independentVisualEvidence: 'not_run' };
      }
    },
    {
      name: 'chat_asset_construction_evidence',
      description: 'Read a construction source file from the current workspace and bind its observed revision hash to an exact stored GLB hash. This records observed inputs only, not proof that the source generated the model. Use to locate editable construction code before evolution.',
      risk: 'read',
      version: '1.0.0',
      capabilities: ['workspace.read'],
      effects: [],
      inputSchema: {
        type: 'object',
        properties: {
          assetId: { type: 'string', minLength: 1, maxLength: 64 },
          sourcePath: { type: 'string', minLength: 1, maxLength: 240 }
        },
        required: ['assetId', 'sourcePath'],
        additionalProperties: false
      },
      execute: async ({ assetId, sourcePath }) => {
        if (typeof projectCoordinator.readWorkspaceFile !== 'function') fail('CHAT_ASSET_SOURCE_READ_UNAVAILABLE');
        const assets = await projectCoordinator.listProjectAssets({ projectId });
        const asset = assets.find(item => item.assetId === assetId && item.contentType === 'model/gltf-binary');
        if (!asset) fail('CHAT_ASSET_NOT_FOUND');
        const read = readProjectAssetBytes(projectCoordinator, projectId, bucket);
        if (!read) fail('CHAT_ASSET_READ_UNAVAILABLE');
        const bytes = await read(asset);
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        if (sha256 !== asset.sha256) fail('CHAT_ASSET_HASH_MISMATCH');
        const source = await projectCoordinator.readWorkspaceFile({ path: sourcePath, offset: 0, maxChars: 1 });
        if (!source || !/^[a-f0-9]{64}$/.test(source.sha256 || '')) fail('CHAT_ASSET_SOURCE_REVISION_UNAVAILABLE');
        return { projectId, assetId, assetSha256: sha256,
          sourcePath, sourceSha256: source.sha256,
          relationship: 'observed_pair', generationProof: 'not_run', visualEvidence: 'not_run' };
      }
    },
    {
      name:'chat_asset_evolution_schedule',
      description:'Rank distinct construction experiments by estimated information and novelty per cost, within a proposed budget. Preserve different lineages and exclude attempted fingerprints. This is planning, not authorization or measured cost.',
      risk:'read',version:'1.0.0',capabilities:['workspace.read'],effects:[],
      inputSchema:{type:'object',properties:{
        budgetMicros:{type:'integer',minimum:0,maximum:10000000},
        attempted:{type:'array',maxItems:128,items:{type:'string',pattern:'^[a-f0-9]{64}$'}},
        experiments:{type:'array',minItems:1,maxItems:24,items:{type:'object',properties:{
          assetId:{type:'string',maxLength:64},sha256:{type:'string',pattern:'^[a-f0-9]{64}$'},lineage:{type:'string',maxLength:64},protocolSha256:{type:'string',pattern:'^[a-f0-9]{64}$'},
          costMicros:{type:'integer',minimum:1,maximum:10000000},information:{type:'number',minimum:0,maximum:1},novelty:{type:'number',minimum:0,maximum:1}
        },required:['assetId','sha256','lineage','protocolSha256','costMicros','information','novelty'],additionalProperties:false}}
      },required:['budgetMicros','attempted','experiments'],additionalProperties:false},
      execute:async({budgetMicros,attempted,experiments})=>{
        if(!Number.isSafeInteger(budgetMicros)||budgetMicros<0||budgetMicros>10000000||!Array.isArray(attempted)||attempted.length>128||!Array.isArray(experiments)||!experiments.length||experiments.length>24)fail('EVOLUTION_SCHEDULE_INVALID');
        const seen=new Set(attempted),eligible=[],excluded=[];
        for(const e of experiments){
          if(!e.lineage||!Number.isSafeInteger(e.costMicros)||e.costMicros<1||e.costMicros>10000000||![e.information,e.novelty].every(v=>Number.isFinite(v)&&v>=0&&v<=1)||!/^[a-f0-9]{64}$/.test(e.protocolSha256))fail('EVOLUTION_EXPERIMENT_INVALID');
          const asset=await projectCoordinator.getProjectAsset({projectId,assetId:e.assetId});
          if(!asset||asset.contentType!=='model/gltf-binary'||asset.sha256!==e.sha256)fail('EVOLUTION_REVISION_MISMATCH');
          const fingerprint=createHash('sha256').update(JSON.stringify([e.sha256,e.protocolSha256])).digest('hex');
          if(seen.has(fingerprint)){excluded.push({fingerprint,reason:'already_attempted_or_duplicate'});continue;}
          seen.add(fingerprint);
          eligible.push({...e,fingerprint,priority:(e.information+e.novelty)/e.costMicros});
        }
        eligible.sort((a,b)=>b.priority-a.priority||a.fingerprint.localeCompare(b.fingerprint));
        const selected=[],lineages=new Set();let remaining=budgetMicros;
        for(const distinct of [true,false]){
          for(const e of eligible){
            if(selected.includes(e)||e.costMicros>remaining||(distinct&&lineages.has(e.lineage)))continue;
            selected.push(e);lineages.add(e.lineage);remaining-=e.costMicros;
          }
        }
        return {status:'passed',selected,deferred:eligible.filter(e=>!selected.includes(e)),excluded,estimatedSpendMicros:budgetMicros-remaining,remainingEstimatedMicros:remaining,assessment:'operator_declared',executionAuthorized:false,actualBudgetVerification:'not_run'};
      }
    },
    {
      name:'chat_asset_measure_revisions',
      description:'Measure exact stored GLB revisions directly from bytes using the same deterministic structural evaluator. Compare resource complexity without operator-supplied scores. These measurements do not establish visual quality, runtime performance or physical validity.',
      risk:'read',version:'1.0.0',capabilities:['workspace.read'],effects:[],
      inputSchema:{type:'object',properties:{candidates:{type:'array',minItems:2,maxItems:4,items:{type:'object',properties:{assetId:{type:'string',maxLength:64},sha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},required:['assetId','sha256'],additionalProperties:false}}},required:['candidates'],additionalProperties:false},
      execute:async({candidates})=>{
        if(!Array.isArray(candidates)||candidates.length<2||candidates.length>4||new Set(candidates.map(c=>c.assetId)).size!==candidates.length)fail('MEASUREMENT_CANDIDATES_INVALID');
        const read=readProjectAssetBytes(projectCoordinator,projectId,bucket);
        if(!read)fail('CHAT_ASSET_READ_UNAVAILABLE');
        const {readGlb}=await import('../../demo/studio/asset3d/asset-gltf-core.js');
        const measurements=[];
        for(const c of candidates){
          const asset=await projectCoordinator.getProjectAsset({projectId,assetId:c.assetId});
          if(!asset||asset.contentType!=='model/gltf-binary'||asset.sha256!==c.sha256)fail('MEASUREMENT_REVISION_MISMATCH');
          const bytes=await read(asset);
          if(bytes.byteLength>8*1024*1024||createHash('sha256').update(bytes).digest('hex')!==c.sha256)fail('MEASUREMENT_BYTES_INVALID');
          const {doc}=readGlb(bytes);
          measurements.push({assetId:c.assetId,sha256:c.sha256,metrics:{bytes:bytes.byteLength,meshes:doc.meshes?.length??0,nodes:doc.nodes?.length??0,materials:doc.materials?.length??0,textures:doc.textures?.length??0,animations:doc.animations?.length??0}});
        }
        const evidence={schema:'nyaninja/structural-measurements/v1',projectId,measurements};
        return {status:'passed',...evidence,evidenceSha256:createHash('sha256').update(JSON.stringify(evidence)).digest('hex'),measurementVerification:'direct_byte_observation',visualQuality:'not_run',physicalValidity:'not_run',runtimePerformance:'not_run'};
      }
    },
    {
      name: 'chat_asset_experiment_delta',
      description: 'Evaluate a falsifiable construction hypothesis using matched baseline and treatment measurements. Metrics are supplied by Operator, not independently verified. Missing or mismatched conditions must not be interpreted as improvement.',
      risk:'read',version:'1.0.0',capabilities:['workspace.read'],effects:[],
      inputSchema:{type:'object',properties:{
        baselineId:{type:'string',maxLength:64},candidateId:{type:'string',maxLength:64},
        baselineSha256:{type:'string',pattern:'^[a-f0-9]{64}$'},candidateSha256:{type:'string',pattern:'^[a-f0-9]{64}$'},
        hypothesis:{type:'string',minLength:1,maxLength:1000},
        observations:{type:'array',minItems:1,maxItems:16,items:{type:'object',properties:{
          metric:{type:'string',maxLength:64},unit:{type:'string',maxLength:64},conditionDigest:{type:'string',pattern:'^[a-f0-9]{64}$'},
          baseline:{type:'number'},candidate:{type:'number'},minimumDelta:{type:'number',minimum:0},direction:{type:'string',enum:['min','max']}
        },required:['metric','unit','conditionDigest','baseline','candidate','minimumDelta','direction'],additionalProperties:false}}
      },required:['baselineId','candidateId','baselineSha256','candidateSha256','hypothesis','observations'],additionalProperties:false},
      execute:async input=>{
        if(input.baselineId===input.candidateId||input.baselineSha256===input.candidateSha256)fail('EXPERIMENT_REQUIRES_DISTINCT_REVISIONS');
        for(const [assetId,sha256] of [[input.baselineId,input.baselineSha256],[input.candidateId,input.candidateSha256]]){
          const asset=await projectCoordinator.getProjectAsset({projectId,assetId});
          if(!asset||asset.contentType!=='model/gltf-binary'||asset.sha256!==sha256)fail('EXPERIMENT_REVISION_MISMATCH');
        }
        if(!Array.isArray(input.observations)||!input.observations.length||input.observations.length>16)fail('EXPERIMENT_OBSERVATION_LIMIT');
        const seen=new Set();
        const results=input.observations.map(o=>{
          const key=JSON.stringify([o.metric,o.unit,o.conditionDigest]);
          if(seen.has(key)||!o.metric||!o.unit||!/^[a-f0-9]{64}$/.test(o.conditionDigest)||!['min','max'].includes(o.direction)||![o.baseline,o.candidate,o.minimumDelta].every(Number.isFinite)||o.minimumDelta<0)fail('EXPERIMENT_OBSERVATION_INVALID');
          seen.add(key);
          const delta=(o.candidate-o.baseline)*(o.direction==='max'?1:-1);
          if(!Number.isFinite(delta))fail('EXPERIMENT_DELTA_INVALID');
          return {...o,delta,thresholdMet:delta>=o.minimumDelta};
        });
        return {status:'passed',hypothesis:input.hypothesis,baselineSha256:input.baselineSha256,candidateSha256:input.candidateSha256,results,declaredThresholdsMet:results.every(o=>o.thresholdMet),assessment:'operator_declared',conditionVerification:'not_run',measurementVerification:'not_run',causalConclusion:'not_established',next:'independently_reproduce_measurements'};
      }
    },
    {
      name: 'chat_asset_design_frontier',
      description: 'Compare distinct stored construction candidates across owner-derived measurable dimensions. Returns a Pareto frontier, not an artistic verdict. Metrics are operator-declared; verified storage is not verified measurement. Preserve alternatives instead of collapsing quality into one score.',
      risk: 'read', version: '1.0.0', capabilities: ['workspace.read'], effects: [],
      inputSchema: {type:'object',properties:{
        dimensions:{type:'array',minItems:1,maxItems:8,items:{type:'object',properties:{id:{type:'string',maxLength:64},direction:{type:'string',enum:['min','max']}},required:['id','direction'],additionalProperties:false}},
        candidates:{type:'array',minItems:2,maxItems:8,items:{type:'object',properties:{assetId:{type:'string',maxLength:64},sha256:{type:'string',pattern:'^[a-f0-9]{64}$'},metrics:{type:'array',maxItems:8,items:{type:'object',properties:{id:{type:'string',maxLength:64},value:{type:'number'}},required:['id','value'],additionalProperties:false}}},required:['assetId','sha256','metrics'],additionalProperties:false}}
      },required:['dimensions','candidates'],additionalProperties:false},
      execute: async ({dimensions,candidates}) => {
        if (!Array.isArray(dimensions)||dimensions.length<1||dimensions.length>8||!Array.isArray(candidates)||candidates.length<2||candidates.length>8) fail('DESIGN_FRONTIER_LIMIT');
        const ids=new Set(dimensions.map(d=>d.id));
        if(ids.size!==dimensions.length||dimensions.some(d=>!d.id||!['min','max'].includes(d.direction))||new Set(candidates.map(c=>c.assetId)).size!==candidates.length) fail('DESIGN_FRONTIER_INVALID');
        const complete=[], incomplete=[];
        for(const c of candidates){
          const asset=await projectCoordinator.getProjectAsset({projectId,assetId:c.assetId});
          if(!asset||asset.contentType!=='model/gltf-binary'||asset.sha256!==c.sha256) fail('DESIGN_FRONTIER_REVISION_MISMATCH');
          if(!Array.isArray(c.metrics)||c.metrics.length>8||new Set(c.metrics.map(m=>m.id)).size!==c.metrics.length||c.metrics.some(m=>!ids.has(m.id)||!Number.isFinite(m.value))) fail('DESIGN_FRONTIER_METRICS_INVALID');
          const values=new Map(c.metrics.map(m=>[m.id,m.value]));
          const missing=dimensions.filter(d=>!values.has(d.id)).map(d=>d.id);
          if(missing.length) incomplete.push({assetId:c.assetId,sha256:c.sha256,missing});
          else complete.push({...c,values});
        }
        const dominates=(a,b)=>dimensions.every(d=>d.direction==='max'?a.values.get(d.id)>=b.values.get(d.id):a.values.get(d.id)<=b.values.get(d.id))&&dimensions.some(d=>d.direction==='max'?a.values.get(d.id)>b.values.get(d.id):a.values.get(d.id)<b.values.get(d.id));
        const frontier=complete.filter(b=>!complete.some(a=>a!==b&&dominates(a,b))).map(({values,...c})=>c);
        return {status:'passed',dimensions,frontier,incomplete,assessment:'operator_declared',revisionIdentity:'inventory_matched',measurementVerification:'not_run',visualQuality:'not_run',next:incomplete.length?'measure_missing_dimensions':'evaluate_frontier_with_independent_evidence'};
      }
    },
    {
      name: 'chat_asset_strategy_review',
      description: 'Rank available construction approaches against owner-derived requirements and observed capability gaps. Supply evidence for coverage; unknown coverage is not success. This is a planning review, not independent quality verification or authorization to execute.',
      risk: 'read', version: '1.0.0', capabilities: ['workspace.read'], effects: [],
      inputSchema: { type: 'object', properties: {
        requirements: { type: 'array', minItems: 1, maxItems: 24, items: { type: 'object', properties: {
          id: { type: 'string', maxLength: 64 }, required: { type: 'boolean' }
        }, required: ['id','required'], additionalProperties: false } },
        approaches: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'object', properties: {
          id: { type: 'string', maxLength: 64 }, available: { type: 'boolean' },
          coverage: { type: 'array', maxItems: 24, items: { type: 'object', properties: {
            requirementId: { type: 'string', maxLength: 64 },
            status: { type: 'string', enum: ['supported','unsupported','unknown'] },
            evidence: { type: 'string', maxLength: 500 }
          }, required: ['requirementId','status','evidence'], additionalProperties: false } }
        }, required: ['id','available','coverage'], additionalProperties: false } }
      }, required: ['requirements','approaches'], additionalProperties: false },
      execute: async ({ requirements, approaches }) => {
        if (!Array.isArray(requirements) || !requirements.length || requirements.length > 24 || !Array.isArray(approaches) || !approaches.length || approaches.length > 8) fail('STRATEGY_REVIEW_INVALID');
        const ids = new Set(requirements.map(r => r.id));
        if (ids.size !== requirements.length || new Set(approaches.map(a => a.id)).size !== approaches.length) fail('STRATEGY_REVIEW_DUPLICATE_ID');
        const ranked = approaches.map(a => {
          if (!Array.isArray(a.coverage) || a.coverage.length > 24 || new Set(a.coverage.map(c => c.requirementId)).size !== a.coverage.length || a.coverage.some(c => !ids.has(c.requirementId))) fail('STRATEGY_REVIEW_INVALID_COVERAGE');
          const coverage = new Map(a.coverage.map(c => [c.requirementId, c]));
          const gaps = requirements.flatMap(r => {
            const c = coverage.get(r.id);
            return c?.status === 'supported' && c.evidence?.trim() ? [] : [{ requirementId: r.id, required: r.required, status: c?.status === 'unsupported' ? 'unsupported' : 'unknown' }];
          });
          return { id: a.id, available: a.available === true, gaps,
            blockers: gaps.filter(g => g.required && g.status === 'unsupported').length,
            unknownRequired: gaps.filter(g => g.required && g.status === 'unknown').length,
            supportedCount: requirements.length - gaps.length };
        }).sort((a,b) => Number(b.available)-Number(a.available) || a.blockers-b.blockers || a.unknownRequired-b.unknownRequired || b.supportedCount-a.supportedCount);
        const viable = ranked.filter(a => a.available && a.blockers === 0);
        return { status: 'passed', ranked, next: !viable.length ? 'discover_alternative' : viable[0].unknownRequired ? 'probe_capability' : 'prototype', assessment: 'operator_declared', independentVerification: 'not_run' };
      }
    },
    {
      name: 'chat_asset_find_revision_briefs',
      description: 'Discover persisted improvement briefs for the exact focused asset when resuming without a receipt hash. Multiple matches are alternatives, not an instruction to replay any plan.',
      risk: 'read', version: '1.0.0', capabilities: ['workspace.read'], effects: [],
      inputSchema: { type: 'object', properties: {
        assetId: { type: 'string', minLength: 1, maxLength: 64 }
      }, required: ['assetId'], additionalProperties: false },
      execute: async ({ assetId }) => {
        const asset = await projectCoordinator.getProjectAsset({ projectId, assetId });
        if (!asset || asset.contentType !== 'model/gltf-binary') fail('CHAT_ASSET_NOT_FOUND');
        const files = await projectCoordinator.listWorkspaceFiles();
        const candidates = files.filter(f => /^assets\/construction\/brief-[a-f0-9]{64}\.json$/.test(f.path));
        const matches = [];
        for (const file of candidates.slice(-32)) {
          const sha256 = file.path.slice(-69, -5);
          let content = '';
          for (let offset = 0; offset < 100000;) {
            const part = await projectCoordinator.readWorkspaceFile({ path: file.path, offset, maxChars: 24000 });
            if (part?.sha256 !== sha256 || typeof part.content !== 'string') break;
            content += part.content;
            offset += part.content.length;
            if (part.content.length < 24000) break;
          }
          if (createHash('sha256').update(content).digest('hex') !== sha256) continue;
          let brief;
          try { brief = JSON.parse(content); } catch { continue; }
          if (brief.schema !== 'nyaninja-revision-brief/v1' || brief.projectId !== projectId || brief.assetId !== assetId || brief.baselineSha256 !== asset.sha256) continue;
          matches.push({ briefSha256: sha256, nextChanges: brief.nextChanges });
        }
        return { status: 'passed', assetId, baselineSha256: asset.sha256, matches, truncated: candidates.length > 32, baselineVerification: 'not_run', continueMission: true };
      }
    },
    {
      name: 'chat_asset_resume_revision',
      description: 'Recover a previously persisted creative improvement brief and verify that its exact baseline model still exists. Use on continuation before choosing a construction method or repeating research.',
      risk: 'read', version: '1.0.0', capabilities: ['workspace.read'], effects: [],
      inputSchema: { type: 'object', properties: {
        briefSha256: { type: 'string', minLength: 64, maxLength: 64 }
      }, required: ['briefSha256'], additionalProperties: false },
      execute: async ({ briefSha256 }) => {
        if (!/^[a-f0-9]{64}$/.test(briefSha256)) fail('REVISION_BRIEF_INVALID');
        const path = 'assets/construction/brief-' + briefSha256 + '.json';
        let content = '';
        for (let offset = 0; offset < 100000;) {
          const part = await projectCoordinator.readWorkspaceFile({ path, offset, maxChars: 24000 });
          if (part?.sha256 !== briefSha256 || typeof part.content !== 'string') fail('REVISION_BRIEF_STORAGE_MISMATCH');
          content += part.content;
          offset += part.content.length;
          if (part.content.length < 24000) break;
        }
        if (createHash('sha256').update(content).digest('hex') !== briefSha256) fail('REVISION_BRIEF_STORAGE_MISMATCH');
        const brief = JSON.parse(content);
        if (brief.schema !== 'nyaninja-revision-brief/v1' || brief.projectId !== projectId) fail('REVISION_BRIEF_SCOPE_MISMATCH');
        const asset = await projectCoordinator.getProjectAsset({ projectId, assetId: brief.assetId });
        const read = readProjectAssetBytes(projectCoordinator, projectId, bucket);
        if (!asset || !read || asset.contentType !== 'model/gltf-binary' || asset.sha256 !== brief.baselineSha256 || createHash('sha256').update(await read(asset)).digest('hex') !== brief.baselineSha256) return { status: 'not_run', reason: 'REVISION_BRIEF_BASELINE_CHANGED', continueMission: true };
        return { status: 'passed', briefSha256, path, brief, baselineVerification: 'passed', improvement: 'not_verified', continueMission: true };
      }
    },
    {
      name: 'chat_asset_revision_brief',
      description: 'Persist a task-specific improvement plan for an exact stored model revision. Requirements and observations are supplied by the Operator from the owner goal and actual evidence, never selected from fixed creature recipes. Read the resulting workspace file on continuation.',
      risk: 'write', version: '1.0.0', capabilities: ['workspace.read','workspace.write'], effects: ['workspace.write'],
      inputSchema: { type: 'object', properties: {
        assetId: { type: 'string', minLength: 1, maxLength: 64 },
        expectedAssetSha256: { type: 'string', minLength: 64, maxLength: 64 },
        requirements: { type: 'array', minItems: 1, maxItems: 24, items: { type: 'string', minLength: 1, maxLength: 500 } },
        observations: { type: 'array', maxItems: 24, items: { type: 'string', minLength: 1, maxLength: 500 } },
        nextChanges: { type: 'array', minItems: 1, maxItems: 24, items: { type: 'string', minLength: 1, maxLength: 500 } },
        constructionTarget: { type: 'object', additionalProperties: false, properties: {
          assetId: { type: 'string', minLength: 1, maxLength: 64 },
          sha256: { type: 'string', minLength: 64, maxLength: 64 },
          gameObjectId: { type: ['string', 'null'], maxLength: 64 },
          status: { type: 'string', minLength: 1, maxLength: 80 },
          artifactDigest: { type: ['string', 'null'], minLength: 64, maxLength: 64 }
        } }
      }, required: ['assetId','expectedAssetSha256','requirements','observations','nextChanges'], additionalProperties: false },
      execute: async ({ assetId, expectedAssetSha256, requirements, observations, nextChanges, constructionTarget = null }) => {
        for (const [items,min] of [[requirements,1],[observations,0],[nextChanges,1]]) {
          if (!Array.isArray(items) || items.length < min || items.length > 24 || items.some(x => typeof x !== 'string' || !x.trim() || x.length > 500)) fail('REVISION_BRIEF_INVALID');
        }
        const asset = await projectCoordinator.getProjectAsset({ projectId, assetId });
        const read = readProjectAssetBytes(projectCoordinator, projectId, bucket);
        if (!asset || asset.contentType !== 'model/gltf-binary' || !read || asset.sha256 !== expectedAssetSha256 || createHash('sha256').update(await read(asset)).digest('hex') !== expectedAssetSha256) fail('REVISION_BRIEF_BASELINE_MISMATCH');
        const recorded = constructionTarget && constructionTarget.assetId === assetId && constructionTarget.sha256 === expectedAssetSha256 &&
          typeof constructionTarget.status === 'string' && constructionTarget.status
          ? ['Playtest recorded ' + constructionTarget.status + ' for asset ' + assetId + ' sha256 ' + expectedAssetSha256 +
            (constructionTarget.gameObjectId ? ' on ' + constructionTarget.gameObjectId : '') +
            (constructionTarget.artifactDigest ? ' artifact ' + constructionTarget.artifactDigest : '') + '.']
          : [];
        const grounded = [...recorded, ...observations.filter(item => !recorded.includes(item))].slice(0, 24);
        const brief = { schema: 'nyaninja-revision-brief/v1', projectId, assetId, baselineSha256: expectedAssetSha256, requirements, observations: grounded, nextChanges, assessment: recorded.length ? 'playtest_recorded' : 'operator_authored', improvement: 'not_verified', ...(recorded.length ? { constructionTarget } : {}) };
        const content = JSON.stringify(brief);
        const sha256 = createHash('sha256').update(content).digest('hex');
        const path = 'assets/construction/brief-' + sha256 + '.json';
        const files = await projectCoordinator.listWorkspaceFiles();
        if (!files.some(f => f.path === path)) await projectCoordinator.writeWorkspaceFile({ path, content, expectedSha256: null, ...(typeof getMissionRunFence === 'function' ? { missionRunFence: getMissionRunFence() } : {}) });
        const stored = await projectCoordinator.readWorkspaceFile({ path, offset: 0, maxChars: 1 });
        if (stored?.sha256 !== sha256) fail('REVISION_BRIEF_STORAGE_MISMATCH');
        return { status: 'passed', path, sha256, baselineSha256: expectedAssetSha256, continueMission: true, improvement: 'not_verified' };
      }
    },
    {
      name: 'chat_asset_compare_revisions',
      description: 'Compare two exact stored GLB revisions using verified bytes. Reports structural changes and animation additions/removals, not artistic improvement. Use the baseline and candidate IDs from the current project.',
      risk: 'read',
      version: '1.0.0',
      capabilities: ['workspace.read'],
      effects: [],
      inputSchema: {
        type: 'object',
        properties: {
          baselineId: { type: 'string', minLength: 1, maxLength: 64 },
          candidateId: { type: 'string', minLength: 1, maxLength: 64 }
        },
        required: ['baselineId', 'candidateId'],
        additionalProperties: false
      },
      execute: async ({ baselineId, candidateId }) => {
        const assets = await projectCoordinator.listProjectAssets({ projectId });
        const read = readProjectAssetBytes(projectCoordinator, projectId, bucket);
        if (!read) fail('CHAT_ASSET_READ_UNAVAILABLE');
        const inspect = async id => {
          const asset = assets.find(item => item.assetId === id && item.contentType === 'model/gltf-binary');
          if (!asset) fail('CHAT_ASSET_NOT_FOUND');
          const bytes = await read(asset);
          const sha256 = createHash('sha256').update(bytes).digest('hex');
          if (sha256 !== asset.sha256) fail('CHAT_ASSET_HASH_MISMATCH');
          let motion;
          try { motion = inspectMotion(bytes); }
          catch (error) { motion = { status: 'not_run', reason: String(error?.message ?? 'MOTION_INSPECTION_FAILED').slice(0, 160) }; }
          return { assetId: id, sha256, motion: { status: motion.status, reason: motion.reason ?? null,
            clips: (motion.clips ?? []).map(clip => ({ name: clip.name, status: clip.status, duration: clip.duration, samples: clip.samples,
              targetCount: clip.metrics?.length ?? 0,
              accelerationPeaks: (clip.metrics ?? []).filter(metric => Number.isFinite(metric.peakAccelerationTime) && Number.isFinite(metric.peakAcceleration))
                .sort((a, b) => b.peakAcceleration - a.peakAcceleration).slice(0, 8)
                .map(metric => ({ node: metric.node, name: metric.name, timeSeconds: metric.peakAccelerationTime, acceleration: metric.peakAcceleration })) })) },
            report: inspectChatAssetGlb(bytes, { category: asset.kind === 'enemy' ? 'boss' : 'character', profile: 'generic' }) };
        };
        const baseline = await inspect(baselineId);
        const candidate = await inspect(candidateId);
        const unique = (clips, name) => clips.filter(clip => clip.name === name);
        const motionChanges = baseline.sha256 === candidate.sha256 ? [] : baseline.motion.clips.flatMap(baseClip => {
          const matches = unique(candidate.motion.clips, baseClip.name);
          if (typeof baseClip.name !== 'string' || unique(baseline.motion.clips, baseClip.name).length !== 1 || matches.length !== 1 ||
              baseClip.status !== 'measured' || matches[0].status !== 'measured') return [];
          const next = matches[0];
          return [{ clip: baseClip.name, baselineDuration: baseClip.duration, candidateDuration: next.duration,
            baselineTargets: baseClip.targetCount, candidateTargets: next.targetCount,
            baselineSampleIntervalSeconds: baseClip.duration / (baseClip.samples - 1),
            candidateSampleIntervalSeconds: next.duration / (next.samples - 1),
            timingMatched: baseClip.duration === next.duration && baseClip.samples === next.samples,
            targetCorrespondence: 'not_verified', baselinePeaks: baseClip.accelerationPeaks, candidatePeaks: next.accelerationPeaks }];
        });
        return { baseline, candidate, identical: baseline.sha256 === candidate.sha256,
          delta: { triangles: candidate.report.triangles - baseline.report.triangles,
            joints: candidate.report.joints - baseline.report.joints,
            addedClips: candidate.report.clips.filter(clip => !baseline.report.clips.includes(clip)),
            removedClips: baseline.report.clips.filter(clip => !candidate.report.clips.includes(clip)) },
          motionComparison: { status: motionChanges.length ? 'observed' : 'not_run', clips: motionChanges,
            matching: 'unique_clip_name_only',
            reason: baseline.sha256 === candidate.sha256 ? 'identical_revision' : motionChanges.length ? null : 'no_unambiguous_measured_clip_pair',
            causalConclusion: 'not_established', samplingLimit: 'short_events_may_be_missed',
            baselineSha256: baseline.sha256, candidateSha256: candidate.sha256,
            measurement: 'sampled_world_position_acceleration', quality: 'not_verified' },
          visualEvidence: 'not_run', improvement: 'not_verified' };
      }
    },
    {
      name: 'chat_asset_produce',
      description: 'Save or compare existing legacy recipe GLBs. Creation and modification are not available through this legacy Operator tool; use general construction. Original construction may use chat_asset_compile_graph or another authorized construction capability such as Blender. Inspect unsupported features and continuation signals before concluding the mission. For novel anatomy or geometry outside this factory, investigate other available construction capabilities instead of silently substituting an archetype. Stores a structurally passing model in the project inventory; revisions preserve the previous asset. Does not prove visual quality or gameplay.',
      risk: 'write',
      version: '1.0.0',
      capabilities: ['workspace.write'],
      effects: ['workspace.write'],
      inputSchema: {
        type: 'object',
        properties: {
          brief: { type: 'string', minLength: 1, maxLength: 1200 },
          action: { type: 'string', enum: ['save', 'compare', 'create', 'modify'] },
          recipePrototype: { type: 'boolean', description: 'Explicit owner-requested legacy recipe prototype only; never use as a substitute for open-ended construction.' }
        },
        required: ['brief', 'action'],
        additionalProperties: false
      },
      execute: async ({ brief, action, recipePrototype }) => {
        if (typeof brief !== 'string' || !ACTIONS.has(action)) fail('CHAT_ASSET_PRODUCE_INPUT_INVALID');
        if (action === 'create' || action === 'modify') return {
          status: 'not_run', reason: 'GENERAL_CONSTRUCTION_PREFERRED', chatAsset: null, continueMission: true,
          answer: 'Use chat_asset_compile_graph for original construction, or another suitable available construction capability. Legacy recipe construction is isolated from the general Operator path.'
        };
        return run({ brief, action });
      }
    },
    {
      name: 'chat_asset_bind',
      description: 'For root project.godot pass candidateId and candidateSha256 from a stored GLB receipt to create a reusable PackedScene. Place it in the intended scene separately. For HTML bind the focused stored chat GLB into the open game workspace by exact hash. Merges into assets/bound-models.json without dropping earlier models, writes bound-model.js, and loads that binder from index.html. The loader checks SHA-256. A named project that does not match the open workspace is refused. Binding is not gameplay proof; the receipt stays gameplay: not_run.',
      risk: 'write',
      version: '1.1.0',
      capabilities: ['workspace.write'],
      effects: ['workspace.write'],
      inputSchema: {
        type: 'object',
        properties: {
          brief: { type: 'string', minLength: 1, maxLength: 1200 },
          candidateId: { type: 'string', pattern: '^candidate-[a-f0-9]{32}$' },
          candidateSha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
          project: { type: 'string', minLength: 1, maxLength: 40 }
        },
        required: ['brief'],
        additionalProperties: false
      },
      execute: async ({ brief, project = null, candidateId, candidateSha256 }) => {
        if (typeof brief !== 'string' || brief.length < 1) fail('CHAT_ASSET_BIND_INPUT_INVALID');
        return run({ brief, action: 'use', project, candidateId, candidateSha256 });
      }
    }
  ];
}
