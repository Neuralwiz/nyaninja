# Mission Library v1

## Purpose

Mission Library makes prior project work inspectable and recoverable from the Studio without introducing another conversation database. It is a read path over the existing per-project RepairCoordinator Durable Object and Mission event journal.

## API

- \`GET /v1/projects/{projectId}/missions?limit=24\` returns up to 30 newest same-project Mission projections.
- \`GET /v1/projects/{projectId}/missions/{missionId}/chat\` returns a bounded conversation projection and any explicit resumable-run state.
- Both routes authorize through the existing project owner credential. The first-party \`x-nyaninja-project-key\` header and the matching HttpOnly project cookie are accepted; if both are present they must match.
- Responses are \`no-store\`. The list route exposes only the metadata projection returned by the Mission store, never raw event payloads, terminal output, tool arguments, or credentials.
- The list reports \`backfillComplete\`; an in-progress legacy index backfill is visible rather than silently treated as a complete history.

## Studio behavior

The History control loads the project list on demand and filters the returned bounded page locally. Selecting a Mission restores its stored conversation and the latest bounded activity projection. The existing recovery affordance remains the only way to retry an interrupted run: it reuses the recorded run identity and exact pending user message. A Mission that contains an image attachment cannot be automatically resumed because the source image is not persisted in the chat transcript; Studio must ask for the image again.

Opening a completed Mission is a history view. Sending a new request causes the existing Mission lifecycle to create a fresh Mission; Project Memory supplies same-project context from the previous session. The Library never reopens terminal Missions by rewriting their state.

## Trust boundaries

- Every request is re-authorized against the project owner store; a project ID alone is not authority.
- Mission IDs are decoded and validated; the DO re-checks project ownership when it reads Mission data.
- Search text is rendered with \`textContent\`, not HTML.
- Historical text remains untrusted context. Displaying it does not mark its claims as current facts or verified work.
- The Library does not modify Missions, event history, workspace revisions, receipts, or verification outcomes.
