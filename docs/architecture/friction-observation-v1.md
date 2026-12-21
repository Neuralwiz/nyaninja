# Friction observation and Mirror packet v1

Status: implemented on the existing Mission journal, replay authorization and Delegated Intelligence MCP adapter. Not a second journal or research scheduler.

## Why

Ninja's Mirror relay (`Neuralwiz/Ninja` `src/mirror.mjs` at `74e0d348326542cc99519e1c717c904483ec071c`) is an evidence-only handoff: redaction, hop limit, `authority: signal-only`, and no external-send authority. NyaNinja adapts that invariant and binds it to durable journal receipts.

## Contract

- External agents may submit a friction observation for a Mission.
- The observation must cite existing receipt IDs and hashes. Replay IDs of the form `runId:seq:receiptHash` are accepted because that is the identity Mission Replay already returns to external agents.
- Matching a failed, blocked, unknown or `not_run` receipt marks citation provenance `verified_against_journal`.
- Provenance is not semantic support. The concrete claim stays a hypothesis until independently verified, and a matched failure never becomes a work method.
- Evidence layers keep journal integrity, provenance, semantic support, causal evidence and generalization separate.
- A mismatched or missing citation stays `unverified`.
- Model prose is never enough.
- Experience consolidation counts verified and unverified friction without treating either as a causal lesson or promotion.
- Verified friction can wake the observation-mode intelligence pulse, add a Research Frontier question, and is counted by `mission_intelligence_cycle`.
- Mirror packets include citable receipt IDs and hashes so an external agent can bind a later observation to the same journal chain.
- Neither the observation nor the Mirror packet grants permission, changes approval, raises budget or promotes code.

## Routes

- `GET /v1/projects/:projectId/missions/:missionId/mirror`
- `GET|POST /v1/projects/:projectId/missions/:missionId/friction`
- MCP: `nyaninja.mirror`, `nyaninja.friction.submit`

Reads require `mission.read`. Submits require `chat` on a delegated grant, or the owner project key.

## Late feedback and verification

Replay citations match the run, sequence and receipt hash. Repeated delivery
from the same observer reuses the recorded signal. Consolidation includes a
bounded set of friction receipt hashes in its identity, outside execution
success counts. After initial consolidation the Worker can request one
additional zero-model pulse for journal-matched friction. The pulse exposes
only its status and next question. It cannot confer approval or create a skill.

Mirror, replay and verified experience use the same result-digest checks.
A receipt hash alone is insufficient. Conflicting verdicts, unbound rechecks
and stale consolidation windows cannot become positive evidence.
A completed scheduler status on a failed recheck is not recovery. Recovery
requires the independent verification category, not the journal status alone.
The post-run friction pulse rehydrates the journal before the one-pulse guard.
Concurrent deliveries still claim the existing pulse lease with distinct fences,
so only the earliest unexpired lease may complete the cycle.
