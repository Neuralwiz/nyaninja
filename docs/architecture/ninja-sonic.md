# Ninja Sonic

Ninja Sonic is an opt-in, browser-local auditory projection of live Studio activity. It consumes the same normalized phase events that already drive the chat activity timeline; it does not create a second journal, agent, task scheduler, or source of truth.

## First vertical slice

- The Studio header contains an explicit sound toggle. Sound is off by default and Web Audio is initialized only after a user gesture.
- Live tool, workspace, asset, build, stall, handoff, and failure phases map to a small semantic vocabulary: activity, checkpoint, warning, and error.
- Historical replay is silent. High-frequency model narration and generic status chatter are ignored.
- A checkpoint is deliberately not called a verification success. A successful tool/build phase does not prove that the overall mission or artifact is correct.
- Sound synthesis runs in the browser and cannot block, authorize, retry, or change agent execution.
- No microphone input, audio upload, persistent recording, or music-command interpretation is included in this first slice.

## Event contract

The Studio emits a local `nyaninja:sonic-event` browser event with a bounded projection: `phase`, `tone`, `toolName`, `label`, `occurredAt`, and `replay`. It intentionally excludes prompt text, tool arguments, file contents, credentials, and raw journal payloads.

`classifySonicEvent` is deterministic and side-effect free. `createSonicSynth` is a browser audio adapter. The sound toggle is opt-in; unsupported or suspended audio contexts fail closed without affecting the active mission.

## Mission Replay (first session-local slice)

- mission-replay.js captures bounded metadata from the same Studio event contract: mission ID, epoch, sequence, phase and tone, plus an in-memory reference to the owning turn.
- The event list is held in browser memory only (up to 600 events per mission and 12 mission buckets); it is not a durable journal or cross-device history.
- Replayed history is collected for navigation but remains silent in the live Sonic listener. Replay audio is explicitly user-started and time-compressed.
- When a mission is reopened, duplicate receipt identities refresh their in-memory turn target so navigation cannot remain attached to a detached prior DOM tree. Closing the replay dialog with Escape stops playback.
- Selecting an event scrolls to the owning chat turn and, when available, the exact timeline row identified by its stream sequence.
- Prompts, tool arguments, file contents, credentials and raw journal payloads are not copied into the replay store.

## Next steps

1. Bind replay items to independently verified durable journal receipt references, not only SSE sequence numbers.
2. Add a low-noise activity mixer with per-agent identity only where the event stream exposes trustworthy agent identity.
3. Add explicit verification sonification only when a verifier receipt and its status are present in the event contract.
4. Consider microphone/music control only as a separate, permissioned intent adapter with confirmation before consequential actions.
