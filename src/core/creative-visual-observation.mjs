/**
 * Deterministic visual measurements of rendered Blender artifacts.
 * Independent multimodal assessment stays not_run unless a separate assessor ran.
 * Triangle count is never treated as visual quality.
 */
import { createHash } from 'node:crypto';
import { decodeRaster } from './game-asset-raster-tools.mjs';

export const CREATIVE_VISUAL_SCHEMA = 'nyaninja/creative-visual-observation/v1';
const SHA256 = /^[a-f0-9]{64}$/;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function luma(r, g, b) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Projected mesh bounds from the renderer, in normalized image coordinates. */
const validBounds = b => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite) && b[0] <= b[2] && b[1] <= b[3];

function projectedSubjects(camera) {
  const rows = Array.isArray(camera?.subjects) ? camera.subjects.slice(0, 16) : [];
  if (!rows.length || rows.some(row => typeof row?.object !== 'string' || !validBounds(row.bounds))) return null;
  if (camera.subjectBounds != null && !validBounds(camera.subjectBounds)) return null;
  const boxes = camera.subjectBounds ? [camera.subjectBounds, ...rows.map(row => row.bounds)] : rows.map(row => row.bounds);
  const union = [Math.min(...boxes.map(b => b[0])), Math.min(...boxes.map(b => b[1])),
    Math.max(...boxes.map(b => b[2])), Math.max(...boxes.map(b => b[3]))];
  return { rows, union };
}

export async function measureRenderedView({
  bytes,
  view,
  sha256 = null,
  sceneDigest = null,
  camera = null,
  background = null
} = {}) {
  if (!bytes) {
    return Object.freeze({ view, status: 'not_run', reason: 'RENDER_BYTES_MISSING', visualQuality: 'not_run' });
  }
  const buffer = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = createHash('sha256').update(buffer).digest('hex');
  if (sha256 && sha256 !== digest) {
    return Object.freeze({ view, status: 'failed', reason: 'RENDER_HASH_MISMATCH', visualQuality: 'not_run' });
  }
  const image = await decodeRaster(buffer);
  const { width, height, data } = image;
  let subject = 0;
  let edge = 0;
  let boundary = 0;
  let facet = 0;
  let minX = width, minY = height, maxX = 0, maxY = 0;
  let contrastSum = 0;
  let subjectLumaSum = 0;
  let subjectLumaSq = 0;
  const corners = [0, (width - 1) * 4, (height - 1) * width * 4, ((height * width) - 1) * 4];
  const bg = [0, 1, 2].map(channel => Math.round(corners.reduce((sum, index) => sum + data[index + channel], 0) / corners.length));
  if (Array.isArray(background) && background.length === 3 && bg.every((value, index) => Math.abs(value - background[index]) < 8)) {
    bg[0] = background[0]; bg[1] = background[1]; bg[2] = background[2];
  }
  const projected = projectedSubjects(camera);
  const window = projected ? {
    x0: Math.max(0, Math.floor(projected.union[0] * width)), y0: Math.max(0, Math.floor(projected.union[1] * height)),
    x1: Math.min(width - 1, Math.ceil(projected.union[2] * width)), y1: Math.min(height - 1, Math.ceil(projected.union[3] * height))
  } : null;
  // Inside a projected window the studio stage varies by row, so each row is
  // compared with the stage pixels just outside the window.
  const rowBackground = y => {
    if (!window) return bg;
    const samples = [window.x0 - 2, window.x1 + 2].filter(x => x >= 0 && x < width).map(x => (y * width + x) * 4);
    if (!samples.length) return bg;
    return [0, 1, 2].map(channel => samples.reduce((sum, index) => sum + data[index + channel], 0) / samples.length);
  };
  for (let y = 0; y < height; y++) {
    const inRow = !window || (y >= window.y0 && y <= window.y1);
    const back = inRow ? rowBackground(y) : bg;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const dr = Math.abs(data[i] - back[0]);
      const dg = Math.abs(data[i + 1] - back[1]);
      const db = Math.abs(data[i + 2] - back[2]);
      const lit = luma(data[i], data[i + 1], data[i + 2]);
      contrastSum += lit;
      if (inRow && (!window || (x >= window.x0 && x <= window.x1)) && dr + dg + db > 36) {
        subject++;
        subjectLumaSum += lit;
        subjectLumaSq += lit * lit;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (x === 0 || y === 0 || x === width - 1 || y === height - 1) edge++;
        const right = x + 1 < width ? ((y * width + x + 1) * 4) : i;
        const down = y + 1 < height ? (((y + 1) * width + x) * 4) : i;
        const neighbor = Math.abs(lit - luma(data[right], data[right + 1], data[right + 2]))
          + Math.abs(lit - luma(data[down], data[down + 1], data[down + 2]));
        if (neighbor > 28) facet++;
        const leftBg = x === 0 || (window && x === window.x0) || Math.abs(data[i - 4] - back[0]) + Math.abs(data[i - 3] - back[1]) + Math.abs(data[i - 2] - back[2]) <= 36;
        if (leftBg) boundary++;
      }
    }
  }
  const pixels = width * height;
  const occupancy = subject / pixels;
  const cropped = projected
    ? projected.union[0] < 0 || projected.union[1] < 0 || projected.union[2] > 1 || projected.union[3] > 1
    : edge > 0;
  const projectedArea = window ? Math.max(0, window.x1 - window.x0 + 1) * Math.max(0, window.y1 - window.y0 + 1) / pixels : 0;
  // A projected subject that blends into the stage is low contrast, not absent.
  const lowContrast = Boolean(projected) && occupancy < 0.01 && projectedArea >= 0.01;
  const empty = occupancy < 0.01 && !lowContrast;
  const meanSubject = subject ? subjectLumaSum / subject : 0;
  const variance = subject ? Math.max(0, subjectLumaSq / subject - meanSubject * meanSubject) : 0;
  const silhouetteComplexity = subject ? boundary / Math.sqrt(subject) : 0;
  const facetScore = subject ? facet / subject : 0;
  const internalVariation = Math.sqrt(variance);
  const bbox = subject ? {
    x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1
  } : null;
  return Object.freeze({
    schema: 'nyaninja/creative-visual-view/v1',
    view: String(view ?? 'unknown').slice(0, 32),
    status: empty ? 'failed' : 'measured',
    sha256: digest,
    sceneDigest: SHA256.test(sceneDigest ?? '') ? sceneDigest : null,
    camera: isRecord(camera) ? camera : null,
    ...(projected ? { subjectMask: 'projected_bounds' } : {}),
    width,
    height,
    occupancy: Number(occupancy.toFixed(4)),
    cropped,
    empty,
    ...(lowContrast ? { lowContrast } : {}),
    silhouetteComplexity: Number(silhouetteComplexity.toFixed(4)),
    internalVariation: Number(internalVariation.toFixed(3)),
    facetScore: Number(facetScore.toFixed(4)),
    meanLuma: Number((contrastSum / pixels).toFixed(3)),
    subjectBounds: bbox,
    triangleCountUsedAsQuality: false,
    visualQuality: 'not_run',
    independentVisualAssessment: 'not_run'
  });
}

export async function observeCreativeVisuals({
  renders = [],
  sceneDigest = null,
  objects = [],
  readBytes
} = {}) {
  if (typeof readBytes !== 'function') {
    return Object.freeze({
      schema: CREATIVE_VISUAL_SCHEMA,
      status: 'not_run',
      reason: 'RENDER_READER_UNAVAILABLE',
      views: Object.freeze([]),
      visualQuality: 'not_run'
    });
  }
  const views = [];
  for (const render of Array.isArray(renders) ? renders.slice(0, 12) : []) {
    const bytes = await readBytes(render.path);
    views.push(await measureRenderedView({
      bytes,
      view: render.view,
      sha256: render.sha256,
      sceneDigest,
      camera: render.camera ?? null
    }));
  }
  const measured = views.filter(view => view.status === 'measured');
  const meshNames = (Array.isArray(objects) ? objects : []).filter(item => item?.type === 'MESH').map(item => item.name);
  const defects = [];
  const closeViews = new Set(['closeup', 'material']);
  for (const view of views) {
    if (view.empty) defects.push({ kind: 'empty_silhouette', view: view.view, objects: meshNames.slice(0, 8) });
    if (view.cropped && !closeViews.has(view.view)) {
      const outside = projectedSubjects(view.camera)?.rows.filter(({ bounds: b }) => b[0] < 0 || b[1] < 0 || b[2] > 1 || b[3] > 1).map(row => row.object);
      defects.push({ kind: 'cropped_presentation', view: view.view, objects: (outside?.length ? outside : meshNames).slice(0, 8) });
    }
    // A slender subject that already spans the frame is framed; scaling it up would crop it.
    const span = projectedSubjects(view.camera)?.union;
    const spansFrame = span && Math.max(span[2] - span[0], span[3] - span[1]) >= 0.6;
    if (view.lowContrast) {
      defects.push({ kind: 'low_subject_contrast', view: view.view, occupancy: view.occupancy, objects: meshNames.slice(0, 8) });
    } else if (view.status === 'measured' && view.occupancy < 0.04 && !spansFrame) {
      defects.push({ kind: 'weak_silhouette', view: view.view, occupancy: view.occupancy });
    }
    if (view.status === 'measured' && view.meanLuma < 8) {
      defects.push({ kind: 'underexposed_presentation', view: view.view });
    }
    if (view.status === 'measured' && !view.lowContrast && view.silhouetteComplexity < 0.8) {
      defects.push({
        kind: 'low_silhouette_complexity',
        view: view.view,
        silhouetteComplexity: view.silhouetteComplexity,
        objects: meshNames.slice(0, 8)
      });
    }
    if (view.status === 'measured' && view.facetScore > 0.22) {
      defects.push({ kind: 'faceted_surface', view: view.view, facetScore: view.facetScore, objects: meshNames.slice(0, 8) });
    }
    if (view.status === 'measured' && !view.lowContrast && view.internalVariation < 4) {
      defects.push({
        kind: 'flat_surface_response',
        view: view.view,
        internalVariation: view.internalVariation,
        objects: meshNames.slice(0, 8)
      });
    }
  }
  for (const mesh of (Array.isArray(objects) ? objects : []).filter(item => item?.type === 'MESH' && item.hide !== true)) {
    if (mesh.shadeSmooth === false && Number(mesh.polygons) > 0) {
      defects.push({ kind: 'faceted_surface', object: mesh.name, objects: [mesh.name] });
    }
  }
  return Object.freeze({
    schema: CREATIVE_VISUAL_SCHEMA,
    status: views.length ? (measured.length ? 'measured' : 'failed') : 'not_run',
    sceneDigest: SHA256.test(sceneDigest ?? '') ? sceneDigest : null,
    views: Object.freeze(views),
    defects: Object.freeze(defects.slice(0, 16)),
    visualQuality: 'not_run',
    independentVisualAssessment: 'not_run',
    generatorAttestation: false
  });
}

export function compareVisualCandidates({ baseline = null, candidate = null } = {}) {
  if (!baseline || !candidate || baseline.status !== 'measured' || candidate.status !== 'measured') {
    return Object.freeze({ status: 'not_run', reason: 'VISUAL_MEASUREMENT_INCOMPLETE', improved: null });
  }
  const shared = new Set((baseline.views ?? []).map(view => view.view).filter(view => (candidate.views ?? []).some(item => item.view === view)));
  if ((baseline.views ?? []).some(view => shared.has(view.view) &&
      (view.subjectMask ?? null) !== (candidate.views.find(item => item.view === view.view).subjectMask ?? null))) {
    return Object.freeze({ status: 'not_run', reason: 'VISUAL_MEASUREMENT_METHOD_CHANGED', improved: null });
  }
  const baseViews = (baseline.views ?? []).filter(view => shared.has(view.view));
  const candViews = (candidate.views ?? []).filter(view => shared.has(view.view));
  const baseOcc = average(baseViews.map(view => view.occupancy).filter(Number.isFinite));
  const candOcc = average(candViews.map(view => view.occupancy).filter(Number.isFinite));
  const baseComplexity = average(baseViews.map(view => view.silhouetteComplexity).filter(Number.isFinite));
  const candComplexity = average(candViews.map(view => view.silhouetteComplexity).filter(Number.isFinite));
  const baseFacet = average(baseViews.map(view => view.facetScore).filter(Number.isFinite));
  const candFacet = average(candViews.map(view => view.facetScore).filter(Number.isFinite));
  const baseDefects = (Array.isArray(baseline.defects) ? baseline.defects : []).filter(defect => !defect.view || shared.has(defect.view)).length;
  const candDefects = (Array.isArray(candidate.defects) ? candidate.defects : []).filter(defect => !defect.view || shared.has(defect.view)).length;
  const comparableFraming = Math.abs(candOcc - baseOcc) <= 0.2;
  const measuredDefectsReduced = candDefects < baseDefects;
  const measuredDefectsIncreased = candDefects > baseDefects;
  const facetScoreDelta = Number((candFacet - baseFacet).toFixed(4));
  const occupancyDelta = Number((candOcc - baseOcc).toFixed(4));
  const surfaceBecameMoreFaceted = Number.isFinite(facetScoreDelta) && facetScoreDelta > 0.05;
  const silhouetteCollapsed = Number.isFinite(occupancyDelta) && occupancyDelta < -0.15;
  const baselineHashes = Object.freeze(baseViews.map(view => view.sha256).filter(hash => SHA256.test(hash ?? '')));
  const candidateHashes = Object.freeze(candViews.map(view => view.sha256).filter(hash => SHA256.test(hash ?? '')));
  const unchangedPixels = baselineHashes.length > 0 && baselineHashes.length === candidateHashes.length &&
    baselineHashes.every((hash, index) => hash === candidateHashes[index]);
  return Object.freeze({
    status: 'measured',
    baselineDefects: baseDefects,
    candidateDefects: candDefects,
    occupancyDelta,
    silhouetteComplexityDelta: Number((candComplexity - baseComplexity).toFixed(4)),
    facetScoreDelta,
    comparableFraming,
    measuredDefectsReduced,
    measuredDefectsIncreased,
    surfaceBecameMoreFaceted,
    silhouetteCollapsed,
    improved: measuredDefectsReduced,
    regressed: measuredDefectsIncreased || surfaceBecameMoreFaceted || silhouetteCollapsed,
    unchangedPixels,
    baselineRenderSha256: baselineHashes,
    candidateRenderSha256: candidateHashes,
    telemetryOnly: true,
    improvedIsNotVisualQuality: true,
    visualQuality: 'not_run',
    independentVisualAssessment: 'not_run',
    aaaClaim: false
  });
}

function average(values) {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
