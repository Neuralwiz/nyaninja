import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { classifySonicEvent, createSonicSynth } from "../demo/studio/sonic.js";
import { buildReplaySequence, mergeReplayEvent, normalizeReplayEvent, MAX_REPLAY_EVENTS } from "../demo/studio/mission-replay.js";

test("Sonic is wired into the live Studio event path without exposing prompt or tool payloads", async () => {
  const html = await readFile(new URL("../demo/studio/index.html", import.meta.url), "utf8");
  const studio = await readFile(new URL("../demo/studio/studio.js", import.meta.url), "utf8");
  assert.ok(html.includes('<script type="module" src="./sonic.js"></script>'));
  const sonic = await readFile(new URL("../demo/studio/sonic.js", import.meta.url), "utf8");
  const replay = await readFile(new URL("../demo/studio/mission-replay.js", import.meta.url), "utf8");
  assert.match(sonic, /document\\.querySelector\\("#studioRail \\.rail-tools-menu"\\)/);
  assert.match(sonic, /tools\\.append\\(button\\)/);
  assert.match(replay, /document\\.querySelector\\("#studioRail \\.rail-tools-menu"\\)/);
  assert.match(replay, /tools\\.append\\(toggle\\)/);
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

test("Mission Replay normalizes bounded event metadata and keeps mission/receipt identity", () => {
  const turnElement = { scrollIntoView() {} };
  const event = normalizeReplayEvent({
    missionId: "mission-7", epoch: "epoch-a", seq: 42, phase: "tool_complete",
    tone: "success", occurredAt: "2026-12-11T05:00:00.000Z", turnElement,
    prompt: "must not be copied", fileContents: "must not be copied"
  });
  assert.equal(event.id, "mission-7:epoch-a:42");
  assert.equal(event.seq, 42);
  assert.equal(event.turnElement, turnElement);
  assert.equal("prompt" in event, false);
  assert.equal("fileContents" in event, false);
  assert.equal(normalizeReplayEvent({ phase: "tool" }), null);
  assert.equal(MAX_REPLAY_EVENTS, 600);
});

test("Mission Replay keeps durable receipt identity separate from live stream sequence", () => {
  const receiptHash = "a".repeat(64);
  const event = normalizeReplayEvent({
    missionId: "mission-durable", epoch: "journal", phase: "tool_complete",
    source: "durable_run_journal", journalSeq: 17, receiptHash,
    label: "mission.task_workspace_integration", runId: "run-durable",
    chainIntegrity: "verified", outcomeVerification: "not_asserted"
  });
  assert.equal(event.id, "mission-durable:journal:" + receiptHash);
  assert.equal(event.seq, null);
  assert.equal(event.journalSeq, 17);
  assert.equal(event.source, "durable_run_journal");
  assert.equal(event.chainIntegrity, "verified");
  assert.equal(event.outcomeVerification, "not_asserted");
  assert.equal(event.turnElement, null);
});

test("Studio requests durable replay through its authenticated project-key boundary", async () => {
  const studio = await readFile(new URL("../demo/studio/studio.js", import.meta.url), "utf8");
  const replay = await readFile(new URL("../demo/studio/mission-replay.js", import.meta.url), "utf8");
  assert.ok(studio.includes('nyaninja:mission-replay-request'));
  assert.ok(studio.includes('/replay?limit=600'));
  assert.ok(studio.includes('"x-nyaninja-project-key":projectAccessKey'));
  assert.ok(replay.includes('nyaninja:mission-replay-snapshot'));
  assert.ok(replay.includes('journalens hashkedja verifierad'));
  assert.ok(replay.includes('utfall ej verifierat'));
});

test("Mission Replay refreshes detached navigation targets when a receipt is seen again", () => {
  const events = [];
  const oldTarget = { scrollIntoView() {} };
  const freshTarget = { scrollIntoView() {} };
  const first = normalizeReplayEvent({ missionId: "mission-reopen", epoch: "e1", seq: 9, phase: "tool", turnElement: oldTarget });
  const reopened = normalizeReplayEvent({ missionId: "mission-reopen", epoch: "e1", seq: 9, phase: "tool", turnElement: freshTarget });
  assert.equal(mergeReplayEvent(events, first), true);
  assert.equal(mergeReplayEvent(events, reopened), false);
  assert.equal(events.length, 1);
  assert.equal(events[0].turnElement, freshTarget);
});

test("Mission Replay compresses event time and preserves semantic audio classification", () => {
  const sequence = buildReplaySequence([
    { phase: "tool", tone: "working" },
    { phase: "build_stage_completed", tone: "success" },
    { phase: "model_progress", tone: "working" },
    { phase: "tool_issue", tone: "error" }
  ], 90);
  assert.deepEqual(sequence.map(item => item.offsetMs), [0, 90, 180, 270]);
  assert.deepEqual(sequence.map(item => item.kind), ["activity", "checkpoint", null, "error"]);
  assert.equal(buildReplaySequence([], 90).length, 0);
});
