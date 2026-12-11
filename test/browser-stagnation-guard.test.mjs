import test from "node:test";
import assert from "node:assert/strict";
import { createBrowserStagnationGuard } from "../src/adapters/browser/browser-stagnation-guard.mjs";

test("blocks only the same click after a no-effect result", () => {
  const guard = createBrowserStagnationGuard();
  const action = { type: "click", ref: "e12" };
  assert.equal(guard.shouldBlock(action), false);
  guard.record(action, "no_effect");
  assert.equal(guard.shouldBlock(action), true);
  assert.equal(guard.shouldBlock({ type: "click", ref: "e13" }), false);
});

test("allows a repeated action after observable success", () => {
  const guard = createBrowserStagnationGuard();
  const action = { type: "click", ref: "e12" };
  guard.record(action, "ok");
  assert.equal(guard.shouldBlock(action), false);
});

test("a different action breaks the consecutive-repeat chain", () => {
  const guard = createBrowserStagnationGuard();
  const click = { type: "click", ref: "e12" };
  guard.record(click, "no_effect");
  guard.record({ type: "scroll", direction: "down" }, "ok");
  assert.equal(guard.shouldBlock(click), false);
});

test("does not suppress repeated game inputs or sequence operations", () => {
  const guard = createBrowserStagnationGuard();
  const press = { type: "press", key: "a", holdMs: 200 };
  guard.record(press, "no_effect");
  assert.equal(guard.shouldBlock(press), false);
});

test("blocks an identical navigation after no effect and can be reset", () => {
  const guard = createBrowserStagnationGuard();
  const action = { type: "navigate", url: "https://example.com/" };
  guard.record(action, "no_effect");
  assert.equal(guard.shouldBlock(action), true);
  guard.reset();
  assert.equal(guard.shouldBlock(action), false);
});
