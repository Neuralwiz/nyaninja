# Evidence-bound Visual Critic intake

Status: **strict VLM response contract and deterministic experiment-planner hand-off implemented; model invocation and artifact delivery remain not_run**.

## Data path

`verified Evidence Packet → Visual Critic Evidence → VLM response → strict binding validation → existing Repair Experiment Planner`

`src/reality/visual-critic-intake.mjs` does not call a model. It builds bounded context from a verified packet: exact frame indices, ticks, image digests, Engine-Truth entity IDs, synchronized runtime timeline, deterministic Critic findings, and the registered diagnostic operations.

Every response observation must bind to the exact packet digest, frame index, tick, frame SHA-256, and an entity present in that frame's Engine-Truth snapshot. Each hypothesis must include a falsifiable lever selected from the existing trusted diagnostic operation registry. Model-authored shell commands, arbitrary paths, and new operation IDs are rejected.

## Trust semantics

- A VLM observation is a hypothesis, never a diagnosis or proof.
- Operation risk and execution mode are derived from the trusted registry, never accepted from the model.
- The existing `selectRepairExperiment` chooses the next diagnostic plan deterministically.
- The intake returns `planned_not_run`; it does not dispatch an executor, modify a workspace, append a success receipt, or authorize promotion.
- Model ID, model epoch and engine epoch are bound into the intake digest so stale interpretations can be recognized after runtime/model changes. The packet explicitly preserves the current Engine-Xray trust level (`adapter_declared_requires_runtime_probe`); the VLM hand-off does not upgrade a self-declared adapter into verified Engine-Truth.
- Image bytes remain content-addressed external artifacts; the evidence context carries artifact references, not large image payloads.

## Remaining integration

A production VLM provider must attach the referenced images, call this contract, and persist the validated intake into the same mission evidence stream. A trusted diagnostic executor must then execute the selected allowlisted operation and return its existing receipt. Runtime capture, VLM interpretation, diagnostic execution and repair promotion remain separate statuses; none can be inferred from another.
