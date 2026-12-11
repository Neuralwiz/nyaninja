import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { classifySonicEvent, createSonicSynth } from "../demo/studio/sonic.js";

test("Sonic is wired into the live Studio event path without exposing prompt or tool payloads", async () => {
  const html = await readFile(new URL("../demo/studio/index.html", import.meta.url), "utf8");
  const studio = await readFile(new URL("../demo/studio/studio.js", import.meta.url), "utf8");
  assert.ok(html.includes('<script type="module" src="./sonic.js"></script>'));
  assert.ok(studio.includes('window.dispatchEvent(new CustomEvent("nyaninja:sonic-event"'));
  assert.ok(!studio.includes("detail:{prompt"));
  assert.ok(!studio.includes("detail:{arguments"));
  assert.ok(!studio.includes("detail:{fileContents"));
});

test("Sonic classifies live build and agent events without treating ordinary completion as verification", () => {
  assert.equal(classifySonicEvent({ phase: "tool", tone: "working" }), "activity");
  assert.equal(classifySonicEvent({ phase: "build_stage_started", tone: "working" }), "activity");
  assert.equal(classifySonicEvent({ phase: "build_stage_completed", tone: "success" }), "checkpoint");
  assert.equal(classifySonicEvent({ phase: "tool_complete", tone: "success" }), "checkpoint");
  assert.equal(classifySonicEvent({ phase: "tool_issue", tone: "error" }), "error");
  assert.equal(classifySonicEvent({ phase: "stall_detected", tone: "warning" }), "warning");
  assert.equal(classifySonicEvent({ phase: "mission_run_completed", tone: "success" }), null);
  assert.equal(classifySonicEvent({ phase: "thinking", tone: "working", replay: true }), null);
});

test("Sonic ignores unrelated status traffic and historical replay", () => {
  assert.equal(classifySonicEvent({ phase: "model_progress", tone: "working" }), null);
  assert.equal(classifySonicEvent({ phase: "workspace_saved", tone: "success", replay: true }), null);
  assert.equal(classifySonicEvent({ phase: "agent.model_failed", tone: "error" }), "error");
});

test("Sonic synth emits bounded oscillator envelopes only for known semantic tones", () => {
  const calls = [];
  const gain = {
    gain: {
      setValueAtTime: (...args) => calls.push(["set", ...args]),
      exponentialRampToValueAtTime: (...args) => calls.push(["ramp", ...args])
    },
    connect: () => calls.push(["gain-connect"]),
    disconnect: () => calls.push(["gain-disconnect"])
  };
  const context = {
    currentTime: 3,
    destination: {},
    createGain: () => gain,
    createOscillator: () => ({
      frequency: { setValueAtTime: (...args) => calls.push(["frequency", ...args]) },
      connect: () => calls.push(["osc-connect"]),
      start: at => calls.push(["start", at]),
      stop: at => calls.push(["stop", at]),
      disconnect: () => calls.push(["osc-disconnect"])
    })
  };
  const synth = createSonicSynth(context);
  assert.equal(synth.play("checkpoint"), true);
  assert.equal(synth.play("unknown"), false);
  assert.equal(calls.filter(call => call[0] === "start").length, 2);
  assert.ok(calls.some(call => call[0] === "ramp" && call[1] <= 0.026));
});
