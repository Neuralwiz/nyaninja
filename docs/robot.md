# Robot in Studio

The Studio menu links to /robot/. The installed app starts there. The header returns to online chat. The camera is opt-in, with a same-origin permission exception only on /robot/. Audio and geolocation remain disabled. Leaving the page or hiding it stops capture. No images, features or reference frames are persisted or sent to the Operator or a model.

The visible camera crop or selected area is sampled at 96 × 72 every 80 ms. Luminance differences of at least 24 out of 255 count as changed. The overlay displays the magnitude of these differences. A frozen reference replaces the previous frame until cleared, the selection changes or the viewport aspect changes. This measures neither temperature nor object identity. Camera movement and exposure changes can affect the result.

The service worker is scoped to /robot/ and uses the network first with a static fallback. Bump the cache version in sw.js when changing the offline shell. Chat and API routes are excluded.

Run `node --test test/robot-vision.test.mjs` and `node scripts/run-robot-smoke.mjs` with Playwright Chromium installed. On HTTPS verify the final /robot/ response policy, installation from the browser, offline relaunch after first load, camera switching and shutdown on backgrounding on a physical phone.
