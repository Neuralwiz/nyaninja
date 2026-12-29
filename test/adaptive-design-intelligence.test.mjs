import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createDesignIdentity, preserveDesignIdentity, serializeDesignIdentityForMemory, designIdentityFromBrief } from '../src/core/design-identity.mjs';
import { analyzeDesignSource } from '../src/core/design-source-analysis.mjs';
import { groundDesignObservation, isolateDesignDefectSource } from '../src/core/visual-grounding.mjs';
import { evaluateDesignQuality, attachDesignQualityToBrowserEvidence } from '../src/core/design-quality-engine.mjs';
import { preserveDesignObservations } from '../src/core/design-observation-delta.mjs';
import { discoverFrontendLaboratoryTools } from '../src/core/frontend-laboratory-tools.mjs';
import { admitDesignRepairSkill } from '../src/reality/design-skill-admission.mjs';
import { webDesignFindings, WEB_DESIGN_AUDIT_EXPRESSION } from '../src/core/web-design-audit.mjs';
import { inspectProductExperience } from '../src/core/product-experience-intelligence.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');

test('design identity keeps unknown fields unknown and preserves identity across revisions', () => {
  const created = designIdentityFromBrief({ goal: 'A quiet editorial journal for architects', projectId: 'p1', workspaceRevision: 2 });
  assert.equal(created.purpose.includes('editorial'), true);
  assert.equal(created.visualDirection, 'unknown');
  assert.equal(created.competingStore, false);
  const preserved = preserveDesignIdentity({
    previous: created,
    next: { projectId: 'p1', workspaceRevision: 3, visualDirection: 'warm paper, large serif headlines' }
  });
  assert.equal(preserved.identity.purpose, created.purpose);
  assert.equal(preserved.identity.visualDirection, 'warm paper, large serif headlines');
  const kept = preserveDesignIdentity({
    previous: { ...created, visualDirection: 'warm paper, large serif headlines' },
    next: { projectId: 'p1', workspaceRevision: 4, visualDirection: 'neon dashboard' }
  });
  assert.equal(kept.identity.visualDirection, 'warm paper, large serif headlines');
  const revised = preserveDesignIdentity({
    previous: created,
    next: { ...created, visualDirection: 'warm paper, large serif headlines' },
    ownerRequestedChange: true
  });
  assert.equal(revised.identity.visualDirection, 'warm paper, large serif headlines');
  const memory = serializeDesignIdentityForMemory(revised.identity);
  assert.equal(memory.kind, 'style');
  assert.ok(memory.text.length <= 400);
  assert.throws(() => createDesignIdentity(null), /DESIGN_IDENTITY_INPUT_INVALID/);
});

test('static design analysis reports facts and keeps unresolved colour unknown', () => {
  const analysis = analyzeDesignSource({
    files: [
      { path: 'index.html', content: '<html><body><h1>One</h1><h3>Skip</h3><img src="a.png"><a href="#">Dead</a><input id="q"></body></html>' },
      { path: 'site.css', content: 'body{color:#777;background:#888;width:1200px} .hero{color:var(--ink);background:linear-gradient(#000,#fff)}' }
    ]
  });
  assert.equal(analysis.aestheticScore, null);
  assert.equal(analysis.aestheticQuality, 'not_assessed');
  assert.ok(analysis.findings.some(item => item.code === 'SOURCE_HEADING_SKIP'));
  assert.ok(analysis.findings.some(item => item.code === 'SOURCE_IMAGE_ALT_MISSING'));
  assert.ok(analysis.findings.some(item => item.code === 'SOURCE_CONTRAST_LOW'));
  assert.ok(analysis.contrast.unknown >= 1);
  assert.equal(analyzeDesignSource({ files: [] }).status, 'not_run');
});

test('visual grounding binds screenshot, DOM, CSS and source, and stays incomplete when bindings are missing', () => {
  const files = [{ path: 'index.html', content: '<button id="buy">Buy</button>\n' }];
  const grounded = groundDesignObservation({
    observation: {
      code: 'DESIGN_TOUCH_TARGET_SMALL', elementId: 'buy', text: 'Buy',
      rect: { x: 10, y: 20, width: 40, height: 28 },
      css: { fontSize: '12px', display: 'inline-block' }
    },
    screenshotDigest: 'a'.repeat(64),
    artifactDigest: 'b'.repeat(64),
    workspaceRevision: 4,
    viewport: 390,
    files
  });
  assert.equal(grounded.complete, true);
  assert.equal(grounded.source.hits[0].path, 'index.html');
  const missing = groundDesignObservation({ observation: { code: 'DESIGN_CONTRAST_LOW', text: 'Grey' } });
  assert.equal(missing.complete, false);
  assert.ok(missing.missing.includes('screenshotDigest'));
  assert.equal(isolateDesignDefectSource({ observation: {}, files }).status, 'not_isolated');
});

test('design quality layers stay independent and unmeasured contrast cannot pass', () => {
  const files = [{ path: 'index.html', content: '<html lang="en"><head><meta name="viewport" content="width=device-width"></head><body><h1>Shop</h1></body></html>' }];
  const unmeasured = evaluateDesignQuality({
    files,
    renderedAudits: [{ profile: 'mobile', design: { viewport: { width: 390 }, contrast: { checked: 0, unknownBackground: 4, failures: 0 }, touch: { small: 0 }, type: { minFontPx: 16, bodyFontPx: 16, familyCount: 1, families: ['inter'], sizeCount: 4, maxLineChars: 50, h1Count: 1 }, layout: { horizontalOverflow: false }, media: { missingAlt: 0, oversized: 0 }, content: { placeholders: 0, deadLinks: 0 }, perf: { lcpMs: 200, cls: 0 } } }],
    screenshotDigest: 'c'.repeat(64),
    artifactDigest: 'd'.repeat(64)
  });
  assert.equal(unmeasured.aestheticScore, null);
  assert.equal(unmeasured.layers.aesthetic.status, 'not_assessed');
  assert.equal(unmeasured.layers.functional.status, 'not_run');
  assert.notEqual(unmeasured.layers.rendered.status, 'passed');
  assert.equal(webDesignFindings([{ profile: 'mobile', design: { viewport: { width: 390 }, contrast: { checked: 0, unknownBackground: 2, failures: 0 }, touch: { small: 0 }, type: { minFontPx: 16, bodyFontPx: 16, familyCount: 1, families: ['inter'], sizeCount: 3, h1Count: 1 }, layout: { horizontalOverflow: false }, media: { missingAlt: 0 }, content: { placeholders: 0, deadLinks: 0 }, perf: {} } }]).issues.some(item => item.code === 'DESIGN_CONTRAST_UNMEASURED'), true);
  assert.doesNotThrow(() => new Function('return ' + WEB_DESIGN_AUDIT_EXPRESSION));
});

test('browser evidence attachment grounds observations to snapshot source without inventing a template', () => {
  const html = '<html><body><p id="lead" style="width:1600px">Wide</p></body></html>';
  const attached = attachDesignQualityToBrowserEvidence({
    browserEvidence: {
      status: 'inspected',
      artifactDigest: 'e'.repeat(64),
      screenshotDigest: 'f'.repeat(64),
      viewportAudits: [{
        profile: 'mobile',
        design: {
          viewport: { width: 390 },
          contrast: { checked: 8, failures: 0, unknownBackground: 0 },
          observations: [{ code: 'DESIGN_HORIZONTAL_OVERFLOW', elementId: 'lead', text: 'Wide', rect: { x: 0, y: 0, width: 1600, height: 24 }, css: { width: '1600px' } }]
        }
      }]
    },
    files: [{ path: 'index.html', content: html, sha256: sha(html) }],
    productReality: { status: 'partial' },
    workspaceRevision: 5,
    goal: 'A mobile shop',
    projectId: 'shop'
  });
  assert.equal(attached.designIdentity.purpose, 'A mobile shop');
  assert.equal(attached.frontendTools.mandate, null);
  assert.equal(attached.designQuality.grounding.observations[0].source.status, 'isolated');
  assert.equal(attached.designQuality.layers.functional.status, 'partial');
});

test('design observation delta invalidates undeclared HTML impact and refuses incomplete input', () => {
  const files = [
    { path: 'index.html', content: '<h1>Keep</h1>' },
    { path: 'about.html', content: '<h1>About</h1>' }
  ];
  const observations = [
    { id: 'home', path: 'index.html', contentSha256: sha(files[0].content), verificationStatus: 'passed' },
    { id: 'about', path: 'about.html', contentSha256: sha(files[1].content), verificationStatus: 'passed' }
  ];
  const delta = preserveDesignObservations({
    files, observations,
    edits: [{ op: 'replace', path: 'about.html', content: '<h1>About us</h1>' }]
  });
  assert.equal(delta.status, 'computed');
  assert.equal(delta.baselinePreserved, true);
  assert.ok(delta.invalidated.includes('about'));
  assert.ok(delta.invalidated.includes('home'));
  assert.equal(preserveDesignObservations({}).status, 'not_run');
});

test('frontend tool discovery prefers the existing stack and skill admission requires independent browser evidence', () => {
  const tools = discoverFrontendLaboratoryTools({
    packageJson: { dependencies: { vue: '^3.0.0' }, devDependencies: { vite: '^6.0.0' } }
  });
  assert.equal(tools.framework, 'vue');
  assert.equal(tools.tools.react.declared, false);
  assert.equal(tools.mandate, null);
  assert.equal(admitDesignRepairSkill({ technique: 'Increase tap target padding on the overflowing nav button', context: 'phone overflow' }).status, 'not_run');
  const admitted = admitDesignRepairSkill({
    technique: 'Increase tap target padding on the overflowing nav button',
    context: 'phone navigation overflow at 390 px',
    evidence: { kind: 'browser_measurement', artifactDigest: '1'.repeat(64), screenshotDigest: '2'.repeat(64), viewport: 390 },
    falsification: ['Target remains under 44 px after the repair'],
    verification: { independent: true, status: 'passed', proofDigest: '3'.repeat(64), verifierId: 'design-browser-verifier' }
  });
  assert.equal(admitted.status, 'admitted');
  assert.equal(admitted.learnsFinishedDesign, false);
  assert.equal(admitted.grantsPermission, false);
});

test('product experience inspection now returns static design facts without choosing a style', async () => {
  const content = '<html><head><meta name="viewport" content="width=device-width"></head><body><h1>Hello</h1></body></html>';
  const item = { path: 'index.html', size: new TextEncoder().encode(content).byteLength, sha256: sha(content), content };
  const result = await inspectProductExperience({
    files: [item],
    readFile: async () => ({ content, sha256: item.sha256, nextOffset: null })
  });
  assert.equal(result.designSource.aestheticScore, null);
  assert.equal(result.frontendTools.mandate, null);
  assert.equal(result.interpretation.aestheticQuality, 'not_assessed');
});
