# Slot Intelligence – teknisk kartläggning (fas 1)

Status 2026-12-07. Källor: `Neuralwiz/frankstudio` @ `8c16cb1` (läst, aldrig ändrad) och NyaNinja `main`.
Allt nedan om Frankstudio är läst ur källkoden eller observerat i en lokal körning med lekpengar; inget är en matematisk certifiering.

## 1. Arkitekturbeslut (en arkitektur, fem lager)

| Lager | Ansvar | Var i NyaNinja |
|---|---|---|
| NyaNinja Core | Mission Core, agentloop, verktyg, journal, självreparation | `src/core/*`, `src/runner/*`, `src/repair/*` (oförändrat, inga slot-regler) |
| Slot Intelligence | Förstå slotprojekt och slotprotokoll (pluggbart) | `src/adapters/slots/slot-project-inspector.mjs` (källinspektion), `src/adapters/slots/frank-floor-protocol.mjs` (frank.*-plånboksprotokollet) |
| Production Engine | Spelgenerering, assets, matte, motor | befintligt: `game-asset-*`, `game-art-bible`, `game-runtime-kit`, `game-production-guidance` |
| Verification Engine | Oberoende verifiering, evidens | `src/verification/wallet-round-audit.mjs` (domänneutral revision), `src/verification/wallet-floor-harness.mjs` (Playwright-lobby), `game-claim-ledger`, `artifact-playtest`, Browser Run |
| Frankstudio | Referenslabb | extern, skrivskyddad; fixar levereras som diff-filer |

Regel: kärnan och Verification Engine känner inte till meddelandenamn som `frank.spin`. Protokollet är en plugin som översätter meddelanden till generiska observationer (insats, utbetalning, plånbok före/efter, rundlogg, skärmsaldo).

## 2. Frankstudio – spel och motorer

Monorepo, ett Vite-projekt per titel, gemensam lobby `_floor`, gemensam HUD `_chrome` (alias `@chrome`). Alla 11 titlar byggs lokalt med `npm ci && vite build --base ./` (verifierat 2026-12-07, 11/11 gröna).

| Titel | gameId | Stack | Matte | Mål-RTP (deklarerad) | Rundlogg `frank.round` | HUD |
|---|---|---|---|---|---|---|
| Ashfall Phoenix | ashfall | React + zustand | `src/lib/game-math.ts` | 0.96 | ja (`store/casino.ts`) | pngo |
| Aurelion | aurelion | vanilla TS | `src/math/{engine,round,rng}.ts` | 0.96 | ja (`win: paid`, avrundad) | pngo |
| Boo Lantern | boo-lantern | vanilla TS | `src/math/rng.ts` | 0.96 | **nej** (bara `frank.spin`) | pngo |
| Fury of Anubis | anubis | React + zustand | `src/lib/game-math.ts` | 0.965 | ja | pngo |
| Kiln Crow | kiln-crow | gsap | `src/math/rng.ts` | 0.96 | **nej** | sota |
| Le Pregnaum | pregnaum | gsap | `src/math/{engine,round,rng}.ts` | 0.9634 | ja (`win: info.win`, oavrundad) | pngo |
| Moolympus | moolympus | vanilla TS | `src/math/{engine,round,rng}.ts` | 0.96 | ja (`win: paid`) | sota |
| Neon Kitsune | kitsune | React + zustand | i komponenten | – | ja | pngo |
| Prism Flock | prism | React + zustand | `src/lib/game-math.ts` | – | ja | pngo |
| The Grift | grift | gsap | `src/math/{engine,round,rng}.ts` | 0.9634 | ja (`win: info.win`, oavrundad) | sota |
| Void Leviathan | leviathan | React + zustand | `src/lib/game-math.ts` | – | ja | pngo |

Två generationer: fyra TS-titlar med ren `src/math` (engine/round/rng, `playPaidSpin` som gemensam penningväg för klient och RTP-skrivare) och fem React-titlar med en delad `store/casino.ts`-brygga.

**RNG.** `mulberry32` med seed i skrivarna (`print:rtp`) – reproducerbart. Live: `mintUint32()` per runda, seeden loggas i rundloggen (`seed`), så varje runda kan spelas om deterministiskt. Ingen titel har förseglad/certifierad RNG (står själv i `MATH.md`).

**Simulatorer och tester som finns.** `print:rtp` (8 titlar), `The Grift/scripts/test-seed-replay.ts`, `hunt-envelopes.ts`, `_floor/scripts/rtp-audit.mts`, `rtp-diag.mts`, `_floor` enhetstester (`test-wallet/journal/limits/auth/cashier-store`). Inga webbläsartester av spel–lobby-kontraktet fanns – det är luckan Frank floor fyller.

## 3. Plånboks- och rundkontraktet (lobby ⇄ spel)

Samma origin, `postMessage` mellan iframe och `_floor`:

1. spel → `frank.ready { gameId }`
2. lobby → `frank.wallet { cashSek, bonusSek, fsLeft, stakeSek, fsTotal }` (igen efter varje bokning)
3. spel → `frank.round { round }` – revisionsspåret (`_floor/src/journal.ts`: id, gameId, mode, bet, stake, seed, win, creditBefore, creditAfter, grid, fsLeft, bonuses)
4. spel → `frank.spin { stakeSek, paidSek, casinoFs, inFeature, buy }` – det plånboken bokför (`_floor/src/wallet.ts applySpinMessage`, öresavrundning via `money()`)
5. spel → `frank.lowBalance { stakeSek, haveSek, soft }` när saldot inte räcker; `_floor` öppnar då sin påfyllningslåda
6. spel → `frank.fsDone`, `frank.lobby`

Semantik att känna till:
- `creditBefore` i rundloggen är saldot **efter** att insatsen dragits (Grift `slot.ts:288`). Harnessen mäter detta i stället för att anta (`creditBeforeMeaning: after_stake`).
- `postRound` avrundar utbetalningen till öre; `commitRound` loggar i Grift och Le Pregnaum den oavrundade vinsten → loggen och plånboken kan skilja på bråkdelar av ett öre.
- För lite saldo: spelet skickar `frank.lowBalance` och gör inget mer själv; skärmen visar bara något om lobbyn reagerar.

## 4. NyaNinja-delar mot lagren

| NyaNinja-del | Lager | Användning för slots |
|---|---|---|
| `slot-project-inspector` | Slot Intelligence | upptäcker slotdomän, mattefiler, simulatorer, deklarerade profiler (källa, ej körning) |
| `frank-floor-protocol` | Slot Intelligence | lekpengaplånbok + frank.*-översättning |
| `wallet-round-audit` | Verification | 13 krav i ledger-format (`nyaninja/game-claim-ledger/v1`) |
| `wallet-floor-harness` | Verification | spelar byggt spel i testlobby, dator 1440×900 + mobil 390×844, riktig klick/touch |
| `game-claim-ledger`, `artifact-playtest` | Verification | samma statusar proven/failed/not_implemented/not_run |
| Browser Run, `page-agent`, `browser-tools` | Verification (live) | nästa steg: samma revision från webbagenten mot en URL |
| repair loop + sandbox | Core | fixar för Frankstudio stannar som diff (skyddad betalkod), ingen push |
| asset pipeline, art bible | Production | symboler/skärmar för nya titlar (fas 2) |

## 5. Frank floor – vad som verifieras

Krav (alla deterministiska, ingen Grok): spelet startar och binder plånboken · plånbokens ekvation per runda · rundloggens ekvation · öresprecision logg = utbetalning · skärmsaldo = plånbok · unika rund-id · inga hängda rundor · inga JS-fel från spelet (miljöfel som blockerade fonter märks separat) · för lite saldo: ingen debitering / besked / knappens tillstånd · touchytor ≥ 44 px · text ≥ 10 px (DOM-text; text i canvas mäts inte och blir `not_run`).

Bevis för att harnessen skiljer rätt från fel: `fixtures/slot-floor/flawed` (avsiktliga fel) och `fixtures/slot-floor/sound` (samma spel lagat). Körs med `npm run slot:floor-proof`.

## 6. Minsta integration, nästa steg

1. Klart 2026-12-07: webbagentens verktyg `slot_playtest` (`src/adapters/slots/slot-browser-tool.mjs` + `slot-page.mjs`) kör samma revision mot en URL i Browser Run-fliken – samma Mission Core, fasta program (observera → välj → agera → verifiera), ingen ny loop. Spelet laddas med skript avstängda, sidan byts mot en testlobby på spelets egen origin som ramar in spelet och ger det lekpengar. Spel utan plånboksprotokoll observeras bara (UI-kontroller); de snurras endast om ägaren bett om det och sidan själv visar demo/lekpengar. Lokalt bevis: `npm run slot:webagent-proof` (exakt samma program via CDP mot Chromium).
2. Fixar till Frankstudio som diff i `/workspace/frankstudio-diffs/`, aldrig push.
3. Mattesimulering (fas 3): kör titlarnas egna `print:rtp` i sandlådan och jämför med deklarerad profil; fortfarande studiotryck, inte labbcertifikat.
