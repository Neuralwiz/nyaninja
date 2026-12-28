/**
 * Deterministic real-Blender construction acceptance through the existing
 * application tools. Zero paid model calls. Not an autonomous xAI trial.
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile, rm, readFile, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalBlenderRunner } from '../src/adapters/blender/local-blender-runner.mjs';
import { createApplicationBridgeTools } from '../src/core/application-bridge-tools.mjs';
import { compileConstructionOperations, deriveCreativeGeometryStructure } from '../src/core/creative-geometry-structure.mjs';
import { selectCreativeConstructionMethod } from '../src/core/creative-construction-method.mjs';
import { verifyStructuralRequirements } from '../src/core/creative-structural-verification.mjs';
import { compareVisualCandidates } from '../src/core/creative-visual-observation.mjs';
import { inspectChatAssetGlb } from '../src/core/chat-asset-doctor.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifactDir = process.env.NYANINJA_BLENDER_ARTIFACT_DIR || '/opt/cursor/artifacts/autonomous-construction';
const TREE = 'Bygg ett originaldesignat gående träd med fyra sammanhängande rotben, tre lyktor upphängda i kedjor, naturlig förgrening, avancerat barkmaterial och en tydlig fantasysilhuett. Skapa och rendera modellen och verifiera att alla geometriska krav uppfylls.';
const GANTRY = 'Build an original articulated multi-legged mechanical gantry: a steel deck, four support legs that must reach the ground, two hanging payloads suspended on chains under the arch, the payloads must not intersect the arch, and all parts must stay connected. Render and verify.';

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function copyIfPresent(from, to) {
  try {
    await copyFile(from, to);
    return true;
  } catch {
    return false;
  }
}

async function runBrief(id, brief) {
  const workspace = path.join(repoRoot, 'artifacts/autonomous-construction', id);
  const out = path.join(artifactDir, id);
  await rm(workspace, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true });
  await mkdir(out, { recursive: true });
  const localBlender = createLocalBlenderRunner({
    workspace,
    scriptPath: path.join(repoRoot, 'src/core/blender-bridge.py')
  });
  const tools = Object.fromEntries(createApplicationBridgeTools({
    localBlender,
    projectId: 'autonomous-construction',
    missionRequirements: brief
  }).map(tool => [tool.name, tool]));

  const discovered = await tools.application_discover.execute({});
  if (discovered.applications.find(item => item.applicationId === 'blender')?.available !== true) {
    throw new Error('BLENDER_UNAVAILABLE');
  }
  const structure = deriveCreativeGeometryStructure(brief);
  const method = selectCreativeConstructionMethod({ requirements: brief, blenderAvailable: true });
  const compiled = compileConstructionOperations({
    requirements: brief,
    algorithms: method.geometryAlgorithms?.parts ?? []
  });
  if (compiled.recipeUsed !== false) throw new Error('RECIPE_USED');
  if (!compiled.operations.some(item => item.op === 'build_skeleton')) throw new Error('SKELETON_OPERATOR_MISSING');

  const constructed = await tools.application_invoke.execute({
    applicationId: 'blender',
    useDiscoveredComposition: true
  });
  if (constructed.status !== 'ok') throw new Error('CONSTRUCT_FAILED:' + JSON.stringify(constructed).slice(0, 800));

  const observed = await tools.application_observe.execute({});
  const visual = await tools.application_visual_observe.execute({
    views: ['hero', 'three-quarter', 'ground', 'closeup']
  });
  if (visual.status !== 'ok' && visual.status !== 'measured') {
    throw new Error('VISUAL_OBSERVE_FAILED:' + JSON.stringify(visual).slice(0, 500));
  }

  const beforeDefects = visual.visual?.defects ?? [];
  const repairOps = (visual.repair?.operations ?? [])
    .filter(item => item?.op && item.op !== 'unify_manifold' && item.op !== 'transform')
    .slice(0, 4);
  let keptRepair = false;
  let afterVisual = visual;
  if (repairOps.length) {
    const repaired = await tools.application_invoke.execute({
      applicationId: 'blender',
      operations: repairOps
    });
    if (repaired.status === 'ok') {
      afterVisual = await tools.application_visual_observe.execute({
        views: ['hero', 'three-quarter', 'ground', 'closeup']
      });
      const comparison = compareVisualCandidates({
        baseline: visual.visual,
        candidate: afterVisual.visual
      });
      const preserved = (observed.observation?.objects ?? [])
        .filter(item => item.type === 'MESH')
        .every(item => (afterVisual.observation?.objects ?? []).some(next => next.name === item.name));
      keptRepair = comparison.improved === true && preserved;
      if (!keptRepair) {
        await tools.application_invoke.execute({
          applicationId: 'blender',
          resetScene: true,
          operations: compiled.operations
        });
        afterVisual = visual;
      }
    }
  }

  const exported = await tools.application_invoke.execute({
    applicationId: 'blender',
    operations: [
      { op: 'export_glb', args: { path: 'assets/application/export.glb' } },
      { op: 'save_blend', args: { path: 'assets/application/scene.blend' } },
      { op: 'verify_structure', args: compiled.operations.find(item => item.op === 'verify_structure')?.args ?? { name: 'Body' } },
      { op: 'inspect', args: {} }
    ]
  });
  if (exported.status !== 'ok') throw new Error('EXPORT_FAILED:' + JSON.stringify(exported).slice(0, 500));

  const glbPath = path.join(workspace, 'assets/application/export.glb');
  const blendPath = path.join(workspace, 'assets/application/scene.blend');
  const glbBytes = await readFile(glbPath);
  const blendBytes = await readFile(blendPath);
  const doctor = inspectChatAssetGlb(glbBytes);
  const verification = verifyStructuralRequirements({
    requirements: brief,
    observation: {
      ...exported.observation,
      geometryMeasurements: exported.observation?.geometryMeasurements ?? observed.observation?.geometryMeasurements
    },
    glbSha256: sha256(glbBytes)
  });

  await copyIfPresent(blendPath, path.join(out, 'scene.blend'));
  await copyIfPresent(glbPath, path.join(out, 'export.glb'));
  for (const view of ['hero', 'three-quarter', 'ground', 'closeup']) {
    await copyIfPresent(path.join(workspace, 'assets/application/renders', view + '.png'), path.join(out, view + '.png'));
  }

  const metrics = {
    id,
    brief,
    blenderVersion: constructed.observation ? constructed : null,
    discoveredOperations: discovered.blenderOperationCatalog?.operationNames ?? [],
    method: method.method,
    recipeUsed: false,
    structure,
    compiledOps: compiled.operations.map(item => item.op),
    verification,
    doctor,
    visualDefectsBefore: beforeDefects,
    visualDefectsAfter: afterVisual.visual?.defects ?? [],
    keptRepair,
    blendSha256: sha256(blendBytes),
    glbSha256: sha256(glbBytes),
    renders: (afterVisual.renders ?? visual.renders ?? []).map(item => ({
      view: item.view,
      sha256: item.sha256,
      camera: item.camera ?? null
    })),
    visualQuality: 'not_run',
    autonomousXai: 'not_run'
  };
  await writeFile(path.join(out, 'metrics.json'), JSON.stringify(metrics, null, 2));
  return metrics;
}

await mkdir(artifactDir, { recursive: true });
const results = [];
for (const [id, brief] of [['walking-tree', TREE], ['mechanical-gantry', GANTRY]]) {
  results.push(await runBrief(id, brief));
}
const summary = {
  schema: 'nyaninja/autonomous-construction-acceptance/v1',
  paidModelCalls: 0,
  autonomousXai: 'not_run',
  visualQuality: 'not_run',
  results: results.map(item => ({
    id: item.id,
    method: item.method,
    verification: item.verification?.status ?? 'not_run',
    glbSha256: item.glbSha256,
    blendSha256: item.blendSha256,
    keptRepair: item.keptRepair
  }))
};
await writeFile(path.join(artifactDir, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
