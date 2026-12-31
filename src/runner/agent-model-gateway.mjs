import { WorkerEntrypoint } from "cloudflare:workers";
import { completeAgentModelTurn } from "./agent-model-gateway-dispatch.mjs";
import { createAgentModelStream } from "./agent-model-stream.mjs";

export class AgentModelGateway extends WorkerEntrypoint {
  async health() {
    return { ok: typeof this.env.XAI_API_KEY === "string" && this.env.XAI_API_KEY.length > 0 };
  }

  async streamTurn(input) {
    return createAgentModelStream(input, {
      apiKey: this.env.XAI_API_KEY,
      costBudget: this.env.MISSION_MODEL_COST_BUDGET ?? null
    });
  }

  async completeTurn(input) {
    return completeAgentModelTurn(input, {
      apiKey: this.env.XAI_API_KEY,
      costBudget: this.env.MISSION_MODEL_COST_BUDGET ?? null
    });
  }
}
