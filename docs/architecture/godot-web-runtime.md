# Godot Web Runtime — export and browser boundary

Status: the first fail-closed export contract and browser isolation profile are implemented. A production exporter, object-storage publisher, iframe host and live Godot browser proof are not yet wired or verified.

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
