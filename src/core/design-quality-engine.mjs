/**
 * Unified design quality projection. Layers stay separate:
 * static source, rendered measurement, functional verification,
 * accessibility, and aesthetic review. No layer can promote another.
 * Heuristic findings are not aesthetic truth.
 */
import { analyzeDesignSource } from './design-source-analysis.mjs';
import { webDesignFindings } from './web-design-audit.mjs';
import { groundDesignObservations } from './visual-grounding.mjs';
import { designIdentityFromBrief } from './design-identity.mjs';
import { discoverFrontendLaboratoryTools } from './frontend-laboratory-tools.mjs';

export const DESIGN_QUALITY_SCHEMA = 'nyaninja/design-quality-engine/v1';

function layer(status, extra = {}) {
  return Object.freeze({ status, ...extra });
}

export function evaluateDesignQuality({
  files = [],
  renderedAudits = [],
  productReality = null,
  screenshotDigest = null,
  artifactDigest = null,
  workspaceRevision = null,
  aestheticReview = null
} = {}) {
  const source = files.length ? analyzeDesignSource({ files }) : analyzeDesignSource({ files: [] });
  const renderedList = (Array.isArray(renderedAudits) ? renderedAudits : [])
    .filter(item => item && item.design && typeof item.design === 'object');
  const rendered = renderedList.length ? webDesignFindings(renderedList) : null;
  const observations = renderedList.flatMap(item => Array.isArray(item.design.observations) ? item.design.observations.map(observation => ({
    ...observation, viewport: item.design.viewport?.width ?? item.profile
  })) : []);
  const grounding = groundDesignObservations({
    observations, screenshotDigest, artifactDigest, workspaceRevision,
    viewport: renderedList[0]?.design?.viewport?.width ?? null, files
  });
  const functionalStatus = !productReality ? 'not_run'
    : ['passed', 'failed', 'partial', 'not_run'].includes(productReality.status) ? productReality.status
    : 'unknown';
  const accessibilityIssues = [
    ...(source.findings ?? []).filter(item => /ALT|UNLABELED|VIEWPORT|H1|HEADING/.test(item.code)),
    ...(rendered?.issues ?? []).filter(item => /CONTRAST|TOUCH|ALT|H1|TEXT_TOO_SMALL/.test(item.code))
  ];
  const contrastUnknown = renderedList.some(item => (item.design.contrast?.unknownBackground ?? item.design.contrast?.unmeasured ?? 0) > 0);
  const aesthetic = aestheticReview && aestheticReview.screenshotDigest === screenshotDigest && screenshotDigest
    ? layer('reviewed', { verdict: aestheticReview.verdict ?? 'unknown', score: null })
    : layer(screenshotDigest ? 'not_assessed' : 'not_run', { score: null, reason: screenshotDigest ? 'MODEL_REVIEW_REQUIRED' : 'SCREENSHOT_MISSING' });

  const staticLayer = source.status === 'not_run'
    ? layer('not_run', { reason: source.reason, findings: [] })
    : layer(source.findings.length ? 'issues_found' : source.status, { findings: source.findings, facts: source.facts, contrastUnknown: source.contrast?.unknown ?? 0 });
  const renderedLayer = !rendered
    ? layer('not_run', { reason: 'RENDERED_AUDIT_MISSING', findings: [] })
    : layer(rendered.ok && !contrastUnknown ? 'passed' : rendered.issues.length ? 'issues_found' : 'unknown', {
      findings: rendered.issues, summary: rendered.summary, contrastUnknown
    });
  const functionalLayer = layer(functionalStatus, { authority: 'product_reality' });
  const accessibilityLayer = layer(
    !rendered && source.status === 'not_run' ? 'not_run' : accessibilityIssues.length ? 'issues_found' : contrastUnknown ? 'unknown' : 'no_obvious_issues',
    { findings: accessibilityIssues.slice(0, 12), conformance: 'not_certified' }
  );

  const blocking = [staticLayer, renderedLayer, functionalLayer, accessibilityLayer]
    .some(item => item.status === 'issues_found' || item.status === 'failed');
  const unknown = [staticLayer, renderedLayer, functionalLayer, accessibilityLayer, aesthetic]
    .some(item => ['not_run', 'unknown', 'not_assessed'].includes(item.status));

  return Object.freeze({
    schema: DESIGN_QUALITY_SCHEMA,
    status: blocking ? 'issues_found' : unknown ? 'incomplete' : 'measured',
    layers: {
      staticSource: staticLayer,
      rendered: renderedLayer,
      functional: functionalLayer,
      accessibility: accessibilityLayer,
      aesthetic
    },
    grounding,
    aestheticScore: null,
    note: 'Layers are independent. A passing rendered audit is not aesthetic proof. Unknown or unmeasured properties stay unknown.'
  });
}

export function sourceFilesFromSnapshot(files = []) {
  return (Array.isArray(files) ? files : [])
    .filter(file => file && typeof file.path === 'string' && typeof file.content === 'string')
    .map(file => ({ path: file.path, content: file.content, sha256: file.sha256 ?? null }));
}

export function attachDesignQualityToBrowserEvidence({
  browserEvidence = null, files = [], productReality = null, workspaceRevision = null,
  goal = '', projectId = null
} = {}) {
  const sourceFiles = sourceFilesFromSnapshot(files);
  const renderedAudits = (Array.isArray(browserEvidence?.viewportAudits) ? browserEvidence.viewportAudits : [])
    .filter(item => item?.design && typeof item.design === 'object')
    .map(item => ({ profile: item.profile, design: item.design }));
  const packageFile = sourceFiles.find(file => /(^|\/)package\.json$/.test(file.path));
  const quality = evaluateDesignQuality({
    files: sourceFiles,
    renderedAudits,
    productReality,
    screenshotDigest: browserEvidence?.screenshotDigest ?? null,
    artifactDigest: browserEvidence?.artifactDigest ?? null,
    workspaceRevision
  });
  return Object.freeze({
    ...(browserEvidence && typeof browserEvidence === 'object' ? browserEvidence : { status: 'not_run' }),
    designQuality: quality,
    designIdentity: designIdentityFromBrief({
      goal, projectId, workspaceRevision,
      sourceDigest: quality.layers?.staticSource?.facts ? analyzeDesignSource({ files: sourceFiles }).sourceDigest : null
    }),
    frontendTools: discoverFrontendLaboratoryTools({ packageJson: packageFile?.content ?? null })
  });
}
