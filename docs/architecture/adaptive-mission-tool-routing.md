# Adaptive Mission tool-provider routing

## Purpose

A committed Mission capability can have more than one operator-approved ToolRegistry provider. The dispatcher may select an alternate provider when an earlier provider is unavailable, without letting the model choose executable code or changing the committed capability.

This is deliberately a bounded failover mechanism, not open-ended plugin discovery.

## Configuration

Existing bindings remain valid. An operator may add an ordered `fallbacks` list:

```js
{
  capabilityId: 'research',
  capabilityVersion: '1',
  toolName: 'read_primary',
  toolVersion: '1.0.0',
  fallbacks: [
    { toolName: 'read_secondary', toolVersion: '2.1.0' }
  ],
  permissions: ['web.read'],
  toolCapabilities: ['web.read']
}
```

The primary provider is preferred. Fallback order is explicit and deterministic. Every configured provider must be registered at the pinned version and expose the same execution contract: risk, effects, capabilities, input/output schemas, approval policy, idempotency mode, concurrency mode and budget behavior. A mismatch blocks the capability rather than silently changing semantics.

## Selection and authorization invariants

1. Only operator-owned bindings enumerate provider candidates. Model output and project files cannot add providers.
2. The dispatcher checks all pinned provider identities and contract digests, then chooses the first currently available provider.
3. The selection is made during task authorization, before an approval decision is consumed.
4. The selected provider is cached against the committed Mission ID, plan digest and task ID, then reused for execution. Availability changing after authorization causes a fail-closed result; the dispatcher does not silently switch to a different provider after approval.
5. The selected provider identity is exposed to the trusted tool execution context as `toolProvider`.
6. The existing Mission journal records `mission.tool_provider_selected` with the selected provider and bounded candidate availability observations before execution begins.
7. Existing risk checks, permission checks, owner approval, workspace isolation, Runner fencing, idempotency and independent verification remain authoritative.

## Live health intelligence

The Mission runtime can opt into a pre-dispatch health snapshot with `probeToolHealth: true`. Trusted composition supplies `missionToolHealthProbes` when constructing the runtime. Each probe is pinned to the exact registered tool version and must explicitly declare `sideEffectFree: true`; it receives an `AbortSignal` and has a bounded timeout. Only a structured `available` result makes that provider eligible for this dispatch. `unavailable`, missing, mismatched, malformed, failed and timed-out probes are not eligible; uncertainty is never treated as readiness.

The Core probes only providers enumerated by the committed Mission bindings, deduplicates them, and caps concurrency. Every primary and fallback must carry an exact version pin; stale pins and conflicting versions for the same provider are rejected before any probe runs. Fallback declarations are capped at eight per binding. It emits a digest-bound `mission.tool_health_snapshot` journal receipt before dispatch. Health is applied through a per-dispatch registry view rather than mutating the shared registry, preventing concurrent Missions from racing over global availability. The feature is opt-in so existing deployments retain their current registry-availability behavior until trusted probes are composed and enabled.

Probes must be genuinely read-only: no writes, publishing, resource creation, billable generation, or mutation of external state. Probe adapters are trusted composition code, never model-authored configuration.

## Failure behavior

- Missing provider registration or version mismatch: fail closed.
- Different provider contract: fail closed.
- No configured provider available: task remains blocked.
- Selected provider becomes unavailable after authorization: execution stops; it does not switch after approval.
- A later authorization attempt may select again only when no provider has yet been committed for that task in the current dispatcher instance.

## Scope

This provides deterministic availability-based failover among preconfigured equivalent tools. Health intelligence verifies only the explicitly composed probes for Mission-bound ToolRegistry providers. It does not discover arbitrary integrations, install plugins, choose models, create runtimes, or replace adapter conformance receipts. Runtime-target selection remains a separate evidence-gated adapter workflow. Those require separate trusted discovery and conformance workflows.
