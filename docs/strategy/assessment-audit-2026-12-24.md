# Evidensbunden granskning av NyaNinja-bedömningen

Status: daterad granskningsanteckning. Inte live-status.  
Inspektion: 2026-12-24 (Europe/Stockholm)  
Omfattning: dokumentation. Ingen implementation, ingen merge, ingen deploy.

Bedömningen som granskas är ägarens subjektiva genomgång samma dag. Den skiljer arkitektur, integration och produktmognad. Den här anteckningen prövar påståendena mot källa, öppna PR:er/issues och live `/health`. Modellprosa och öppna PR:er räknas inte som live-bevis.

Statusorden nedan betyder:

| Status | Betydelse |
|---|---|
| designed | Beskrivet som avsikt eller kontrakt |
| implemented | Finns i källan på den inspekterade SHA:n |
| connected | Anropas från den verkliga Operator-/chat-kedjan |
| tested | Täckt av tester i källan; den här granskningen körde inte om testerna |
| live | Observerat på den deployade Workern |
| independently verified | Oberoende kvitto bundet till resultatet |

Saknad, inaktuell eller obunden evidens är `not_run`.

## 1. Inspekterade revisioner och vad som inte kördes

| Yta | Observerat 2026-12-24 |
|---|---|
| `origin/main` | `edb1dbc1c2f575776ed03007fee29f3f33d9ad47` |
| `origin/development` | `4fa19696275b5f98a620786f1224c66d79b7ae52` |
| Live `GET https://nyaninja.cryptchat.chat/health` | `ok: true`, tag `edb1dbc1c2f575776ed03007fee29f3f33d9ad47`, timestamp `2026-12-24T19:44:47.030055Z` |
| Health mot `main` | Taggen matchar `main` |
| `development` mot `main` | Två commits före: `5d214b6f` (dokumentation av promotion) och `4fa19696` (merge #602). Inga skillnader i de källfiler den här granskningen citerar. |

En tidigare planinspektion samma dag mot `main` `f7288f73…` och `development` `7dd3e4ff…` är historisk. Den gäller inte som aktuell SHA.

### Öppna PR:er mot `development`

| PR | Titel | Huvud-SHA vid inspektion |
|---|---|---|
| [#603](https://github.com/Neuralwiz/nyaninja/pull/603) | Record Genesis Forge as a designed future track | öppen |
| [#601](https://github.com/Neuralwiz/nyaninja/pull/601) | Add adaptive revision-pinned observation batches on the existing Operator | öppen |
| [#599](https://github.com/Neuralwiz/nyaninja/pull/599) | Admit verified experience receipts into next-task selection | `2feeec50c64a55a639c37efc888f141184affb4e` |
| [#598](https://github.com/Neuralwiz/nyaninja/pull/598) | Reuse pinned GitHub source reads and bound parallel observation | öppen |
| [#597](https://github.com/Neuralwiz/nyaninja/pull/597) | Restyle Studio as Obsidian Intelligence | öppen |
| [#595](https://github.com/Neuralwiz/nyaninja/pull/595) | Route source inspection separately and read named files before the first model call | öppen |
| [#592](https://github.com/Neuralwiz/nyaninja/pull/592) | Prove the Mission chat chain, two-step DAG, and honest unverified delivery | `27c57a618716a23c4cf3ca6928408275fdddea6d` |

[#600](https://github.com/Neuralwiz/nyaninja/pull/600) är mergad till `main` som `edb1dbc1…`. Den här granskningen mergade den inte.

### Öppna issues som bedömningen vilar på

- [#59](https://github.com/Neuralwiz/nyaninja/issues/59) — Prove a complete non-game Mission from owner request to journal-verified delivery. Öppen.
- [#134](https://github.com/Neuralwiz/nyaninja/issues/134) — durable Mission supervisor and automatic continuation. Öppen.

### Kördes i den här granskningen

- `git fetch` av `main` och `development`
- radräkning av `src/runner/worker-api.mjs` och `src/core/agent-loop.mjs` på båda grenarna
- källäsning av de citerade filerna på `development` `4fa19696…`
- `GET /health`
- lista öppna PR:er och de två issues

### Kördes inte

- enhetstester, `npm test`, CI för den här dokumentationsändringen som produktbevis
- Browser Proof, Studio-smoke, WebAgent-smoke
- live `/api/chat`, Mission-DAG, restore, host-wake eller resume
- visuell 3D-granskning, MuJoCo, Godot-export, roverlab
- deploy

`/health` bevisar Worker-identitet och commit-tagg. Det bevisar inte chat-, Mission- eller produktbeteende.

## 2. Bedömningen mot källan

Ägarens kärnpoäng håller: arkitekturen är starkare än produktmognaden. Det som saknas är bevisad samverkan i en verklig Mission, inte fler specialistmotorer.

Betygen 7,2 / 8 / 7 / 6 / 5,5 och delbetygen i tabellen är subjektiva. Den här granskningen behåller tredelningen arkitektur / integration / produktmognad och sätter status per kedja. Den låser inga nya decimalsiffror.

### Påståenden som håller

**Operator-loopen finns.** [`src/core/agent-loop.mjs`](../../src/core/agent-loop.mjs) exporterar `runPolicy` (rad 82) och `runAgent` (rad 149). Checkpoint-formen finns i `checkpointMessages` (rad 95). Idempotenslagret skapas i `runAgent` (rad 151). Ett okänt utfall på ett icke-läsverktyg blockeras med `PRIOR_OPERATION_OUTCOME_UNKNOWN` (rad 1304–1306) i stället för att köras om blint.

**Mission-schemaläggaren kräver oberoende verifiering.** [`src/core/mission-task-graph.mjs`](../../src/core/mission-task-graph.mjs) rad 251–257: `verification.status !== 'passed'` ger `RESULT_NOT_INDEPENDENTLY_VERIFIED`; digest måste matcha resultatet. [`src/core/mission-task-scheduler.mjs`](../../src/core/mission-task-scheduler.mjs) claimar via `store.claimTask` (rad 235–240) och sänker parallellism från kompilerad plan plus runtime-budget (rad 181–194).

**Evidenskedjan skiljer modelltext, verktygskvitto och oberoende verifiering.** [`src/core/journal.mjs`](../../src/core/journal.mjs) kedjar `previousHash` och SHA-256 (rad 81–83) och avvisar korrupt kedja (rad 103–107). [`src/core/mission-outcome-verification.mjs`](../../src/core/mission-outcome-verification.mjs) sätter `outcomeVerification` till `not_run` tills ett oberoende `passed` är digest-bundet (rad 80–83) och sätter `modelCompletionIsNotOutcomeVerification: true` (rad 99). [`src/runner/answer-evidence-policy.mjs`](../../src/runner/answer-evidence-policy.mjs) kräver verktygskvitton för påstådda mutationer och körningar.

**WebAgent-ytan finns i chatthandlern.** [`src/runner/worker-api.mjs`](../../src/runner/worker-api.mjs) importerar browseradaptern (rad 164) och registrerar `createBrowserTools` (rad 2997–3002). `browser_act` definieras i [`src/adapters/browser/browser-tools.mjs`](../../src/adapters/browser/browser-tools.mjs) rad 247. Takeover/handoff skickas från [`src/runner/chat-http-handler.mjs`](../../src/runner/chat-http-handler.mjs) rad 398–400. Live WebAgent-beteende är `not_run` i den här granskningen.

**3D-grunden är verklig.** Filer som finns: [`src/asset3d/ninja-factory.ts`](../../src/asset3d/ninja-factory.ts), [`src/asset3d/asset-graph.ts`](../../src/asset3d/asset-graph.ts), [`src/asset3d/asset-revision.ts`](../../src/asset3d/asset-revision.ts), [`src/asset3d/asset-dna.mjs`](../../src/asset3d/asset-dna.mjs), [`src/asset3d/motion-inspector.mjs`](../../src/asset3d/motion-inspector.mjs), [`src/asset3d/asset-vault.mjs`](../../src/asset3d/asset-vault.mjs), [`demo/studio/asset3d/asset-viewport.js`](../../demo/studio/asset3d/asset-viewport.js).

**Flera konstruktionsvägar finns.** Morfologisk graf, `ninja-factory.ts`, [`src/assets/factory/asset-factory-core.js`](../../src/assets/factory/asset-factory-core.js), [`src/core/creature-graph.mjs`](../../src/core/creature-graph.mjs) med nyckelordsrecept (`kindFromBrief`, rad 20–29), plus Blender-väg beskriven i chat-asset-verktygen.

**Strukturell 3D-kontroll är skild från visuell kvalitet.** [`src/asset3d/asset-verifier.mjs`](../../src/asset3d/asset-verifier.mjs) validerar GLB-bytes och digest. Chat-asset-kvitton sätter `visualQuality: 'not_run'` ([`src/core/chat-asset-tools.mjs`](../../src/core/chat-asset-tools.mjs) rad 197–198).

**Robotik och Godot är begränsade.** [`container/mujoco-experiment.py`](../../container/mujoco-experiment.py) är en bounded MJCF-körning. [`docs/robot.md`](../../docs/robot.md) beskriver ett diskret 8×8-roverspel. [`docs/architecture/godot-web-runtime.md`](../../docs/architecture/godot-web-runtime.md) rad 3: exportkontrakt finns; produktionsexport, publisher, iframe-host och live browser proof är inte kopplade.

**`worker-api.mjs` äger fortfarande chatkomposition.** `runNyaNinjaChat` börjar på rad 735. `/api/chat` routas på rad 6407. Mission-verktygen `mission_commit_plan` och `mission_execute_committed` registreras på rad 4626 och 4664.

**#59 och #134 är öppna.** Live icke-spel-acceptans och alarmväckt Mission-kontinuitet är inte bevisade i den här granskningen.

### Korrigeringar mot bedömningen

- Radantal på aktuell `main` och `development`: `worker-api.mjs` **8269**, `agent-loop.mjs` **1574**. Bedömningen angav 8270 / 1575.
- `creature-graph` ligger i [`src/core/creature-graph.mjs`](../../src/core/creature-graph.mjs), inte under `src/asset3d/`.
- Bedömningen och flera äldre PR-texter kan peka på äldre produktions-SHA:er. Live `/health` visar `edb1dbc1…`, samma som `main`. Inga `4baa29ec`-påståenden hittades i `development`-källa eller docs.
- [`src/runner/mission-production-bindings.mjs`](../../src/runner/mission-production-bindings.mjs) finns. När `MISSION_CAPABILITY_PROFILES_JSON`, `MISSION_TOOL_BINDINGS_JSON` och `MISSION_TASK_VERIFIER_BINDINGS_JSON` saknas returnerar `resolveProductionMissionBindings` reviewed defaults (rad 88–99). Chat anropar den vägen i `worker-api.mjs` rad 4587. [`wrangler.jsonc`](../../wrangler.jsonc) `vars` innehåller inga `MISSION_*`-nycklar (rad 13–16). Det är mer kopplat än 2026-12-21/22-dokumenten säger. Det är inte #59-bevis.
- Reviewed defaults täcker `workspace.read` / `list` / `write` / `edit` (rad 15–76). Runner-dispatch via `MISSION_RUNNER_CAPABILITY_BINDINGS_JSON` är fortfarande opt-in (`worker-api.mjs` rad 1294) och saknas i Wrangler-vars.
- Vanlig chat utan committad Mission-DAG lämnar oberoende verifiering `not_run` när inget oberoende `passed`-kvitto finns. `composeMissionOutcomeVerification` anropas vid `mission.agent_run_completed` (`worker-api.mjs` rad 5611–5613).
- Cognitive skills hämtas i [`src/core/runtime.mjs`](../../src/core/runtime.mjs) rad 238 och 738 som referens. Runtime-grafen säger uttryckligen att Operator hämtar skills som untrusted reference data (rad 678) och att composed strategies inte får ge behörighet eller hoppa över verifiering (rad 680). [`src/reality/cognitive-skill-engine.mjs`](../../src/reality/cognitive-skill-engine.mjs) lagrar primitives som titlar (rad 359), inte verktygsnamn.
- `creatureGraphFromBrief` är en kompatibilitetsväg. Unsupported anatomy returnerar `FACTORY_CAPABILITY_MISMATCH` ([`src/core/chat-asset-produce.mjs`](../../src/core/chat-asset-produce.mjs) rad 190–195) och pekar mot grafkonstruktion. Chat-asset-verktygen säger redan att legacy factory inte ska användas för kreativ konstruktion (rad 77). Ägarskapet är ändå inte en enda primär väg.
- Kontinuitetsmodulerna som bedömningen nämner finns: [`src/core/mission-state.mjs`](../../src/core/mission-state.mjs), [`src/core/mission-task-scheduler.mjs`](../../src/core/mission-task-scheduler.mjs), [`src/core/mission-run-continuity.mjs`](../../src/core/mission-run-continuity.mjs), [`src/core/chat-mission-recovery.mjs`](../../src/core/chat-mission-recovery.mjs), [`src/runner/runner-mission-settlement.mjs`](../../src/runner/runner-mission-settlement.mjs), [`src/runner/chat-run-host.mjs`](../../src/runner/chat-run-host.mjs). `continueAuthorized` finns på både `main` och `development` efter #600. Live resume enligt #134 är `not_run`.

## 3. Påstående, status, evidens, lucka

| Påstående | Status | Evidens | Lucka |
|---|---|---|---|
| En Operator-loop med policy, checkpoint och idempotens | implemented, connected | `agent-loop.mjs` 82, 149, 95, 151, 1304 | Live chat-smoke `not_run` |
| Okänt utfall körs inte om blint | implemented, connected | `PRIOR_OPERATION_OUTCOME_UNKNOWN` | Live replay-fall `not_run` |
| DAG kräver `verification.status === 'passed'` och bunden digest | implemented, connected | `mission-task-graph.mjs` 251–257 | Live tvåstegs-DAG `not_run` (#59) |
| Atomära claims och dynamisk parallellism | implemented, connected | `mission-task-scheduler.mjs` 235–240, 181–194 | Live last/parallellism `not_run` |
| Journal, outcome verification och answer policy skiljer evidenslager | implemented, connected | `journal.mjs`, `mission-outcome-verification.mjs` 99, `answer-evidence-policy.mjs` | Live svarspolicy `not_run` |
| WebAgent: Browser Run, `browser_act`, takeover | implemented, connected | `worker-api.mjs` 164, 2997–3002; `browser-tools.mjs` 247; `chat-http-handler.mjs` 398 | Live browser-session `not_run` |
| Reviewed Mission-defaults för workspace-capabilities | implemented, connected i källan | `mission-production-bindings.mjs` 15–99; `wrangler.jsonc` utan `MISSION_*` | Live icke-spel-leverans `not_run` |
| Runner-capability-bindings | implemented, opt-in | `MISSION_RUNNER_CAPABILITY_BINDINGS_JSON` | Saknas i Wrangler; live `not_run` |
| Vanlig chat utan DAG | connected | `composeMissionOutcomeVerification` default `not_run` | Oberoende produktverifiering saknas |
| Settlement wake / `continueAuthorized` | implemented, connected; live Worker-tagg matchar `main` | `chat-run-host.mjs` 39; `/health` `edb1dbc1…` | #134 live resume `not_run` |
| Cognitive skills som referens | implemented, connected | `runtime.mjs` 238, 678, 680 | Påverkar inte verktygsnamn på `main`/`development` |
| #599 verified-lesson ranking | designed/implemented på öppen PR | PR #599 huvud `2feeec50…` | Inte på `main` eller live; live autonomy `not_run` |
| #592 Mission-kedja och `completed_unverified` | designed/implemented på öppen PR | PR #592 huvud `27c57a61…` | Inte på `main` eller live |
| 3D-fabrik, graf, revision, DNA, motion, vault, viewport | implemented; produktexpansion pausad | `src/asset3d/*`, `demo/studio/asset3d/asset-viewport.js` | Visuell kvalitet, runtime och fysik `not_run` |
| Asset-verifier | implemented strukturell GLB-validering | `asset-verifier.mjs` | `visualQuality: 'not_run'` |
| `creatureGraphFromBrief` | implemented kompatibilitetsväg | `creature-graph.mjs`; `FACTORY_CAPABILITY_MISMATCH` | Inte en enda primär konstruktionsväg |
| MuJoCo | implemented bounded experiment | `mujoco-experiment.py` | Inte ett robotiklabb |
| Roverlab | implemented diskret spel | `docs/robot.md` | Inte fysisk dynamik |
| Godot Web | implemented exportkontrakt; produktion designed | `godot-web-runtime.md` rad 3 | Export, publisher, live proof `not_run` |
| `worker-api.mjs` storlek och ansvar | implemented | 8269 rader; chatkomposition kvar | Förståelse-/testgräns, inte ett livefel |
| #59 komplett icke-spel-Mission | designed acceptans | issue öppen | live `not_run` |
| #134 durable continuation | designed/delvis implemented | issue öppen; wake-kod på live `main` | live resume `not_run` |

## 4. Integrationsstatus

```mermaid
flowchart TD
  ownerIntent[OwnerIntent] --> operator[OperatorLoop]
  operator --> tools[ToolRegistry]
  operator --> missionDag[MissionDAG]
  tools --> receipts[RunJournal]
  missionDag --> verifier[IndependentVerifier]
  verifier --> receipts
  receipts --> answerPolicy[AnswerEvidencePolicy]
  learning[CognitiveSkillsAndLessons] -.-> operator
  specialist[Paused3DRoboticsGames] -.-> tools
```

- Operator, journal, answer policy och WebAgent: connected i källan. Live produktbeteende kräver separat smoke, inte bara `/health`.
- Mission DAG: implemented och delvis connected via reviewed defaults. Live icke-spel-leverans `not_run` (#59).
- Kontinuitet: recovery, checkpoint och settlement finns. Wake-koden finns på live `main` efter #600. #134 live resume `not_run`.
- Lärande: observation/reference connected. Nästa verktygsval är svagt påverkat på `main` och `development`. #599 är kandidat.
- 3D / robotik / Godot: preserved, paused, inte expansionsmål. Se [Engineering core focus](engineering-core-focus-2026-12-21.md).

## 5. De fyra bristerna A–D, uppdaterade

### A. För mycket ansvar i centrala filer

Bedömningen håller i sak. Aktuella radantal är 8269 och 1574. `worker-api.mjs` komponerar fortfarande chat, registrerar verktyg och kopplar Mission-körning. Extraktion ska följa verifierade runtime-gränser, inte en mekanisk uppdelning. Storlek är ett underhållsproblem. Den är inte i sig bevis på saknad Mission-kedja.

### B. Mission-systemet behöver bevisa verklig kontinuitet

Modulerna finns. Reviewed workspace-defaults gör DAG-vägen mer kopplad än äldre dokument säger. Live bevis saknas fortfarande för: samma Mission efter avbrott, rätt projekt, revision, budget, inga upprepade sidoeffekter. #59 och #134 är öppna. Öppna kandidater #592 och wake på `main` ändrar inte live-status förrän en kontrollerad live-körning finns.

### C. Learning Engine måste påverka verkliga beslut

På `main` och `development` hämtas skills som referens. Retrieval mappar inte primitives till verktygsnamn. #599 försöker föra verifierade kvitton in i nästa verktygsval. PR:n är öppen mot aktuell `development` `4fa19696…`. Live autonomy är `not_run`. En öppen PR är inte produktbevis.

### D. 3D och fysik är inte en färdig simulering

Bedömningen håller. Fyra bevis ska hållas isär:

1. Konstruktionen är giltig.
2. Modellen ser ut som avsett.
3. Modellen fungerar i avsedd runtime.
4. Fysik eller vetenskapliga egenskaper är validerade.

Strukturell GLB-validering täcker bara det första. Chat-kvitton lämnar visuell kvalitet `not_run`. MuJoCo är bounded. Roverlabbet är diskret. Godot-produktion är inte kopplad. De här ytorna förblir pausade.

## 6. Rekommenderad nästa energi

Bevisa en verklig Mission-kedja på den befintliga Operatorn: ägarens mål → chat → Operator → committad DAG → oberoende verifiering → bundna kvitton → leverans → restore, med samma `missionId`. Specialistytor förblir pausade. Inga nya agentloopar, schemaläggare eller minneslager.

#592 och #599 är öppna kandidater mot `development`. De ska bedömas på egen SHA, CI och eventuell senare live-körning. De ingår inte i live-status för `main` `edb1dbc1…`.

## 7. Verifiering av den här granskningen

- Inga runtime-, browser- eller deploy-påståenden utöver `/health`-taggen.
- Dokumentation only.
- Push av `docs/**`, `**/*.md` och `README.md` är path-ignorerad i [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml). En pull request kan fortfarande starta `verify`, eftersom `pull_request` saknar path-filter.
- Efter skrivning finns commit-SHA i PR:n. Checks run: källinspektion, radräkning, `/health`, PR-/issue-lista. Checks not run: tester, browser, live Mission, deploy.
- CI-, runtime-, browser- och deployment-evidens för nya produktpåståenden saknas utöver den observerade health-taggen.

## 8. Senare avstämning samma dygn

Den ursprungliga inspektionen ovan är historisk. Den gäller SHA:erna i avsnitt 1.

Senare samma dygn, 2026-12-24 kväll (Europe/Stockholm):

| Yta | Observerat |
|---|---|
| `origin/main` | `c4ed7274f8e7b47cfd4361283f30e17e0bb8a1d1` |
| `origin/development` | samma SHA som `main` efter fast-forward |
| Live `/health` | `ok: true`, tag `c4ed7274f8e7b47cfd4361283f30e17e0bb8a1d1`, timestamp `2026-12-24T21:19:49.79787Z` |
| Health mot `main` | Taggen matchar `main` |

#592, #595, #597, #598, #599, #601 och #603 är mergade. De är inte längre öppna kandidater. Issues #59 och #134 är fortfarande öppna. Live non-game Mission delivery och live resume är fortfarande `not_run` i den här avstämningen.

Öppna PR:er direkt mot `development` vid avstämningen: #604, #608 och #610. Öppna staplade kandidater: #611 mot #610, #613 mot #611, #614 mot #613 och #615 mot #614. #607 stängdes utan merge som ersatt av #610. En öppen PR är inte `main` och inte live.

## 9. Senare avstämning 2026-12-25

Avsnitt 1–8 är historiska. De gäller de SHA:er som anges där.

2026-12-25 (Europe/Stockholm), före den här dokumentåterföringen:

| Yta | Observerat |
|---|---|
| `origin/main` | `45cbe214dea3ce724b64191e026293ea41a1838a` |
| `origin/development` | `b3e6d6ce8d83a4cfd385a6a68a3542ffc0cd9286` (samma träd som `main`) |
| Live `/health` | `ok: true`, tag `45cbe214dea3ce724b64191e026293ea41a1838a`, timestamp `2026-12-24T23:56:19.588104Z` |
| Health mot `main` | Taggen matchar `main` |

Laboratorie-, kontinuitets-, evidens- och adaptive-capability-kedjan från #610–#615 och #620 är inne i `main`. `computer_observe` finns på `main`. Issues #59 och #134 är fortfarande öppna i den här avstämningen. Live icke-spel-Mission och live resume är fortfarande `not_run`. En öppen PR är inte `main` och inte live. Den här anteckningen är inte aktuell produktstatus.
