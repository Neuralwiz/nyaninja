import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const css = await readFile(new URL('../demo/studio/studio.css', import.meta.url), 'utf8');

test('expanded Studio preview has one edge-to-edge scene contract', () => {
  assert.match(
    css,
    /\.studio\.preview-expanded\s+\.scene\s*\{[^}]*inset:\s*0;/s,
    'expanded preview must cover the complete viewport'
  );
  assert.match(css, /\.studio\.preview-expanded\s+\.scene\s*\{[^}]*position:\s*fixed;/s,
    'expanded preview must escape the Studio rail and anchor to the viewport');
  assert.match(css, /\.studio\.preview-expanded\s+\.scene\s*\{[^}]*transform:\s*none;/s,
    'expanded preview must not inherit the entrance animation transform');
  assert.doesNotMatch(
    css,
    /\.studio\.preview-expanded\s+\.scene\s*\{\s*inset:\s*var\(--studio-header-height\)/,
    'no mobile override may reintroduce a header offset'
  );
});

test('expanded mobile preview controls remain thumb-sized and safe-area aware', () => {
  assert.match(css, /\.studio\.preview-expanded \.preview-exit\s*\{[^}]*min-height:\s*44px/s);
  assert.match(css, /\.studio\.preview-expanded \.preview-expand\s*\{[^}]*min-width:\s*44px;\s*min-height:\s*44px/s);
  assert.match(css, /\.studio\.preview-expanded \.preview-exit\s*\{\s*left:\s*max\(12px,\s*env\(safe-area-inset-left,\s*0px\)\)/);
  assert.match(css, /\.studio\.preview-expanded \.preview-expand\s*\{\s*right:\s*max\(12px,\s*env\(safe-area-inset-right,\s*0px\)\)/);
});
