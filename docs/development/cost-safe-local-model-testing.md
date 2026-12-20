# Cost-safe model testing

NyaNinja supports an explicit local-model mode for the main chat/agent loop.

## Why this exists

Repeated development runs should not consume paid xAI inference credits. When `MODEL_PROVIDER=ollama`, the main agent and SubNinja specialists use the configured Ollama model. There is deliberately no automatic fallback to xAI: a local-model outage fails visibly rather than silently spending money.

This mode also disables xAI-backed web search/X search and paid image-generation tools for that run. The ordinary `web_read` tool can still read a URL supplied by the user or discovered by another available source. Deterministic tools, simulations, workspace operations and independent verifiers continue to work as normal.

## Local Windows setup

1. Install Ollama for Windows: https://ollama.com/download
2. Open PowerShell and download a model:

   ```powershell
   ollama pull qwen3.5:4b
   ```

3. Confirm that Ollama is running and the model is present:

   ```powershell
   ollama list
   ```

4. In the NyaNinja repository root, create a local-only `.dev.vars` file (do not commit it):

   ```dotenv
   MODEL_PROVIDER=ollama
   OLLAMA_BASE_URL=http://127.0.0.1:11434
   OLLAMA_MODEL=qwen3.5:4b
   ```

5. Start the Worker in local development mode:

   ```powershell
   npx wrangler dev --local
   ```

6. Use the local development URL printed by Wrangler. Do not test against the production domain when you intend to use local Ollama.

The default recommended model is Qwen3.5 4B. Ollama lists this model at roughly 3.3–4.0 GB download size. If the computer has sufficient RAM/VRAM, try `qwen3.5:9b` (roughly 6.6–7.6 GB). Actual memory and speed depend on context length, quantization, runtime and hardware. Start small; a larger model is not automatically a better test model.

## Provider behavior

| Setting | Behavior |
| --- | --- |
| `MODEL_PROVIDER=ollama` | Main agent + SubNinja use Ollama; no xAI model fallback |
| `OLLAMA_BASE_URL` | Required endpoint, e.g. local Ollama on port 11434 |
| `OLLAMA_MODEL` | Model tag; defaults internally to `qwen3.5:4b` |
| `MODEL_PROVIDER` unset or another value | Existing xAI path remains active |

In local-model mode, the Worker does not offer xAI-backed image generation, web search or X search tools. Other features that explicitly call external services must still be reviewed individually; this switch is not a universal network-egress firewall.

The local chat adapter sends the Operator's scoped tools and conversation together, including all call and result IDs. It rejects requests above 1 MiB of serialized UTF-8 before network access. The model's actual context window can be smaller. The adapter sends text only and marks omitted images explicitly. It can use DOM observations and tool receipts, but cannot visually inspect a screenshot.

## Important deployment boundary

A deployed Cloudflare Worker cannot reach your PC's `127.0.0.1`. The configuration above is for local Worker development on the same computer as Ollama.

To use Ollama from the production Worker, you would need a deliberately secured, reachable inference gateway (for example through Cloudflare Tunnel + Access or a private network connection), authentication, request limits and strict egress controls. Never expose Ollama's unauthenticated port directly to the public internet. Do not set production `MODEL_PROVIDER=ollama` until that secure path has been implemented and tested.

## Free hosted fallback

OpenRouter currently lists free model variants, but free variants have shared limits (currently 20 requests/minute and 50/day on accounts below its purchased-credit threshold). Availability and model selection can change. This is useful as an occasional fallback, not as the unlimited test engine. Check its current free-model and rate-limit pages before relying on it:

- https://openrouter.ai/collections/free-models
- https://openrouter.ai/docs/api-reference/limits

## What still costs money?

- Local Ollama inference: no per-token API charge; it uses your own hardware/electricity.
- The local NyaNinja model adapter reports `costUsd: 0` and `costSource: local`.
- xAI image generation and xAI web/X search are not offered in this local mode.
- Cloudflare infrastructure, browser/container execution, external APIs and any separately configured paid integrations may still have their own usage costs.

## Safety and evidence

A local model is a proposal/reasoning engine, not an authority. Existing Policy → Executor → Receipt boundaries, approvals, CAS checks, independent verification and `unknown/not_run` semantics remain in force. Tool-call arguments still require normal schema/policy validation. A model change does not weaken the execution boundary.

## References

- Ollama Qwen3.5 model library: https://ollama.com/library/qwen3.5
- Ollama local API and OpenAI compatibility: https://github.com/ollama/ollama/blob/main/docs/api/openai-compatibility.mdx
- OpenRouter free model list and limits: https://openrouter.ai/collections/free-models
