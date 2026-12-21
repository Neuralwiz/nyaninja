import test from 'node:test';
import assert from 'node:assert/strict';
import { createDesignTokens, scaffoldWebApp, DESIGN_DIRECTIONS, FONT_PAIRS, contrast, oklchToRgb, rgbToOklch } from '../src/core/web-design-system.mjs';
import { webDesignFindings, WEB_DESIGN_AUDIT_EXPRESSION } from '../src/core/web-design-audit.mjs';
import { createWebScaffoldTool } from '../src/runner/web-studio-integration.mjs';
import { webProductionGuidance } from '../src/core/web-production-guidance.mjs';

test('every direction, and any accent in either mode, yields tokens that pass contrast', () => {
  for (const preset of Object.keys(DESIGN_DIRECTIONS)) {
    const t = createDesignTokens({ preset });
    assert.ok(t.checks.inkOnCanvas >= 7 && t.checks.mutedOnSurface >= 4.5 && t.checks.onAccent >= 4.5 && t.checks.accentTextOnCanvas >= 4.5, preset + ' ' + JSON.stringify(t.checks));
  }
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 60; i++) {
    const accent = '#' + [0, 0, 0].map(() => Math.floor(rnd() * 256).toString(16).padStart(2, '0')).join('');
    for (const mode of ['dark', 'light']) {
      const t = createDesignTokens({ mode, accent, fonts: 'clean' });
      assert.ok(t.checks.inkOnCanvas >= 7 && t.checks.onAccent >= 4.5 && t.checks.accentTextOnCanvas >= 4.5, mode + ' ' + accent + ' ' + JSON.stringify(t.checks));
    }
  }
  const back = oklchToRgb(rgbToOklch([0.2, 0.5, 0.8]));
  assert.ok(back.every((v, i) => Math.abs(v - [0.2, 0.5, 0.8][i]) < 0.002), 'OKLCH round-trips');
  assert.ok(Math.abs(contrast([0, 0, 0], [1, 1, 1]) - 21) < 0.01);
  assert.throws(() => createDesignTokens({ accent: 'orange' }), /WEB_DESIGN_COLOR_INVALID/);
  assert.throws(() => createDesignTokens({ fonts: 'comic' }), /WEB_DESIGN_FONTS_INVALID/);
});

test('the scaffold is a complete React 19 + Vite + TS + Tailwind 4 app on the tokens, with no placeholders', () => {
  const { files } = scaffoldWebApp({ name: 'Nordljus', tagline: 'Design som håller', direction: { preset: 'luxury' } });
  const by = Object.fromEntries(files.map(f => [f.path, f.content]));
  for (const path of ['package.json', 'vite.config.ts', 'tsconfig.json', 'index.html', 'src/main.tsx', 'src/App.tsx', 'src/styles/index.css', 'src/lib/cn.ts', 'src/components/ui/Button.tsx', 'src/components/ui/Nav.tsx', 'src/components/ui/Sheet.tsx', 'DESIGN.md']) assert.ok(by[path], path);
  const pkg = JSON.parse(by['package.json']);
  assert.match(pkg.dependencies.react, /^\^19/); assert.match(pkg.devDependencies.tailwindcss, /^\^4/); assert.ok(pkg.devDependencies.vite);
  for (const p of FONT_PAIRS.luxury.packages) assert.ok(pkg.dependencies[p], p);
  assert.match(by['src/styles/index.css'], /@theme \{/); assert.match(by['src/styles/index.css'], /--color-on-accent: oklch\(/);
  assert.match(by['src/styles/index.css'], /animation-timeline: view\(\)/, 'scroll reveal is CSS-only');
  assert.doesNotMatch(by['src/styles/index.css'], /fonts\.googleapis|cdn\./, 'fonts are self-hosted');
  assert.doesNotMatch(Object.entries(by).filter(([p]) => p !== 'DESIGN.md').map(([, c]) => c).join('\n'), /lorem ipsum/i);
  assert.match(by['src/components/ui/Button.tsx'], /min-h-11/, 'buttons are at least 44 px');
  assert.doesNotMatch(by['src/components/ui/Card.tsx'] + by['src/components/ui/Button.tsx'], /#[0-9a-f]{6}/i, 'components use tokens, not hex');
  assert.match(by['index.html'], /<title>Nordljus<\/title>/);
});

test('design findings name each broken rule with a fix; a clean audit passes', () => {
  const clean = { viewport: { width: 390, height: 844 }, contrast: { checked: 20, failures: 0 }, touch: { small: 0 }, type: { minFontPx: 12, bodyFontPx: 16, families: ['inter'], familyCount: 1, sizeCount: 7, maxLineChars: 60, h1Count: 1 }, layout: { horizontalOverflow: false }, media: { missingAlt: 0, oversized: 0 }, content: { placeholders: 0, deadLinks: 0 }, perf: { lcpMs: 400, cls: 0 } };
  assert.equal(webDesignFindings([{ profile: 'mobile', design: clean }]).ok, true);
  const bad = { ...clean, contrast: { checked: 9, failures: 2, worst: [{ text: 'Grey', ratio: 2.1, need: 4.5 }] }, touch: { small: 3, examples: [{ text: 'Buy', width: 40, height: 28 }] }, type: { ...clean.type, minFontPx: 10, bodyFontPx: 13, familyCount: 5, families: ['a', 'b', 'c', 'd', 'e'], h1Count: 2 }, layout: { horizontalOverflow: true, offRightElements: 3 }, perf: { lcpMs: 5000, cls: 0.3 }, content: { placeholders: 1, deadLinks: 2 } };
  const codes = webDesignFindings([{ profile: 'mobile', design: bad }]).issues.map(i => i.code);
  assert.deepEqual(codes, ['DESIGN_CONTRAST_LOW', 'DESIGN_TOUCH_TARGET_SMALL', 'DESIGN_TEXT_TOO_SMALL', 'DESIGN_BODY_TEXT_SMALL', 'DESIGN_TOO_MANY_FONTS', 'DESIGN_H1_COUNT', 'DESIGN_HORIZONTAL_OVERFLOW', 'DESIGN_LAYOUT_SHIFT', 'DESIGN_SLOW_FIRST_PAINT', 'DESIGN_PLACEHOLDER_CONTENT', 'DESIGN_DEAD_LINKS']);
  assert.equal(webDesignFindings([]).summary, 'design not measured');
  assert.doesNotThrow(() => new Function('return ' + WEB_DESIGN_AUDIT_EXPRESSION));
});

test('web_scaffold_app writes the app, refuses to clobber a different project, and re-themes only tokens', async () => {
  const files = new Map();
  const { createHash } = await import('node:crypto');
  const pc = { readWorkspaceFile: async ({ path }) => files.get(path) ?? null, writeWorkspaceFile: async ({ path, content }) => { const sha256 = createHash('sha256').update(content).digest('hex'); files.set(path, { sha256, content }); return { sha256, version: 1 }; } };
  const tool = createWebScaffoldTool({ projectCoordinator: pc });
  const first = await tool.execute({ name: 'Nordljus', direction: { preset: 'clean-saas' } });
  assert.equal(first.ok, true); assert.ok(first.written.includes('src/App.tsx'));
  const again = await tool.execute({ name: 'Nordljus', direction: { preset: 'neon-night' } });
  assert.equal(again.ok, false); assert.equal(again.error, 'WEB_SCAFFOLD_WOULD_OVERWRITE');
  const app = files.get('src/App.tsx').content;
  const retheme = await tool.execute({ name: 'Nordljus', direction: { preset: 'neon-night' }, retheme: true });
  assert.equal(retheme.ok, true); assert.deepEqual(retheme.written.sort(), ['DESIGN.md', 'src/styles/index.css']);
  assert.equal(files.get('src/App.tsx').content, app, 'pages untouched by a re-theme');
  assert.equal((await tool.execute({ name: 'X', direction: { accent: 'red' } })).ok, false);
  assert.match(webProductionGuidance(), /web_scaffold_app/); assert.match(webProductionGuidance(), /designAudit/);
  assert.match(webProductionGuidance(), /productReality/);
});
