# Adaptive capability acceptance

This procedure is prepared and was not executed against production.

1. Confirm production `/health` still reports the authorized main tag. Do not deploy this candidate without explicit authorization.
2. On an authorized non-production Mission, ask the Operator to audit claimed capability-graph connections against repository source.
3. Confirm `capability_acquire` searches existing tools first, independently verifies the candidate, then registers `capability_connection_audit`.
4. Confirm the Mission answer reports source-present and descriptive-only connection counts from the audit receipt.
5. Repeat a compatible Mission and confirm capability reuse.
6. Inject stale revision, corrupted artifact, incompatible environment, denied permission, exhausted budget and failed independent verification. Each case must fail closed and must not register the tool.
7. Revoke the acquired tool and confirm later calls fail closed.
8. Run `node scripts/run-adaptive-capability-mission.mjs`.

Also run `node scripts/run-capability-reuse-mission.mjs` for isolated construction-package reuse across two local Missions, and `node --test test/capability-evolution.test.mjs` for durable restart reuse of the same admitted package.

Live Cloudflare restore, production Mission and deploy remain `not_run` until separately authorized.
