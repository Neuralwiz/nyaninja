# NyaNinja Studio — interactive concept demo

This is an isolated, dependency-free product concept at `demo/studio/index.html`.

## Run locally

Open `index.html` in a modern browser, or serve the repository root with any static file server and visit `/demo/studio/`.

## Interactions

- The Game Room opens as a full-bleed, edge-to-edge scene.
- Type requests into the floating Operator bar:
  - "show me why the boss misses" → Reality Inspector
  - "show code diff" → Code Inspector
  - "show world" → World Studio
  - "back to game" → fullscreen Game Room
- Click the game scene or choose **Take Control** to hand input to the user.
- Press `Esc` or `Ctrl/Cmd + K` to wake the Operator.
- The room labels can also be used to explore the concept directly.

## Truth boundary

This is a UI/interaction prototype. The game scene, command routing, code diff and evidence values are illustrative demo content. It does not call the NyaNinja Operator, write to the journal, execute code, capture a real game runtime, or produce Proof Receipts. In particular, the Reality view is explicitly demo data and must not be interpreted as verified evidence.

The demo is intentionally isolated from `src/core`, `src/runner`, and the proof pipeline. Product integration should follow only after the actual frontend/transport boundary and authoritative project/mission contracts are established.
