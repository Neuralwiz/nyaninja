import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const css = await readFile(new URL('../demo/studio/studio.css', import.meta.url), 'utf8');

test('expanded Studio preview has one edge-to-edge scene contract', () => {
  assert.match(
    css,
    /\.studio\.preview-expanded\s+\.scene\s*\{[^}]*inset:\s*0;/s,
    'expanded preview covers the viewport when chat is hidden'
  );
  assert.match(css, /\.studio\.preview-expanded #gameRoom:has\(#workspacePanel:not\(\[hidden\]\)\) \.project-preview \{ inset: 0;/,
    'expanded play keeps the game surface edge to edge even while the workspace panel exists');
  assert.match(css, /\.studio\.preview-expanded\.play-chat-open\s+\.scene\s*\{[^}]*left:\s*min\(420px,\s*38vw\);/s,
    'desktop play keeps the conversation beside the expanded game');
  assert.match(css, /\.studio\.studio-open\.preview-active\.play-chat-open\s+\.operator\s*\{[^}]*z-index:\s*40;/s,
    'phone play opens chat as a panel above the still-loaded game');
  assert.match(css, /\.studio\.studio-open\.preview-active:not\(\.play-chat-open\)\s+\.operator\s*\{[^}]*visibility:\s*hidden;/s,
    'closing Studio returns the phone chat even while the game preview stays loaded');
  assert.match(css, /html\.keyboard-open\s+\.studio\.studio-open\.preview-active\.play-chat-open\s+\.operator\s*\{[^}]*var\(--vvbottom/s,
    'the phone play-chat sheet follows the visual viewport when the keyboard opens');
  assert.match(css, /\.preview-chrome \{/,
    'preview controls share one compact glass chrome strip');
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
  assert.match(css, /@media \(max-width: 700px\), \(pointer: coarse\) \{[\s\S]*?\.preview-expand, \.preview-exit, \.play-chat-toggle \{[\s\S]*?var\(--control-touch\)/);
  assert.match(css, /\.studio\.preview-expanded \.project-preview \.preview-chrome \{[\s\S]*?safe-area-inset-top/);
  assert.match(css, /\.studio\.preview-expanded \.project-preview \.preview-chrome \{[\s\S]*?safe-area-inset-right/);
  assert.match(css, /\.preview-exit-full,\s*\n\.preview-exit-short,\s*\n\.preview-expand-label,\s*\n\.play-chat-label \{ display: none; \}/,
    'preview chrome is icon-first; text labels stay for accessibility only');
});

test('Live View keyboard keeps the scene inside the visual viewport', () => {
  assert.match(
    css,
    /html\.keyboard-open \.studio\.studio-open\.preview-expanded \.scene:has\(\.browser-live\.active\)[\s\S]*?height:\s*var\(--vvh/s,
    'expanded Live View must shrink to the visual viewport when the keyboard opens'
  );
  assert.match(
    css,
    /html\.keyboard-open \.studio\.studio-open \.scene:has\(\.browser-live\.active\)[\s\S]*?inset:\s*auto;/s,
    'keyboard layout must clear preview-expanded inset:0 before pinning to vvtop/vvh'
  );
});

test('phone immersive preview keeps floating workspace controls tappable', () => {
  assert.match(
    css,
    /@media \(max-width: 700px\) \{\s*\.studio\.preview-expanded \.studio-header \{[\s\S]*?transform:\s*none;[\s\S]*?opacity:\s*1;[\s\S]*?pointer-events:\s*none;/s,
    'phone immersive play must not slide the floating chrome off-screen'
  );
  assert.match(
    css,
    /\.studio\.preview-expanded \.studio-toggle,[\s\S]*?pointer-events:\s*auto;/s,
    'phone workspace toggle stays interactive above the fullscreen scene'
  );
  assert.match(
    css,
    /\.studio\.preview-active \.studio-toggle,[\s\S]*?\.studio\.preview-expanded \.studio-toggle \{[\s\S]*?left:\s*calc\(/s,
    'preview chrome owns the top-right; the workspace toggle parks with the left cluster'
  );
});
