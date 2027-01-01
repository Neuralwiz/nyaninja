# Offline system validation

Run `npm run validate:system` after installing the project dependencies, Playwright with Chromium, Blender and Godot. Set `STUDIO_SMOKE_CHROME` for a custom Chromium executable and `GODOT_BIN` for a custom Godot executable. Run in an isolated development environment. The command creates a new temporary directory and prints its path. Keep the exit status, `validation.json` and Blender's `receipt.json` together with the tested Git revision. A timeout, missing file or nonzero exit is never a pass.

The command measures two separate workflows with scripted inputs and local storage.

- Blender constructs, repairs, exports and restores two rigged fixtures. Each recovered GLB must match its export and Studio hashes. A separate local project imports the same bytes using the engine manifest and its hash-checked chunks. An incorrect hash must leave the workspace unchanged. Godot loads the bound scene, checks the mesh's skeleton and measures a named bone at the midpoint of the expected animation. A change above 0.01 radians establishes motion only.
- Two requests to the local Worker exercise a single Mission journal. Chromium tests a broken puzzle, a regression, the restored build and a repair. The initial result must disclose partial completion. The rollback must be verified against its retest. All three final claims must pass and promotion must remain unauthorized. Inspect the baseline revision alongside each regression. The restoration retest requires the original baseline revision and digest. A rejected candidate cannot substitute for that baseline.

This does not measure live model decisions, creative quality, hosted storage, Godot Web delivery or gameplay with the exported models. A stronger trial must follow one new brief through those boundaries and test input against the same delivered scene.

## Additional offline construction trial

Set `NYANINJA_CONSTRUCTION_BRIEF` to a new brief and `NYANINJA_BLENDER_ARTIFACT_DIR` to a fresh output directory, then run `node scripts/run-autonomous-construction-acceptance.mjs`. With no brief, the original three cases run. This benchmark explicitly submits compiler batches to Blender. It does not enable automatic execution of planning metadata in the Operator. Structural evidence includes measured contact through a declared connector. It cannot certify aesthetics or autonomous authorship.
