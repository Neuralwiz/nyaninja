# Robot in Studio

The Studio menu links to /robot/. The installed app starts there. The header returns to online chat. The camera is opt-in, with a same-origin permission exception only on /robot/. Audio and geolocation remain disabled. Leaving the page or hiding it stops capture. No images, features or reference frames are persisted or sent to the Operator or a model.

The visible camera crop or selected area is sampled at 96 × 72 on new video frames with a 60 ms minimum interval, falling back to an 80 ms timer. Luminance differences of at least 24 out of 255 count as changed. The overlay displays the magnitude of these differences. A frozen reference replaces the previous frame until cleared, the selection changes or the viewport aspect changes. This measures neither temperature nor object identity. Camera movement and exposure changes can affect the result.

Select a detailed area away from the border and press Följ markeringen. The tracker matches an immutable 11 × 11 luminance template in the full 96 × 72 view using zero-mean normalized correlation. It searches within eight pixels (thirteen on retry) and rejects low contrast, weak matches and competing peaks. After ten misses it pauses until reselection or reset. Switching target or starting tracking discards any frozen comparison. Rotation, scale changes, repeated patterns, abrupt movements and camera shake can break tracking. Konturer uses Sobel gradients on the current crop.

## Reuse decisions

- Neuralwiz/Ninja at 74e0d348326542cc99519e1c717c904483ec071c, src/asset-raster-tools.mjs. Keep bounded fractional cropping in demo/studio/robot/vision.js. Offline decoders and asset operations are unnecessary for video.
- Neuralwiz/planka at 99eb54cdfbaf9853d67f9ad0ec07db67e5f61513, src/rita/ritning.ts. Adapt the luminance-based contrast principle to edge colours in vision.js and the two-tone reticle in robot.css. No source imports, new privileges, storage, network access or parallel runtime. These are additions to the existing sample loop.

The service worker is scoped to /robot/ and uses the network first with a static fallback. Bump the cache version in sw.js when changing the offline shell. Chat and API routes are excluded.

Run `node --test test/robot*.test.mjs` and `node scripts/run-robot-smoke.mjs` with Playwright Chromium installed. On HTTPS verify the final /robot/ response policy, installation from the browser, offline relaunch after first load, camera switching and shutdown on backgrounding on a physical phone.

## Rover lab

Open /robot/lab/ from Robot. The lab is a discrete 8 × 8 game with a deterministic step model, not joint physics or model training. Each turn costs one unit, forward costs two on floor or eight on gravel. The rover starts facing right. Collect all cells before entering the green port. Reset restores the board. Editing discards the current run. Two Dijkstra searches compare command count and cumulative cost using position, heading and remaining pickups. The route overlay is a forecast. Running executes the commands again.

The tab keeps a temporary scenario draft. Export JSON to keep it. Version 1 accepts only a 64-character board with one S, one G, up to three * pickups, floor (.), gravel (~) and walls (#), plus at most 512 F/L/R instructions. Imported data cannot provide scripts or asset URLs. The SVG kit lives in assets.js.

Till Studio requires connectivity and confirmation. It creates a new project via the existing game importer. Five fixed sources and a validated scenario.js are copied. The editable chat prompt contains simulation results and waits for manual submission. No project sync, automatic model invocation or physical control. If a write fails, some files may have reached the new workspace but Studio does not activate the partial project. Run `node --test test/robot*.test.mjs` to check simulation, controls, handoff and camera logic.
