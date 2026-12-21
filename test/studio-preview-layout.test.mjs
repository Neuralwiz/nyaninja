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
  assert.match(css, /\.studio\.preview-active\.play-chat-open\s+\.project-preview\s+\.play-chat-toggle[\s\S]*?top:\s*max\(8px,\s*calc\(var\(--safe-top\)\s*\+\s*8px\)\);/,
    'phone hide-chat control stays in the visible game strip above the chat sheet');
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
