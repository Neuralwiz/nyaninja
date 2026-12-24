# Code-first observation P1

Status: implemented candidate on the observation branch. Not a production deployment.

This change stays inside the existing Operator, GitHub inspect tools, journal and observation working set. It does not add a second agent loop, planner, cache store or memory database.

## What changed

- `github_inspect_source` and `github_inspect_public_source` are parallel read tools. The existing Operator already overlaps `concurrency: 'parallel'` reads and keeps writes, approvals and other serial tools behind that batch.
- Independent GitHub reads share a bounded in-flight budget of 4. Extra reads wait; they are not dropped.
- Exact commit pins reuse the verified snapshot and file content. Concurrent pinned reads share one in-flight snapshot or file load. Mutable refs are resolved again.
- Cached file content is bound to SHA-256. A mismatched cache entry is discarded and reread.
- File reads return `contentSha256`, `cacheHit` and an observation record with repository, commit SHA, path and line range.
- The observation working set treats a later different content hash for the same repository, commit and path as stale.

## Bounds

- At most 4 GitHub source reads run at once per inspect tool instance.
- The in-memory source cache keeps at most 64 entries.
- Writes, snapshot mutations, materialization and writeback stay serial.
- Diagnose stays serial.

## Not in this change

- PR #595 source-inspection routing and named-file pre-read remain a separate candidate.
- Live model rounds, repeated reads, cache hits, duration and cost on the seven baseline prompts remain `not_run`.
- Production still serves the previously deployed Worker until a guarded release.
