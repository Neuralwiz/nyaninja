import test from "node:test";
import assert from "node:assert/strict";
import { parseSseFrame, streamChat } from "../demo/studio/chat/stream.js";
const identity = { projectId: "a".repeat(32), missionId: "mission-test", projectKey: "b".repeat(64), clientMessageId: "client-message-0001" };
import { escapeHtml, safeHttpUrl } from "../demo/studio/chat/safe-html.js";
import { highlightCode } from "../demo/studio/chat/highlight.js";

test("SSE parser ignores comments and joins repeated data fields with newlines", () => {
  const frame = ": keepalive\nevent: update\nid: 17\ndata: {\ndata: \"seq\": 1,\ndata: \"delta\": \"hello\"\ndata: }";
  assert.deepEqual(parseSseFrame(frame), {
    event: "update",
    data: "{\n\"seq\": 1,\n\"delta\": \"hello\"\n}",
    id: "17"
  });
});

test("SSE stream handles chunk boundaries, CRLF and duplicate sequence numbers", async () => {
  const originalFetch = globalThis.fetch;
  let requestOptions = null;
  const encoder = new TextEncoder();
  const chunks = [
    "event: message\r\ndata: {\"seq\":1,\"delta\":\"Hel",
    "lo\"}\r\n\r\nevent: message\r\ndata: {\"seq\":1,\"delta\":\"DUPLICATE\"}\r\n\r\n",
    "event: activity\r\ndata: {\"seq\":2,\"type\":\"build\",\"label\":\"Bygger\"}\r\n\r\n",
    "event: done\r\ndata: {\"done\":true}\r\n\r\n"
  ];
  globalThis.fetch = async (url, options) => { requestOptions = { url, options }; return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    }
  }), { status: 200, headers: { "content-type": "text/event-stream", "x-nyaninja-live-epoch": "epoch-test" } }); };
  const deltas = [];
  const activities = [];
  const completed = [];
  try {
    const result = await streamChat({
      ...identity,
      message: "test",
      onDelta: value => deltas.push(value),
      onActivity: event => activities.push(event),
      onDone: (full, sources, event) => completed.push({ full, event })
    });
    assert.equal(result.status, "completed");
    assert.equal(requestOptions.url, "/api/chat");
    assert.equal(requestOptions.options.headers["x-nyaninja-project-key"], identity.projectKey);
    const sent = JSON.parse(requestOptions.options.body);
    assert.equal(sent.projectId, identity.projectId);
    assert.equal(sent.missionId, identity.missionId);
    assert.equal(sent.clientMessageId, identity.clientMessageId);
    assert.deepEqual(deltas, ["Hello"]);
    assert.equal(activities.length, 1);
    assert.equal(activities[0].label, "Bygger");
    assert.equal(completed.length, 1);
    assert.equal(completed[0].full, "Hello");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a dropped socket reattaches to the same Mission after the last applied sequence", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const first = [
    "event: session\\ndata: {\\"missionId\\":\\"mission-test\\",\\"seq\\":1}\\n\\n",
    "event: delta\\ndata: {\\"text\\":\\"Hello\\",\\"seq\\":2}\\n\\n"
  ].join("");
  const replay = [
    "event: delta\\ndata: {\\"text\\":\\" there\\",\\"seq\\":3}\\n\\n",
    "event: done\\ndata: {\\"status\\":\\"completed\\",\\"answer\\":\\"Hello there\\",\\"seq\\":4}\\n\\n"
  ].join("");
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    const body = calls.length === 1 ? first : replay;
    return new Response(body, {
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "x-nyaninja-live-epoch": "epoch-test"
      }
    });
  };
  const deltas = [];
  const sessions = [];
  const finals = [];
  try {
    const result = await streamChat({
      ...identity,
      message: "test",
      onDelta: value => deltas.push(value),
      onSession: value => sessions.push(value.missionId),
      onDone: value => finals.push(value)
    });
    assert.equal(result.status, "completed");
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "/api/chat");
    assert.match(calls[1].url, /\\/missions\\/mission-test\\/live\\?after=2&epoch=epoch-test/);
    assert.deepEqual(sessions, ["mission-test"]);
    assert.deepEqual(deltas, ["Hello", "Hello there"]);
    assert.deepEqual(finals, ["Hello there"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("an abruptly closed stream is not reported as a successful answer", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("data: {\"delta\":\"partial\"}\n\n", {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  });
  const errors = [];
  const completed = [];
  try {
    const result = await streamChat({
      ...identity,
      message: "test",
      onError: error => errors.push(error.message),
      onDone: (...args) => completed.push(args)
    });
    assert.equal(result.status, "error");
    assert.equal(completed.length, 0);
    assert.match(errors[0], /innan en återanslutningsbar körning bekräftades/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("chat text escaping and code highlighting do not preserve executable markup", () => {
  assert.equal(escapeHtml('<img src=x onerror="x">'), "&lt;img src=x onerror=&quot;x&quot;&gt;");
  assert.equal(safeHttpUrl("javascript:alert(1)"), null);
  assert.equal(safeHttpUrl("data:text/html,hi"), null);
  assert.equal(safeHttpUrl("https://example.com/a"), "https://example.com/a");
  const highlighted = highlightCode('const x = "<img onerror=alert(1)>";', "js");
  assert.ok(!highlighted.includes("<img"));
  assert.ok(highlighted.includes("&lt;img"));
});
