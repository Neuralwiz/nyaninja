import { WorkerEntrypoint } from "cloudflare:workers";
import { createAgentModelPayload } from "./agent-model-contract.mjs";
import { createAgentModelStream } from "./agent-model-stream.mjs";

export class AgentModelGateway extends WorkerEntrypoint {
  async health() {
    return { ok: typeof this.env.XAI_API_KEY === "string" && this.env.XAI_API_KEY.length > 0 };
  }

  async streamTurn(input) {
    return createAgentModelStream(input, { apiKey:this.env.XAI_API_KEY });
  }

  async completeTurn(input) {
    if (!this.env.XAI_API_KEY) throw new Error("MODEL_NOT_CONFIGURED");
    const payload = createAgentModelPayload(input);
    let response;
    try {
      response = await fetch("https://api.x.ai/v1/chat/completions", {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.env.XAI_API_KEY}`,
          "content-type": "application/json"
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(90_000)
      });
    } catch (error) {
      if (error?.name === "TimeoutError") throw new Error("MODEL_TIMEOUT");
      throw new Error("MODEL_UPSTREAM_UNAVAILABLE");
    }
    if (!response.ok) {
      try { await response.body?.cancel(); } catch { /* release upstream resources */ }
      throw new Error(response.status === 401 ? "MODEL_AUTH_FAILED" :
        response.status === 429 ? "MODEL_RATE_LIMITED" : "MODEL_UPSTREAM_FAILED");
    }
    const data = await response.json().catch(() => null);
    const choice = data?.choices?.[0];
    if (!choice?.message || typeof choice.message !== "object") {
      throw new Error("MODEL_RESPONSE_EMPTY");
    }
    return { message: choice.message, finishReason: choice.finish_reason || "unknown" };
  }
}
