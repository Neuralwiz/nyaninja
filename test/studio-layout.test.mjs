import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../demo/studio/index.html", import.meta.url), "utf8");

test("Studio has one explicit responsive layout normalization contract", () => {
  assert.match(html, /NyaNinja layout normalization — one responsive sizing contract/);
  assert.match(html, /height: 100dvh/);
  assert.match(html, /min-height: 100svh/);
  assert.match(html, /env\(safe-area-inset-bottom, 0px\)/);
  assert.match(html, /width: min\(720px, calc\(100vw - 2 \* var\(--studio-gutter\)\)\)/);
  assert.match(html, /max-height: min\(38dvh, 360px\)/);
  assert.match(html, /@media \(max-width: 760px\)/);
  assert.match(html, /@media \(max-width: 420px\)/);
  assert.match(html, /@media \(max-height: 560px\) and \(orientation: landscape\)/);
  assert.match(html, /@media \(max-height: 620px\)/);
  assert.match(html, /button:focus-visible, input:focus-visible/);
  assert.match(html, /@media \(prefers-reduced-motion: reduce\)/);
});
