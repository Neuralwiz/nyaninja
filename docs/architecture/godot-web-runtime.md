# Godot Web Runtime — export and browser boundary

Status: the fail-closed export contract, engine-neutral adapter selection, Godot Web build planner and byte-verified export manifest are implemented with tests. Production `project_build` now probes the Laboratory Godot binary and export templates, keeps runtime selection fail-closed, and calls the existing Godot pipeline only when conformance and publication boundaries exist. Missing Godot, missing templates, missing conformance or missing publisher stay `blocked`/`not_run`. The production exporter, object-storage publisher, iframe host and live Godot browser proof are not yet verified.

Studio requires project.godot and export_presets.cfg at the workspace root. Referenced project binaries use their stored public/assets paths and the verified binary input digest participates in build identity. The probe selects the matching web_nothreads_release.zip. A missing conformance receipt or publication boundary stops automatic retries. These checks do not prove that the scene instantiated a model.
## Supported first target

- Godot 4 HTML5 export.
- Compatibility renderer (WebGL 2).
- Single-threaded export by default. Threaded exports are rejected until the runtime explicitly provisions and verifies cross-origin isolation.
- Required export inventory: one HTML entrypoint, one JavaScript loader, one WebAssembly module and one PCK pack.
- Export inventory is normalized and SHA-256 digested. This digest identifies metadata; the publisher must independently hash uploaded bytes and compare them before promotion.

## Browser isolation

Games must run on a dedicated HTTPS origin distinct from the Studio origin. The runtime origin must be a dedicated origin distinct from Studio. The iframe may use `allow-same-origin` within that isolated origin so Godot can fetch its WASM/PCK files and use browser storage; never host game exports on the Studio origin. Keep the explicit origin separation as a hard precondition. Use an explicit message bridge with a versioned schema for approved host capabilities. The CSP profile limits scripts, workers, connections and frame ancestors to the Studio origin.

Do not serve untrusted game exports from the Studio origin. Do not pass credentials, cookies, Durable Object identifiers or ambient API tokens into the game frame.

## Required production integration gates

1. Export Godot projects in an isolated build runner; pin the Godot version and export template digest.
2. Upload all files to a project-scoped immutable artifact prefix; verify byte digests after upload.
3. Publish a manifest binding project, source revision, engine version, renderer, export inventory digest and build attempt.
4. Launch the immutable artifact URL in the isolated browser origin.
5. Collect browser resource errors, page errors, WebGL context loss, startup timing and explicit game-ready handshake.
6. Reuse the existing artifact playtest and Engine-Xray pipeline; do not create a second journal or playtest engine.
7. Promote only when the exact manifest digest and browser evidence match the candidate artifact.

A metadata-valid export is not a successful build, a running game or a deployment. Those states must remain separate.

## Browser Run readiness handshake

The Browser Run adapter now has a Godot-specific probe builder and evidence validator in
`src/adapters/game/godot-web-runtime.mjs`. It captures page/resource/console errors,
visible canvas state, WebGL context loss, and whether the manifest's WASM and PCK
resources were actually requested.

The export template must publish this marker only after Godot's `engine.startGame()`
promise resolves:

```js
window.__NYANINJA_GODOT__ = Object.freeze({
  schema: 1,
  engine: 'godot',
  major: 4,
  state: 'ready'
});
```

This marker is a startup handshake, not proof of gameplay correctness. Browser evidence is
accepted only when it is bound to the exact artifact and inventory digests, the runtime
origin matches, the canvas is visible, the WASM and PCK are loaded, and there are no
captured page errors or WebGL context losses. A page that merely reaches
`document.readyState === 'complete'` remains `runtime_not_ready`.

The probe returns evidence in a shape intended for the existing Browser Run execution
adapter. `runGodotArtifactPlaytest` now gates the existing `runArtifactPlaytest` entrypoint:
only a ready, digest-bound Godot runtime is handed to the shared gameplay playtester and
its existing claim ledger. A failed startup explicitly records gameplay as `not_run`;
it is never reported as a successful playtest. This adapter does not publish artifacts
or promote builds.


## Evidence-gated build planning and byte manifest

The Godot adapter now exposes a pure build planner in
src/adapters/game/godot-web-build.mjs. It reads the exact project.godot and
export_presets.cfg snapshot, verifies their hashes, checks the project's minimum
Godot feature version and Web-compatible renderer, and selects a Web export
preset only when it is unique or explicitly named. Multiple presets are never
silently guessed. Output paths are restricted to the project's dist/ or build/
tree, and the plan contains argv arrays rather than model-authored shell strings.

The plan requires a runtime target selected by Core and verified probe evidence
that matches the exact Godot executable path, binary digest, export-template
digest and engine version. A different binary or template cannot reuse the old
selection proof.

The byte-manifest builder accepts the actual exported file bytes, calculates
each SHA-256 and MIME type, validates the HTML/JavaScript/WASM/PCK inventory,
and binds the manifest to project ID, source revision, build attempt and
toolchain pins. It returns metadata only; the caller retains bytes for a future
immutable upload. This is separate from the existing small npm artifact bundle,
whose per-file and total size limits are not suitable for Godot exports.

The explicit Godot adapter currently declares planning and inventory validation
as supported; browser startup probing and gameplay playtesting remain
best-effort; export execution, immutable publication and isolated preview
hosting are explicitly unsupported on the production `project_build` path.
The Laboratory image installs checksum-pinned Godot 4.7-stable and matching
export templates, and `container/godot-laboratory-verify.py` fail-closes when
the binary or templates are missing. That image proof is not a production
`project_build`, artifact upload, live browser, or gameplay claim.

The regression fixture uses VOWROT's real project.godot from commit
0b19795a14debd1e4a47ce83d4ee1ee480e5807a. Its export preset is synthetic:
VOWROT does not currently contain export_presets.cfg. The fixture proves
configuration compatibility only, not a successful export.

## From stored GLB to PackedScene

With a root `project.godot`, the candidate receipt offers `godotBinding`. Pass its
`candidateId` and `candidateSha256` with a brief to `chat_asset_bind`. The tool
verifies the product model, adds a game reference to the same bytes and creates
a reusable scene under `scenes/nyaninja/`. Retrying an interrupted write can reuse
the reference. An edited scene is never replaced. Each generated scene references
a digest-pinned binary and counts toward the shared build transfer limit.

Instance the returned `bind.resource` in the intended scene separately.
Binding provides no evidence of placement, gameplay, web export or publication.
The Blender action test imports a rig through the candidate tool, hydrates game
inputs, instantiates the result in headless Godot and checks the mesh, rig and
Attack clip before exercising combat events on the same bytes.
