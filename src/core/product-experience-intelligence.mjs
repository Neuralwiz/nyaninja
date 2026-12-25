import { createHash } from 'node:crypto';
import { normalizeProjectPath, isSensitiveProjectPath } from '../policy/write-scope.mjs';
import { analyzeDesignSource } from './design-source-analysis.mjs';
import { discoverFrontendLaboratoryTools } from './frontend-laboratory-tools.mjs';

const SCHEMA = 'nyaninja/product-experience-intelligence/v1';
const MAX_FILES = 2400;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024;
const MAX_FILE_BYTES = 192 * 1024;
const TEXT_SOURCE = /\.(?:html?|css|scss|sass|less|js|jsx|mjs|cjs|ts|tsx|vue|svelte|astro|md|json)$/i;
const GENERATED = /(^|\/)(?:node_modules|\.git|dist|build|coverage|\.next|\.turbo|\.cache|vendor)(?:\/|$)/i;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const safePath = value => {
  try {
    const path = normalizeProjectPath(value);
    return path === value && !isSensitiveProjectPath(path) && !GENERATED.test(path);
  } catch { return false; }
};
const add = (items, kind, path, detail, count = null) => {
  items.push({ kind, path, detail: String(detail).slice(0, 360), ...(count === null ? {} : { count }) });
};
const countMatches = (source, pattern) => [...source.matchAll(pattern)].length;

/**
 * Deterministic source-level evidence for a web product. This discovers signals in the
 * repository; it does not prescribe a framework, template, design system or visual style.
 * Runtime appearance and usability must still be inspected in the compiled browser artifact.
 */
export async function inspectProductExperience({ files = [], readFile, maxFiles = MAX_FILES,
  maxBytes = MAX_TOTAL_BYTES } = {}) {
  if (!Array.isArray(files) || typeof readFile !== 'function' ||
      !Number.isSafeInteger(maxFiles) || maxFiles < 1 || maxFiles > MAX_FILES ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1024 || maxBytes > MAX_TOTAL_BYTES) {
    throw new Error('PRODUCT_EXPERIENCE_INPUT_INVALID');
  }
  const inventory = files.filter(file => file && safePath(file.path) &&
    Number.isSafeInteger(file.size) && file.size >= 0 &&
    /^[a-f0-9]{64}$/.test(file.sha256 ?? '') && TEXT_SOURCE.test(file.path))
    .map(file => ({ path: file.path, size: file.size, sha256: file.sha256 }))
    .sort((a, b) => a.path.localeCompare(b.path));
  if (inventory.length > maxFiles) throw new Error('PRODUCT_EXPERIENCE_FILE_LIMIT');

  const evidence = [], pages = [], stylesheets = [];
  const assets = files.filter(file => file && safePath(file.path) &&
    /\.(?:png|jpe?g|webp|avif|svg|gif|woff2?|ttf|otf)$/i.test(file.path))
    .map(file => ({ path: file.path, kind: /\.(?:woff2?|ttf|otf)$/i.test(file.path) ? 'font' : 'visual',
      ...(Number.isSafeInteger(file.size) ? { size: file.size } : {}),
      ...(typeof file.sha256 === 'string' ? { sha256: file.sha256 } : {}) }))
    .sort((a, b) => a.path.localeCompare(b.path));
  const signals = {
    semanticLandmarks: 0, headings: 0, primaryHeadings: 0, forms: 0, interactiveElements: 0,
    labelledControls: 0, controlsWithoutAccessibleName: 0, images: 0, imagesWithAlt: 0,
    imagesWithoutAlt: 0, designTokens: 0, mediaQueries: 0, fontDeclarations: 0,
    focusIndicators: 0, reducedMotionPreferences: 0, responsiveImageHints: 0,
    viewportMetadata: 0, descriptionMetadata: 0, lazyImageHints: 0
  };
  let inspectedBytes = 0, inspectedFiles = 0, truncated = false, integrityFailures = 0;
  const readContents = [];
  for (const file of inventory) {
    if (inspectedFiles >= maxFiles || inspectedBytes >= maxBytes) { truncated = true; break; }
    if (file.size > MAX_FILE_BYTES || inspectedBytes + file.size > maxBytes) { truncated = true; continue; }
    let offset = 0, content = '', readDigest = null, readFailed = false;
    try {
      while (offset <= file.size) {
        const result = await readFile({ path: file.path, offset, maxChars: Math.min(24000, file.size - offset + 1) });
        if (typeof result?.content !== 'string' || (result.sha256 && readDigest && result.sha256 !== readDigest)) {
          readFailed = true; break;
        }
        readDigest = result.sha256 ?? readDigest;
        content += result.content;
        if (result.nextOffset == null) break;
        if (!Number.isSafeInteger(result.nextOffset) || result.nextOffset <= offset ||
            result.nextOffset > file.size || result.content.length === 0) { readFailed = true; break; }
        offset = result.nextOffset;
      }
    } catch { readFailed = true; }
    if (readFailed) {
      add(evidence, 'read-incomplete', file.path, 'Source file could not be read completely');
      truncated = true;
      continue;
    }
    const bytes = new TextEncoder().encode(content);
    if (bytes.byteLength !== file.size || sha256(bytes) !== file.sha256 ||
        (readDigest && readDigest !== file.sha256)) {
      integrityFailures++;
      add(evidence, 'integrity-mismatch', file.path, 'Read source does not match the workspace inventory hash');
      continue;
    }
    inspectedBytes += bytes.byteLength;
    inspectedFiles++;
    readContents.push({ ...file, content });
  }

  for (const file of readContents) {
    const path = file.path, source = file.content, lower = path.toLowerCase();
    const isHtml = /\.(?:html?|jsx|tsx|astro|vue|svelte)$/i.test(path);
    const isCss = /\.(?:css|scss|sass|less)$/i.test(path);
    const isScript = /\.(?:js|jsx|mjs|cjs|ts|tsx|astro|vue|svelte)$/i.test(path);
    if (isHtml && (/(^|\/)index\.html$/i.test(path) || /(^|\/)(?:pages?|routes?|views?|app)\//i.test(path) || /<html\b/i.test(source))) {
      pages.push({ path, sha256: file.sha256, evidence: 'html-or-page-source' });
    }
    if (isCss) stylesheets.push({ path, sha256: file.sha256 });

    if (isHtml) {
      const landmarks = countMatches(source, /<(?:main|nav|header|footer|aside|article)\b|\brole\s*=\s*["'](?:main|navigation|banner|contentinfo|complementary|article)["']/gi);
      const headings = countMatches(source, /<h[1-6]\b/gi);
      const h1 = countMatches(source, /<h1\b/gi);
      const forms = countMatches(source, /<form\b/gi);
      const images = [...source.matchAll(/<img\b[^>]*>/gi)].map(match => match[0]);
      const controls = [...source.matchAll(/<(?:button|input|select|textarea|a)\b[^>]*>/gi)].map(match => match[0]);
      const fieldControls = controls.filter(tag => /^<(?:input|select|textarea)\b/i.test(tag));
      const withoutAlt = images.filter(tag => !/\balt\s*=/i.test(tag)).length;
      const ids = new Set([...source.matchAll(/\bid\s*=\s*["']([^"']+)["']/gi)].map(match => match[1]));
      const explicitLabelIds = new Set([...source.matchAll(/<label\b[^>]*\b(?:for|htmlFor)\s*=\s*["']([^"']+)["']/gi)].map(match => match[1]));
      const nestedLabelIds = new Set();
      for (const label of source.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label\s*>/gi)) {
        const nestedId = /\bid\s*=\s*["']([^"']+)["']/i.exec(label[1])?.[1];
        if (nestedId) nestedLabelIds.add(nestedId);
      }
      const eligibleFieldControls = fieldControls.filter(tag => !/\btype\s*=\s*["']hidden["']/i.test(tag));
      const namedControls = eligibleFieldControls.filter(tag => {
        const attr = name => { const match = [...tag.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].find(entry => entry[1].toLowerCase() === name); return (match?.[2] ?? match?.[3] ?? '').trim(); };
        if (attr('aria-label') || attr('title')) return true;
        const labelledBy = attr('aria-labelledby').split(/\s+/).filter(Boolean);
        if (labelledBy.length && labelledBy.every(id => ids.has(id))) return true;
        const id = attr('id');
        return Boolean(id && (explicitLabelIds.has(id) || nestedLabelIds.has(id)));
      }).length;
      signals.semanticLandmarks += landmarks;
      signals.headings += headings;
      signals.primaryHeadings += h1;
      signals.forms += forms;
      signals.interactiveElements += controls.length;
      signals.labelledControls += namedControls;
      signals.controlsWithoutAccessibleName += Math.max(0, eligibleFieldControls.length - namedControls);
      signals.images += images.length;
      signals.imagesWithoutAlt += withoutAlt;
      signals.imagesWithAlt += images.length - withoutAlt;
      signals.viewportMetadata += countMatches(source, /<meta\b[^>]*name\s*=\s*["']viewport["']/gi);
      signals.descriptionMetadata += countMatches(source, /<meta\b[^>]*name\s*=\s*["']description["']/gi);
      signals.lazyImageHints += countMatches(source, /\bloading\s*=\s*["']lazy["']/gi);
      if (landmarks) add(evidence, 'semantic-landmarks', path, 'Semantic page landmarks or landmark roles are present', landmarks);
      if (h1) add(evidence, 'primary-heading', path, 'Primary heading element is present', h1);
      if (withoutAlt) add(evidence, 'images-missing-alt', path, 'Image elements without an alt attribute were found', withoutAlt);
      if (eligibleFieldControls.length > namedControls) add(evidence, 'controls-name-review', path, 'Some form controls have no explicit accessible-name hint in source; associated labels and dynamic names need browser review', eligibleFieldControls.length - namedControls);
      if (/<meta\b[^>]*name\s*=\s*["']viewport["']/i.test(source)) add(evidence, 'viewport-metadata', path, 'Viewport metadata is present');
    }
    if (isCss) {
      const tokens = countMatches(source, /--[a-z_][\w-]*\s*:/gi);
      const media = countMatches(source, /@media\b/gi);
      const fonts = countMatches(source, /@font-face\b|\bfont-family\s*:/gi);
      const focus = countMatches(source, /:focus-visible|:focus\b/gi);
      const reduced = countMatches(source, /prefers-reduced-motion/gi);
      const responsiveImages = countMatches(source, /(?:max-width\s*:\s*100%|width\s*:\s*100%|object-fit\s*:|aspect-ratio\s*:)/gi);
      signals.designTokens += tokens;
      signals.mediaQueries += media;
      signals.fontDeclarations += fonts;
      signals.focusIndicators += focus;
      signals.reducedMotionPreferences += reduced;
      signals.responsiveImageHints += responsiveImages;
      if (tokens) add(evidence, 'design-tokens', path, 'CSS custom properties provide reusable design tokens', tokens);
      if (media) add(evidence, 'responsive-rules', path, 'Responsive media-query rules are present', media);
      if (focus) add(evidence, 'focus-states', path, 'Keyboard focus styling is present', focus);
      if (reduced) add(evidence, 'reduced-motion', path, 'Reduced-motion preferences are considered', reduced);
    }
    if (isScript && /(?:createBrowserRouter|Routes\b|route\s*[:=]|path\s*:\s*["']\/|pages\/|app\/)/i.test(source)) {
      add(evidence, 'route-source-hint', path, 'Potential route or navigation declaration; confirm actual routes at runtime');
    }
  }

  const pagePaths = [...new Set(pages.map(item => item.path))].sort();
  const body = {
    schema: SCHEMA,
    status: integrityFailures ? 'incomplete' : truncated ? 'partial' : inspectedFiles ? 'inspected' : 'unknown',
    inventory: {
      candidateFiles: inventory.length, inspectedFiles, inspectedBytes,
      sourceManifestSha256: sha256(JSON.stringify(inventory.map(({ path, size, sha256: hash }) => ({ path, size, sha256: hash }))))
    },
    productSurface: {
      pageCandidates: pages.sort((a, b) => a.path.localeCompare(b.path)),
      stylesheetCandidates: stylesheets.sort((a, b) => a.path.localeCompare(b.path)),
      routeHints: evidence.filter(item => item.kind === 'route-source-hint'),
      visualAssets: assets.sort((a, b) => a.path.localeCompare(b.path))
    },
    signals,
    evidence: evidence.sort((a, b) => a.path.localeCompare(b.path) || a.kind.localeCompare(b.kind)),
    interpretation: {
      sourceEvidenceOnly: true,
      aestheticQuality: 'not_assessed',
      runtimeResponsiveness: 'requires_browser_verification',
      interactionCompleteness: 'requires_browser_interaction_tests',
      accessibilityConformance: 'requires_semantic_and_keyboard_audit',
      frameworkAssumption: null,
      templateAssumption: null
    },
    limitations: [
      'Source patterns are evidence, not proof that a route renders or a control works.',
      'Dynamic components, CSS-in-JS, generated routes and runtime content may not be visible in bounded source reads.',
      'Token, breakpoint and semantic counts do not measure aesthetic quality or establish WCAG conformance.',
      'Use the exact compiled artifact in Browser Run for viewport, runtime and interaction evidence.'
    ],
    designSource: analyzeDesignSource({ files: readContents.map(file => ({ path: file.path, content: file.content })) }),
    frontendTools: discoverFrontendLaboratoryTools({
      packageJson: readContents.find(file => /(^|\/)package\.json$/i.test(file.path))?.content ?? null
    })
  };
  return Object.freeze({ ...body, profileDigest: sha256(JSON.stringify(body)) });
}
