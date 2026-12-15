import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const css = await readFile(new URL('../demo/studio/studio.css', import.meta.url), 'utf8');

test('expanded Studio preview fills the complete mobile viewport', () => {
  const mobileRules = [...css.matchAll(/@media\s*\(max-width:\s*700px\)\s*\{([\s\S]*?)\n\}/g)].map(match => match[1]);
  assert.ok(mobileRules.length > 0, 'mobile breakpoint exists');
  assert.ok(
    mobileRules.some(rule => /\.studio\.preview-expanded\s+\.scene\s*\{\s*inset:\s*0;\s*\}/.test(rule)),
    'expanded preview must cover the header too, not start below it'
  );
});

test('expanded mobile preview controls remain thumb-sized and safe-area aware', () => {
  assert.match(css, /\.studio\.preview-expanded \.preview-exit\s*\{[^}]*min-height:\s*44px/s);
  assert.match(css, /\.studio\.preview-expanded \.preview-expand\s*\{[^}]*min-width:\s*44px;\s*min-height:\s*44px/s);
  assert.match(css, /\.studio\.preview-expanded \.preview-exit\s*\{\s*left:\s*max\(12px,\s*env\(safe-area-inset-left,\s*0px\)\)/);
  assert.match(css, /\.studio\.preview-expanded \.preview-expand\s*\{\s*right:\s*max\(12px,\s*env\(safe-area-inset-right,\s*0px\)\)/);
});
