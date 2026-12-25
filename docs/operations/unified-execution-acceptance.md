# Unified execution identity acceptance

Status: prepared; not executed  
Date: 2026-12-25 (Europe/Stockholm)  
Do not merge, deploy, raise Mission budgets, resume paid Missions or publish writeback without explicit owner authorization.

This procedure prepares independent acceptance objectives on the existing Operator, Mission, execution computer and Repair Sandbox. Fabricated evidence and acceptance-only execution routes are not allowed. Unit tests are not production readiness.

## Integration candidate

The review candidate is PR `#659` on `cursor/final-integration-bc8c`, stacked on `#658`. It consolidates:

- `#653` Laboratory Mission bindings
- `#655` Laboratory continuity
- `#657` revision-pinned independent verification
- `#654` execution-reality identity
- `#652` `repository.observe`
- `#658` unified execution identity, claim binding and compatibility reuse
- `#649` documentation, if still independently useful after this candidate

Do not merge or deploy this candidate without explicit owner authorization.

## Honest verification scopes today

These scopes can execute on the current Repair Sandbox envelope without raising CPU, timeout or memory limits and without enabling verifier network access:

- Focused or affected revision verification of an eligible product-source candidate, reconstructed from a public commit archive and independently hashed patch
- Bounded JSON staging for isolated laboratory worlds and other small inputs within 500 files, 256 KiB per file and 12 MiB total
- Independent re-read of workspace, repository observation and Laboratory inspect receipts

These scopes stay `not_run`:

- Full repository `npm test` when more than 100 discovered tests would run
- Any verification that would require constructor `node_modules`, unrestricted network, or a raised sandbox envelope
- Live production Laboratory or Repair Sandbox execution until the candidate is authorized, deployed and observed

Constructor-controlled dependencies are not trusted verification state. A reused extract never reuses an acceptance verdict.

## Production activation checklist

Complete every item from live evidence. Missing, stale or unbound evidence stays `not_run`.

1. Record the exact candidate SHA.
2. Confirm exact-head CI `verify` is green on that SHA. Record checks that did not run.
3. Record live `/health` tag and Worker identity `nyaninja-repair-control` before any authorized deploy.
4. After an authorized deploy, record Worker revision, version id and `/health` tag.
5. Observe the running container: instance identity, start revision, toolchain identity, preview-script digest, Blender availability. Report container image digest as unknown unless an actual image digest is observed.
6. Confirm Laboratory availability: product-source checkout, inspect, construct, export.
7. Confirm independent verifier availability: Repair Sandbox binding, revision evaluator, network blocked, constructor workspace not authoritative.
8. Re-read Mission budget and authorization state from live storage.
9. Rollback: keep the previously deployed Worker tag; do not rename or recreate the Worker, Durable Object namespaces, R2 bucket or rate-limit resources. Redeploy the previous authorized `main` SHA through the guarded production path if the owner authorizes rollback.

## Mission A — existing creature preview

Mission `creature-20261225` stays paused until all of the following are true:

1. The execution-reality repair is authorized and deployed.
2. The running container is observed, including Worker revision, container instance and start revision.
3. Blender and `glb-preview.py` are confirmed on that container.
4. The prior preview failure is reclassified against the changed implementation and environment.
5. Remaining authorized budget covers the next reservation.

Then, and only then:

1. Preserve the revised GLB `candidate-fc7d7a1f044aa20f683d8fd01b625208` / `b98e712142f0b13c6ab4fc8f4bc60abb11047dda54413199680d3f24495e2533`. Do not regenerate the GLB.
2. Confirm the deployed transfer repair by capturing `preview.png` during the same computer execution.
3. Recalculate the next reservation from live Mission storage.
4. Resume only with sufficient authorized budget.
5. Publish and inspect a real PNG through the existing project asset store.

Last observed remaining budget was `104049` microUSD against a next reservation of `114200` microUSD. Those figures must be re-read from live storage before any resume. No PNG is currently published.

Measure: artifact identity, model calls, execution time, cost, independent verification and whether the existing GLB was reused.

## Mission B — reserved working-set defect

Use ordinary chat and committed Laboratory execution. Do not add an acceptance-only tool or route. Do not hardcode the solution.

Follow [Working-set live Mission acceptance](working-set-live-mission-acceptance.md). The Mission must independently repair the reserved `product_source_checkout` observation-invalidating defect.

Missing, stale or unbound evidence stays `not_run`. Constructor receipts cannot unlock dependents.

Measure: artifact identity, model calls, execution time, cost, independent verification and work avoided.

## Mission C — subsequent related reuse

After Mission B produces a verified method or computation, run a subsequent related engineering task on the same project. Demonstrate actual computational or verified-method reuse. Ephemeral container instance replacement must not by itself invalidate compatible reuse. Toolchain, inputs, security configuration or artifact integrity changes must invalidate reuse. Render caching stays inactive.

Measure: reused computation or verified method, model calls, execution time, cost, independent verification and work avoided.

## Release

1. Promote to `main` only after exact-SHA checks pass and the owner authorizes merge.
2. Deploy only through the guarded production path.
3. After deployment, verify live `/health` and a representative smoke test.
4. Do not resume paid Missions, raise budgets, provision infrastructure or publish writeback without explicit owner authorization.
