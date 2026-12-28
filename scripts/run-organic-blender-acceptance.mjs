#!/usr/bin/env node
/**
 * Deterministic, zero-credit Blender acceptance for organic surface quality.
 * Structural and visual measurements stay separate. A valid GLB is not AAA.
 */
import { createHash } from 'node:crypto';
import { mkdir, rm, writeFile, readFile, cp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import {
  compileConstructionOperations,
  compilePrimitiveConstructionOperations
} from '../src/core/creative-geometry-structure.mjs';
import { observeCreativeVisuals, compareVisualCandidates } from '../src/core/creative-visual-observation.mjs';
import { inspectChatAssetGlb } from '../src/core/chat-asset-doctor.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BRIEF = 'Build an original keelspore organism: a swollen keel, three tapering limbs, a translucent canopy above the keel, wet hide, and connected surfaces.';
const workspaceRoot = path.join(repoRoot, 'artifacts/organic-blender');
const artifactDir = process.env.NYANINJA_BLENDER_ARTIFACT_DIR || '/opt/cursor/artifacts/organic-blender';

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function structuralReport(observation, measurement) {
  const meshes = (observation?.objects ?? []).filter(item => item.type === 'MESH');
  const vertices = meshes.reduce((sum, item) => sum + (item.vertices ?? 0), 0);
  return {
    meshCount: meshes.length,
    namedParts: meshes.map(item => item.name),
    vertices,
    shadeSmooth: meshes.filter(item => item.shadeSmooth === true).length,
    materials: [...new Set(meshes.flatMap(item => item.materials ?? []))],
    connected: measurement?.connected?.connected === true,
    islands: (measurement?.instances ?? []).map(item => ({ name: item.name, islands: item.islands, vertices: item.vertices }))
  };
}

async function runCandidate({ label, operations }) {
  const workspace = path.join(workspaceRoot, label);
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true });
  const blender = createLocalBlenderRunner({
    workspace,
    scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
  });
  const constructed = await blender.run({
    schema: 'nyaninja/blender-bridge-request/v1',
    resetScene: true,
    operations: [
      { op: 'reset_scene', args: {} },
      ...operations.filter(item => !['reset_scene', 'inspect', 'measure_geometry', 'add_camera', 'add_light', 'export_glb'].includes(item.op)),
      { op: 'add_camera', args: { name: 'Camera', location: [3.1, -3.1, 1.9], lookAt: [0, 0, 0.7] } },
      { op: 'add_light', args: { name: 'Sun', kind: 'SUN', location: [4, -2, 5] } },
      { op: 'measure_geometry', args: {} },
      { op: 'save_blend', args: { path: 'assets/application/scene.blend' } },
      { op: 'inspect', args: {} }
    ]
  });
  if (constructed.status !== 'ok') {
    throw new Error(label + '_CONSTRUCT_FAILED:' + JSON.stringify(constructed).slice(0, 800));
  }
  const rendered = await blender.run({
    schema: 'nyaninja/blender-bridge-request/v1',
    resumeBlend: 'assets/application/scene.blend',
    operations: [
      { op: 'render_views', args: { views: ['front', 'side', 'three-quarter', 'silhouette'], width: 256, height: 256, samples: 6 } },
      { op: 'export_glb', args: { path: 'assets/application/export.glb' } },
      { op: 'inspect', args: {} }
    ]
  });
  if (rendered.status !== 'ok') {
    throw new Error(label + '_RENDER_FAILED:' + JSON.stringify(rendered).slice(0, 800));
  }
  const observation = constructed.result.observation;
  const measurement = constructed.result.receipts.find(item => item.op === 'measure_geometry')?.output ?? null;
  const renders = rendered.result.receipts.find(item => item.op === 'render_views')?.output?.renders ?? [];
  const visual = await observeCreativeVisuals({
    renders,
    sceneDigest: rendered.result.observation.sceneDigest,
    objects: observation.objects,
    readBytes: relative => blender.readBytes(relative)
  });
  const glb = await blender.readBytes('assets/application/export.glb');
  const doctor = inspectChatAssetGlb(glb);
  const out = path.join(artifactDir, label);
  await mkdir(out, { recursive: true });
  for (const render of renders) {
    const bytes = await blender.readBytes(render.path);
    if (bytes) await writeFile(path.join(out, render.view + '.png'), bytes);
  }
  if (glb) await writeFile(path.join(out, 'export.glb'), glb);
  return {
    label,
    structural: structuralReport(observation, measurement),
    visual,
    doctor: {
      status: doctor.status,
      triangles: doctor.triangles,
      materials: doctor.checks?.materials ?? 'not_run',
      failures: doctor.failures ?? []
    },
    glbSha256: glb ? sha256(glb) : null,
    visualQuality: 'not_run',
    aaaClaim: false
  };
}

await rm(workspaceRoot, { recursive: true, force: true });
await mkdir(workspaceRoot, { recursive: true });
await mkdir(artifactDir, { recursive: true });

const blender = createLocalBlenderRunner({
  workspace: workspaceRoot,
  scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
});
const observed = await blender.observe();
if (observed.blenderAvailable !== true) throw new Error('BLENDER_UNAVAILABLE');

  const beforeOps = compilePrimitiveConstructionOperations({ requirements: BRIEF });
  const afterOps = compileConstructionOperations({ requirements: BRIEF, lod: 1 });
  const flatten = compiled => (compiled.batches ?? [compiled.operations]).flat();
  const before = await runCandidate({ label: 'before', operations: flatten(beforeOps) });
  const after = await runCandidate({ label: 'after', operations: flatten(afterOps) });
const visualComparison = compareVisualCandidates({ baseline: before.visual, candidate: after.visual });
  const structuralImproved = after.structural.vertices > before.structural.vertices * 4
    && after.structural.shadeSmooth >= before.structural.shadeSmooth
    && after.structural.materials.length > before.structural.materials.length;
  const occupancyAfter = (after.visual.views ?? []).filter(view => view.view !== 'silhouette')
    .reduce((sum, view) => sum + (view.occupancy ?? 0), 0) / 3;
const visualImproved = visualComparison.improved === true
  || (after.visual.views ?? []).some((view, index) => {
    const baseline = before.visual.views?.[index];
    return baseline && view.silhouetteComplexity > baseline.silhouetteComplexity;
  });

const receipt = {
  schema: 'nyaninja/organic-blender-acceptance/v1',
  brief: BRIEF,
  blenderVersion: observed.toolchain?.find(item => item.name === 'blender')?.version ?? null,
  before,
  after,
  visualComparison,
  structuralImproved,
  visualImproved,
  occupancyAfter: Number(occupancyAfter.toFixed(4)),
  glbValidDoesNotImplyAaa: before.doctor.status === 'passed' || after.doctor.status === 'passed',
  visualQuality: 'not_run',
  independentVisualAssessment: 'not_run',
  aaaClaim: false,
  recipeUsed: false
};
const encoded = JSON.stringify(receipt, null, 2) + '\n';
await writeFile(path.join(artifactDir, 'receipt.json'), encoded);
await writeFile(path.join(workspaceRoot, 'receipt.json'), encoded);
if (!structuralImproved || !visualImproved || occupancyAfter < 0.08) {
  console.error(encoded);
  throw new Error('ORGANIC_ACCEPTANCE_NO_MEASURED_IMPROVEMENT');
}
console.log(encoded);
