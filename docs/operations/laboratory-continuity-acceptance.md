# Laboratory continuity acceptance and release procedure

Status: prepared; not executed  
Date: 2026-12-24 (Europe/Stockholm)  
Candidate branch: `cursor/computational-continuity-6ac2`  
Do not merge, deploy or run this procedure against production without explicit authorization.

This procedure is the production acceptance path for the persistent laboratory and computational continuity. A local harness pass is not live verification.

## Preconditions

1. Exact-head CI `verify` is green on the candidate SHA.
2. `development` contains the laboratory and continuity commits, or the candidate is the reviewed head.
3. Production Worker identity remains `nyaninja-repair-control`. Do not create a second Worker, Durable Object namespace or R2 bucket.
4. Live `/health` tag is recorded before any authorized deploy.
5. Owner authorization is required for merge to `main`, production deploy, and any live container experiment that mutates production project state.

## Controlled Cloudflare experiment

Run only on an authorized non-production or owner-approved project computer.

1. Bind one project to `NYANINJA_EXECUTION` and `NYANINJA_REPAIR_SANDBOX`.
2. Establish a baseline world with `laboratory_world`.
3. Materialize a repository that exceeds Studio workspace limits at `/opt/nyaninja-lab`.
4. Run `project_build` and record install identity, cold latency and installation time.
5. Independently evaluate the candidate with `laboratory_verify`.
6. Stop the execution container. Confirm `processesPreserved: false`.
7. Restore the project world. If the snapshot expired, rematerialize from durable workspace and laboratory records; world identity must survive.
8. Wake only allowlisted required services. Confirm preview, source revision and environment genome.
9. Start a second compatible Mission on the same project. Confirm install reuse, test re-run, unchanged remaining budget and intact evidence digests.
10. Inject expired snapshot, lost preview process, corrupted action record, incompatible genome, stale lease and concurrent reuse. Each injection must fail closed.

## Measurements

Record cold versus restored latency, installation time, model calls, cache hits, correctness, infrastructure cost and recovery outcome. Missing measurements stay `not_run`.

## Release

1. Promote to `main` only after exact-SHA checks pass and the owner authorizes merge.
2. Deploy only through the guarded production path in [Production Worker operations](production-worker.md).
3. After deploy, verify live `/health` and one representative laboratory inspect. A successful build is not a successful restore.
4. If restore, wake or reuse fails, stop. Do not retry by creating a new Worker or wiping Durable Object state.
