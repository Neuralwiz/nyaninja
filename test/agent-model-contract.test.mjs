import test from "node:test";
import assert from "node:assert/strict";
import { createAgentModelPayload } from "../src/runner/agent-model-contract.mjs";

const messages = [{ role: "user", content: "Hello" }];
const tools = [{ type: "function", function: { name: "browser_open", description: "Open a page", parameters: { type: "object" } } }];

test("Agent model gateway builds a bounded xAI chat payload", () => {
  const payload = createAgentModelPayload({ model: "grok-4.1", messages, tools });
  assert.equal(payload.model, "grok-4.1");
  assert.equal(payload.parallel_tool_calls, false);
  assert.equal(payload.messages, messages);
  assert.equal(payload.tools, tools);
});

test("Agent model gateway rejects unapproved model names and malformed tools", () => {
  assert.throws(() => createAgentModelPayload({ model: "openai/gpt-4o", messages, tools }), /AGENT_MODEL_INPUT_INVALID/);
  assert.throws(() => createAgentModelPayload({ model: "grok-4.1", messages, tools: [{ type: "function", function: { name: "bad name" } }] }), /AGENT_MODEL_INPUT_INVALID/);
});

test("Agent model gateway accepts a bounded multi-step tool conversation", () => {
  const longConversation = Array.from({ length: 42 }, (_, index) => ({
    role: index % 2 === 0 ? "assistant" : "tool",
    content: "step " + index
  }));
  const payload = createAgentModelPayload({ model: "grok-4.1", messages: longConversation, tools });
  assert.equal(payload.messages.length, 42);
});

test("Agent model gateway rejects oversized conversation payloads", () => {
  assert.throws(() => createAgentModelPayload({ model: "grok-4.1", messages: [{ role: "user", content: "x".repeat(90_000) }], tools: [] }), /AGENT_MODEL_INPUT_TOO_LARGE/);
});
