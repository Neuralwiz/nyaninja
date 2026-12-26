# Universal Application Intelligence v1

Status: implemented on the candidate branch; ordinary-chat acceptance, production deploy and live Worker verification `not_run`  
Inspected baseline: `main` at `710837ee576733eba9b701337cc7d4da8fcbfc25`  
Date: 2026-12-26 (Europe/Stockholm)

NyaNinja keeps one Operator, one Mission lifecycle, one ToolRegistry, one Laboratory, one evidence system and one verification authority. This slice extends those paths so the Operator can discover, observe and control real applications. It does not add a NativeAgent, a second scheduler, a creature generator or a competing asset store.

## Smallest extension

The existing chat path remains:

`Studio chat → runNyaNinjaChat` (`src/runner/chat-runtime.mjs`) `→ ToolRegistry → runAgent + focusMissionTools`

New tools on that registry:

| Tool | Role |
|---|---|
| `application_discover` | Discover applications from `computer_observe` toolchain facts |
| `application_observe` | Read structured Blender scene state |
| `application_invoke` | Run an allowlisted headless Blender operation batch |
| `application_visual_observe` | Render bound views and measure pixels without attesting aesthetic success |
| `application_mcp_inspect` | Inspect configured MCP servers as untrusted providers |

Blender execution uses the existing Linux computer:

`blender --background --factory-startup --python-exit-code 1 --python /workspace/assets/application/blender-bridge.py`

The pinned Laboratory image already includes Blender. The Operator writes the bundled bridge script into the project workspace before each invocation, so this slice does not change `container/` or the published image digest.

Headless scripting is the primary path. Blender MCP implementations that require a GUI addon and a TCP control socket are not used. Desktop pixel control remains a last-resort method and is unavailable in the current container.

## Recovered invariants

- Neuralwiz/Ninja `src/mcp.mjs` at `74e0d348326542cc99519e1c717c904483ec071c`: inbound MCP stays read-oriented; origin and size limits apply. `creature-graph.mjs` is a predefined recipe and is not reused.
- Neuralwiz/planka `src/mcp.ts` at `99eb54cdfbaf9853d67f9ad0ec07db67e5f61513`: MCP off by default, allowlist required, writes need approval, secrets blocked, tokens masked, server text is data.

## Persistence and state

Native `.blend` files are binary and do not enter the text workspace. After save, the bridge writes hash-checked base64 chunks under `assets/application/persist/`. Wake reopens the native project from those chunks when the blend file is absent. A process restart with the same scene digest is not a content change.

Application observations project into the existing Observation Batch as `application_state`. Cognitive Delta for applications preserves unaffected evidence and invalidates observations bound to a changed content digest.

## Delivery

Exported GLBs reuse `engine-export-glb.py` and `chat_asset_import_engine_manifest`. Construction budget pressure keeps that importer on the focused Operator catalog. Studio preview continues through `chat_asset_render_preview`. Asset DNA / Vault remain the existing project asset path. Godot is not installed in the current image. Three.js is not the Studio preview path.

## Learning and security

Successful operations may propose a Skill Engine technique candidate. Candidates set `grantsPermission: false` and `inheritsVerification: false`. Unknown Blender outcomes stay `unknown` and are not replayed. Application control ports are not published.

## Verification boundary

Local headless Blender 4.0.2 acceptance constructed an original six-limbed crawler, bound a 6-bone rig, stored a `Stride` action, rendered front, side and three-quarter views, exported a 426936-byte GLB (`bed1c25cbaf022a68b6de605a07f7c5187ec85a2e049818bac47bd9c3ed26423`, 6310 triangles, doctor passed), and restored the same scene digest from chunks after the `.blend` file was removed. That run used 7 application operations, 6 Blender invocations, 0 model calls and $0. Elapsed time was about 10.5 seconds. A separate inspect run executed the bundled script after it was written to `/workspace/assets/application/blender-bridge.py`. Visual quality, Studio delivery and ordinary-chat acceptance remain `not_run`. Production deploy and merge remain unauthorized.

Creative observation, identity, targeted repair and expanded Blender vocabulary are specified in [Creative construction intelligence v1](./creative-construction-intelligence-v1.md).
