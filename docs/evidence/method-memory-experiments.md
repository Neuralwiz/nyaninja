# Method Memory experiments

Measured values only. No new experiments were run for this note.

## Positive: decision-level A/B/C/D

Fixture: mixed creature, Body–ArmL gap `0.18`. Test: `test/method-memory-studio-reuse.test.mjs` (`A/B/C/D method reuse changes only applicable measured decisions`).

| Arm | Prior method | Operations | Cited identity |
|---|---|---|---|
| A | none | creature `add_primitive`, head `add_metaball`, body `add_metaball`, arm `add_curve`, leg `add_curve` | none |
| B | relevant fused method | same as A, except arm `add_sdf_mesh` | `785d47ee7488d9ad6ddc05d894a65f2f84a27dd10dc0963f357fe5ac92f85463` (`sdf_fuse_disconnected`) |
| C | irrelevant sampling method | same as A | none |
| D | fused method, environment `f`×64 | same as A | none |

## Negative: whole-mission hull/stilts A/B

Reuse selected `add_sdf_mesh`. Independent verification failed `STRUCTURE_UNBOUND`. Related later-mission coverage: `test/method-memory-studio-reuse.test.mjs`.

## Negative: `add_primitive` → `add_sdf_mesh` A/B

Memory changed the selected operation. Both arms repaired identically. The operation change was not a quality or cost win.

## Runtime: identity-bound discover reuse

After one measured invoke, two later `application_discover` calls took `258` ms then `8` ms. Extra Blender runs: `0` and `0`. Test: `test/application-bridge-tools.test.mjs` (`application_discover reuses an identity-bound measured scene instead of inspecting twice`).

## Next research goal

Verified method reuse before the first construction decision (proactive), not only reactive repair after measurement. Not started.
