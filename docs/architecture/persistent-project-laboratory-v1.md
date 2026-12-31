# Persistent project laboratory v1

Status: implemented on the candidate branch; live Cloudflare restore and production deploy `not_run`  
Inspected baseline: `c993282e8344ea6daf92c5bda9b3d030696cb3e0`  
Date: 2026-12-24 (Europe/Stockholm)

NyaNinja keeps one Operator, one Mission scheduler, one journal and the existing execution and repair computers. This slice names persistent project worlds, wake recipes, two-computer candidate verification, action memory and a Linux repository root. It does not add a second loop, scheduler or memory store.

## Runtime identity

| Surface | Binding | Role |
|---|---|---|
| Linux execution computer | `NyaNinjaExecutionAgent` | Constructs candidates, stores world identity, wakes authorized services, reuses actions |
| Repair computer | `NyaNinjaRepairSandbox` | Independently evaluates frozen acceptance tests with public egress disabled |
| Studio workspace | durable project snapshot | Source of truth for files within 300 files / 4 MiB / 256 KiB |
| Laboratory repository | `/opt/nyaninja-lab` | Project-bound Linux filesystem for repositories that exceed Studio limits |
| Candidate worlds | `/opt/nyaninja-worlds/<name>` | Isolated experimental files; baseline `/workspace` stays unchanged |
| Product source | `/opt/nyaninja-source` | Existing NyaNinja self-engineering checkout; unchanged |

Filesystem snapshots restore writable files only. World identity lives in Durable Object storage and survives snapshot expiration. `processesPreserved` remains false. A mutation that lands while a snapshot is in flight stays dirty and is snapshotted afterwards. Creative project files also persist through the existing workspace revision store; a container snapshot is not the only durable copy.

Computer observation records cgroup CPU quota, memory limits, disk, Godot, Blender, Blender Python and NumPy, MuJoCo and MuJoCo Python. Those facts feed the existing runtime capability snapshot used by `computer_observe`. The current production container start still requests `standard-2` (1 vCPU, 6 GiB RAM, 12 GB disk).

## Implemented / connected / tested / live

| Capability | Implemented | Connected | Tested | Live verified |
|---|---|---|---|---|
| Named baseline / candidate / delivery worlds | yes | `laboratory_world` on the execution agent | unit + local harness | `not_run` |
| Snapshot expiration keeps world identity | yes | world store independent of snapshot id | unit + local harness | Cloudflare TTL expiry `not_run` |
| Declarative wake recipes and service restart | yes | `laboratory_wake` | unit + local preview restart | `not_run` |
| Two-computer candidate verification | yes | `laboratory_verify` uses revision reconstruction for eligible product-source candidates and JSON staging for small isolated worlds | unit + local bubblewrap repair harness | live repair container `not_run` |
| Action memory for install/build/typecheck/test | yes | `project_build` reuse/record hooks | unit + build-plan reuse | `not_run` |
| Large repository on `/opt/nyaninja-lab` | yes | `laboratory_repository` | 301-file local materialize | `not_run` |
| Laboratory acceptance Mission with fault injection | yes | local execution + repair harness | focused test | production Mission `not_run` |

Committed Mission execution can use the same Laboratory through reviewed `laboratory.*` bindings. Chat tools remain available. Standalone Runner compatibility is unchanged. The Repair Sandbox JSON staging path remains limited to 500 files, 256 KiB per file and 12 MiB total. Full-repository Mission verification reconstructs an independent candidate from a trusted revision-pinned GitHub archive plus an independently hashed patch. Archive provenance binds the public commit SHA, Git tree SHA and archive digest; a digest alone is not trusted provenance. Cached extracts are reused only after the sandbox recomputes the extracted tree digest. Copy and apply cannot target the cached base root. Extract and apply receipts bind tree identity without dumping every file hash through the 256 KiB sandbox stdout cap. Studio limits stay 300 files / 4 MiB / 256 KiB. Focused acceptance cannot be reported as full repository verification. Dirty product-source checkouts are preserved and fail closed instead of being adopted as clean Mission work. Writeback preparation re-inspects the current candidate patch digest and stays unpublished. Laboratory receipts bind the existing execution identity, Mission lease, committed task and claim, repository revision, candidate and captured artifact digests. Ordinary-chat `laboratory_verify` reuses the same revision-pinned verifier for eligible product-source candidates and keeps bounded JSON staging for small isolated worlds. Container image digest stays unknown unless an actual image digest is observed; preview-script and toolchain hashes are never substituted for it. Computation reuse keys off compatibility identity, not ephemeral container instance identity. Export captures the declared patch during the same computer execution.

GPU, creative specialists and production deploy are outside this slice.

Application environments reuse this Laboratory identity. Blender native projects persist as workspace text chunks and reopen on wake. Application control ports stay unpublished. See [Universal Application Intelligence v1](universal-application-intelligence-v1.md).

Continuity across a second compatible Mission is recorded in [Computational continuity v1](computational-continuity-v1.md).

P0 correctness repairs and the source-grounded connection matrix are in [Deep system integration — 2026-12-24](deep-system-integration-2026-12-24.md).
