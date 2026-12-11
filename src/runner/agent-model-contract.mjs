const MAX_BODY_BYTES = 80_000;
const MAX_MESSAGES = 48;
const MAX_TOOLS = 24;
const SAFE_MODEL = /^grok-[a-zA-Z0-9._-]{1,80}$/;
const SAFE_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

export function createAgentModelPayload(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      typeof input.model !== "string" || !SAFE_MODEL.test(input.model)) {
    throw new Error("AGENT_MODEL_INPUT_INVALID");
  }
  const messages = input.messages;
  const tools = input.tools;
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > MAX_MESSAGES ||
      !Array.isArray(tools) || tools.length > MAX_TOOLS) {
    throw new Error("AGENT_MODEL_INPUT_INVALID");
  }
  for (const message of messages) {
    if (!message || typeof message !== "object" || Array.isArray(message) ||
        !["system", "user", "assistant", "tool"].includes(message.role) ||
        (message.content !== undefined && message.content !== null && typeof message.content !== "string")) {
      throw new Error("AGENT_MODEL_INPUT_INVALID");
    }
    if (message.tool_calls !== undefined) {
      if (message.role !== "assistant" || !Array.isArray(message.tool_calls) || message.tool_calls.length > 1) {
        throw new Error("AGENT_MODEL_INPUT_INVALID");
      }
      for (const call of message.tool_calls) {
        if (call?.type !== "function" || typeof call.id !== "string" ||
            !SAFE_NAME.test(call.function?.name || "") || typeof call.function?.arguments !== "string") {
          throw new Error("AGENT_MODEL_INPUT_INVALID");
        }
      }
    }
  }
  for (const tool of tools) {
    if (tool?.type !== "function" || !SAFE_NAME.test(tool.function?.name || "") ||
        typeof tool.function?.description !== "string" ||
        !tool.function.parameters || typeof tool.function.parameters !== "object") {
      throw new Error("AGENT_MODEL_INPUT_INVALID");
    }
  }
  const payload = {
    model: input.model,
    messages,
    tools,
    tool_choice: "auto",
    parallel_tool_calls: false,
    temperature: 0.2,
    max_tokens: 1800
  };
  if (new TextEncoder().encode(JSON.stringify(payload)).byteLength > MAX_BODY_BYTES) {
    throw new Error("AGENT_MODEL_INPUT_TOO_LARGE");
  }
  return payload;
}
