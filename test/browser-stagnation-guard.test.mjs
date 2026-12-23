import test from "node:test";
import assert from "node:assert/strict";
import { createBrowserStagnationGuard } from "../src/adapters/browser/browser-stagnation-guard.mjs";

test("blocks the same click after a no-effect result", () => {
  const guard = createBrowserStagnationGuard();
  const action = { type: "click", ref: "e12" };
  assert.equal(guard.shouldBlock(action), false);
  guard.record(action, "no_effect");
  assert.equal(guard.shouldBlock(action), true);
  assert.equal(guard.shouldBlock({ type: "click", ref: "e13" }), false);
});

test("remembers a no-effect action across unrelated no-op tools", () => {
  const guard = createBrowserStagnationGuard();
  const click = { type: "click", ref: "e12" };
  guard.record(click, "no_effect");
  guard.record({ type: "scroll", direction: "down" }, "no_effect");
  guard.record({ type: "wait", timeoutMs: 500 }, "ok", {});
  assert.equal(guard.shouldBlock(click), true,
    "a successful wait without observable page change must not reset the breaker");
});

test("observed page progress clears the circuit breaker", () => {
  const guard = createBrowserStagnationGuard();
  const click = { type: "click", ref: "e12" };
  guard.record(click, "no_effect");
  guard.record({ type: "scroll", direction: "down" }, "unexpected", { content: true });
  assert.equal(guard.shouldBlock(click), false);
});

test("a successful action clears remembered no-effect actions when it changed the page", () => {
  const guard = createBrowserStagnationGuard();
  const click = { type: "click", ref: "e12" };
  guard.record(click, "no_effect");
  guard.record({ type: "press", key: "Tab" }, "ok", { focus: true });
  assert.equal(guard.shouldBlock(click), false);
});

test("allows a repeated action after observable success", () => {
  const guard = createBrowserStagnationGuard();
  const action = { type: "click", ref: "e12" };
  guard.record(action, "ok", { content: true });
  assert.equal(guard.shouldBlock(action), false);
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

test("bounds remembered actions to avoid unbounded per-run growth", () => {
  const guard = createBrowserStagnationGuard();
  const first = { type: "click", ref: "e0" };
  guard.record(first, "no_effect");
  for (let index = 1; index <= 32; index++) {
    guard.record({ type: "navigate", url: `https://example.com/${index}` }, "no_effect");
  }
  assert.equal(guard.shouldBlock(first), false);
  assert.equal(guard.shouldBlock({ type: "navigate", url: "https://example.com/32" }), true);
});


test("changing only the expected outcome cannot bypass stagnation protection", () => {
  const guard = createBrowserStagnationGuard();
  const click = { type: "click", ref: "e12" };
  guard.record({ ...click, expect: { textIncludes: "Ready" } }, "no_effect");
  assert.equal(guard.shouldBlock(click), true);
  assert.equal(guard.shouldBlock({ ...click, expect: { urlIncludes: "/done" } }), true);
  assert.equal(guard.shouldBlock({ ...click, ref: "e13" }), false);
  guard.record({ type: "scroll", direction: "down" }, "ok", { scroll: true });
  assert.equal(guard.shouldBlock(click), false);
});
