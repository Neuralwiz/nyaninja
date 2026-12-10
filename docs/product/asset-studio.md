# FORGE Asset Studio

FORGE is a standalone asset-production application served at `asset.cryptchat.chat` by the existing NyaNinja Worker. It is not a second asset engine.

## Runtime architecture

- The application shell lives under `demo/studio/asset-studio/` and is routed only on the `asset.cryptchat.chat` hostname.
- Chat, project ownership, mission history, generation policy and provider calls use the existing NyaNinja `/api/chat` path.
- Binary files remain in the existing project-owned `GAME_ASSETS` R2 bucket and project coordinator inventory.
- Asset generation/editing uses the existing Grok Imagine tools, Art Bible, durable spend budget, immutable asset records, SHA-256 and compare-and-swap.
- The app's local project identity is browser-generated. A first owner-sent prompt creates/claims its project namespace; paid generation is never started by page load.
- The authenticated `GET /v1/projects/:id/assets` endpoint returns inventory metadata and the current shared budget. Asset bytes are fetched through the existing authenticated project asset route.

## Current UI scope

The initial vertical slice includes a dedicated responsive production workspace, natural-language asset requests, set/animation/refine modes, streamed agent activity, project asset gallery, previews, budget visibility, and hash/version inspector.

Generation, storage, and source integrity are distinct from aesthetic approval, animation playback, or proof that an asset is used by a game build. The first UI slice exposes 2D raster production through both Grok Imagine and NyaNinja's deterministic procedural pixel-sprite atlas factory. The procedural route creates real RGBA sprite sheets with named animation frames and frame-level QA without a paid image-model call. It does not yet expose a complete 3D model authoring/import/preview workflow. Existing NyaNinja build hydration understands GLB, but that is not the same as a user-facing 3D asset pipeline. The inspector intentionally reports game usage as not proven until the build/browser audit establishes it.

## Important boundaries

- A generated still image is not a finished animation. Animation mode asks the Operator to create bound frames and compile a verified sequence; if that sequence cannot be produced, the UI must not claim success.
- A stored asset is not automatically used by a game.
- The initial app creates its own project identity. Linking an existing NyaNinja project across domains requires a dedicated, authenticated project handoff; do not copy project secrets into a URL or guess them.
- No second registry, art database, job queue, or provider integration is introduced.
