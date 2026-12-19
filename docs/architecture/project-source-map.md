# Repository Source Map

`inspectProjectSourceMap()` derives a bounded static module map from the existing
workspace file inventory and read interface. It does not execute project code and does
not create a second source of truth.

## Discovered evidence

- Source modules are identified by workspace path, size and SHA-256 from the inventory.
- File contents are read through the workspace reader and checked against the inventory
  digest before their imports or exports are reported.
- Relative static imports, re-exports, literal dynamic imports and literal CommonJS
  `require()` calls are reported with source path and line number.
- Relative imports are resolved against the inspected workspace inventory, including
  common extension and index-file candidates.
- Unresolved and ambiguous relative imports, imports whose targets were not inspected,
  workspace resource imports (such as CSS/JSON), configured alias candidates, external
  imports and strongly connected import cycles are reported separately.
- Entrypoint candidates mean only that no inbound relative import was found in the
  inspected subset.

## Bounds and safety

- At most 1,200 source modules are inspected.
- At most 8 MiB of source content is read; individual source files are capped at 256 KiB.
- Sensitive and generated paths are excluded.
- File reads are digest-checked; invalid inventory entries and content mismatches are
  reported instead of silently trusted.
- Discovered imports are data, never permission to load or execute a module.

## Evidence semantics

Every edge is labelled `lexical_import_candidate`. It is evidence that source text
contains a matching import-like expression, not proof that the module executes in a
specific runtime path. The current implementation is deliberately conservative and
does not claim to produce an AST-accurate call graph, data-flow graph, event graph or
runtime trace.

The existing `game_inspect_project` tool returns this map alongside project
intelligence, game inspection and domain-specific inspection. This keeps discovery in
the existing workspace read boundary and preserves the existing Policy and ToolRegistry
authorization path.

## Known limitations

- The scanner is lexical rather than AST-based; comments, strings and uncommon syntax
  can produce false positives or misses.
- Only relative imports are resolved. TypeScript paths, package exports, bundler aliases,
  virtual modules and package import maps require configuration-aware resolution.
- Dynamic imports with computed expressions and non-literal `require()` calls are not
  resolved.
- Imported symbol usage and function-level call relationships are not inferred.
- A static import edge does not prove runtime reachability, successful loading or behavior.

The next safe extension is configuration-aware resolution and test-to-module linkage,
followed by runtime evidence that can be joined to these static edges. Runtime traces
must remain distinct from static candidates and must never be inferred from them.
