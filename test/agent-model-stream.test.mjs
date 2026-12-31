import test from "node:test";
import assert from "node:assert/strict";
import { createAgentModelStream } from "../src/runner/agent-model-stream.mjs";

const input = {
  model: "grok-4.1",
  messages: [{ role: "user", content: "Say hello" }],
  tools: []
};
const costBudget = {
  async reserve() { return { reserved: true, duplicate: false }; },
  async settle() { return { settled: true }; }
};

test("streams xAI response body through RPC without buffering", async () => {
  let request;
  const source = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'));
      controller.close();
    }
  });
  const response = await createAgentModelStream(input, {
    apiKey: "test-key",
    costBudget,
    fetchImpl: async (url, init) => {
      request = { url, init };
      return new Response(source, { status: 200 });
    }
  });
  assert.equal(request.url, "https://api.x.ai/v1/chat/completions");
  assert.equal(request.init.headers.authorization, "Bearer test-key");
  assert.equal(JSON.parse(request.init.body).stream, true);
  assert.equal(response.headers.get("content-type"), "text/event-stream; charset=utf-8");
  assert.match(await response.text(), /"content":"hi"/);
});

test("maps upstream authentication and rate-limit failures to stable codes", async () => {
  for (const [status, code] of [[401, "MODEL_AUTH_FAILED"], [429, "MODEL_RATE_LIMITED"], [503, "MODEL_UPSTREAM_FAILED"]]) {
    await assert.rejects(
      createAgentModelStream(input, {
        apiKey: "test-key",
        costBudget,
        fetchImpl: async () => new Response("{}", { status })
      }),
      new RegExp(code)
    );
  }
});

test("maps provider timeouts to a stable timeout code", async () => {
  await assert.rejects(
    createAgentModelStream(input, {
      apiKey: "test-key",
      costBudget,
      fetchImpl: async () => { throw Object.assign(new Error("timed out"), { name:"TimeoutError" }); }
    }),
    /MODEL_TIMEOUT/
  );
});

test("does not call upstream when the model key is missing", async () => {
  let called = false;
  await assert.rejects(
    createAgentModelStream(input, { costBudget, fetchImpl: async () => { called = true; return new Response(); } }),
    /MODEL_NOT_CONFIGURED/
  );
  assert.equal(called, false);
});
