# NyaNinja Slot Studio
## Produktvision, kvalitetsstandard och genomförandeplan

**Status:** Aktivt utvecklingsmandat  
**Senast uppdaterad:** 2026-12-07  
**Primärt repo:** `Neuralwiz/nyaninja`  
**Referenspunkt vid dokumentstart:** `fc9cb1d32f9a61638586e8fe2dd7ab3c3b719dbe`  
**Mål:** NyaNinja ska kunna skapa, förstå, testa, reparera och vidareutveckla originalslotspel med produktionskvalitet i nivå med ett erfaret premiumteam.

---

## 1. Vision

NyaNinja ska fungera som ett sammanhängande virtuellt slotstudio-team. Ägaren ska kunna beskriva en spelidé på vanligt språk. NyaNinja ska själv förstå speltypen, föreslå och fatta genomtänkta produktionsbeslut, bygga ett spelbart originalspel, mäta dess matematik, utvärdera spelkänslan, hitta fel och reparera dem med verifierbara bevis.

Målet är inte att kopiera Pragmatic Play eller någon annan studio. Målet är att nå jämförbar hantverksnivå, teknisk disciplin, visuell finish, tydlighet, spelrytm och helhetskvalitet – med en egen originalidentitet för varje spel.

Det här är ett kvalitetsmål, inte ett påstående om att NyaNinja redan har full täckning. Varje förmåga måste kopplas till fungerande implementation och verifieras.

## 2. Vilka spel NyaNinja ska kunna skapa

NyaNinja ska inte vara låst till en enda hjulmodell, mall eller matematikmotor. Den ska kunna identifiera och arbeta med bland annat:

- Klassiska trehjuls- och femhjulsslots, paylines och ways-to-win.
- Video slots med wilds, scatters, multipliers och bonusspel.
- Cluster pays, cascading/tumbling reels och kedjereaktioner.
- Hold & Win, respins, låsta symboler och jackpotfunktioner.
- Megaways-liknande variabla hjulhöjder och andra dynamiska gridmodeller.
- Free spins, retriggers, feature buys och ante-lägen.
- Progressiva eller nätverksbaserade jackpotkoncept där separat systemgranskning krävs.
- Äventyrsdrivna slots med världar, karaktärer, bossar och progression.
- Hybridspel och helt nya mekaniker som inte passar en fördefinierad mall.

Listan är en förmågekarta, inte en uppsättning hårdkodade spelmallar. Projektets faktiska matematik, spelregler och arkitektur ska styra implementationen.

## 3. Slotstudio-teamet – kompetenser i en gemensam arbetsloop

NyaNinja ska kunna ta ansvar för följande specialistperspektiv. De ska inte bli isolerade agenter med separata projektminnen eller konkurrerande sanningar.

| Specialistperspektiv | Ansvar |
|---|---|
| Creative Director | Originalkoncept, tema, målgrupp, identitet och sammanhållen vision |
| Game Designer | Grundloop, hjul/grid, symbolroller, bonusar, progression och regler |
| Mathematician | Paytable, sannolikheter, RTP, volatilitet, hit frequency och featurebalans |
| Art Director | Art bible, symbolhierarki, miljöer, komposition och visuell konsekvens |
| Animator / Motion Designer | Hjulstopp, symbolrörelser, vinster, bonussekvenser och timing |
| Sound Designer | Ljudidentitet, musik, övergångar, feedback och mix |
| UX Designer | Läsbarhet, kontrollflöde, mobilanpassning och tillgänglighet |
| Game Engineer | Runtime, determinism, integration, prestanda och plattformsstöd |
| QA / Verification | Teststrategi, felisolering, oberoende kontroller och releasebevis |

Samma spelkontrakt, källrevision, asset-identiteter, matematikprofil, testdata och journal ska användas genom hela kedjan. Befintlig Mission Core och RepairAgent är samordnare och gemensam reparationsmotor.

## 4. Vad premiumkvalitet betyder

### Spelkänsla och presentation
- Tydlig visuell hierarki mellan hjul, symboler, insats, vinst och bonus.
- Symboler med starka silhuetter, tydlig värdehierarki och konsekvent material-/ljusspråk.
- Animationer med avsiktlig timing, vikt, anticipation, impact och återhämtning.
- Hjulstopp, vinsträkning, bonusintroduktioner och övergångar ska kännas som en sammanhängande dramaturgi.
- Ljud och visuella händelser ska vara synkroniserade med det faktiska spelresultatet.
- Mobil och desktop ska vara designade och testade som riktiga förstaklassupplevelser.
- Ingen slutleverans med placeholders, trasiga sekvenser, falska knappar eller dekor som döljer spelet.

### Matematik och spelregler
- Matematik ska vara en uttrycklig, versionsbunden del av spelkontraktet.
- Klientens presentation får aldrig hitta på eller räkna om ett resultat som redan avgjorts av rundmotorn.
- Insats, utbetalning, avrundning, bonuskostnad, free spins, caps och saldo ska ha tydliga enheter och invariants.
- Visuella eller UX-relaterade reparationer får inte i smyg ändra sannolikheter eller utbetalningar.
- Ändringar i paytable, vikter, RNG, RTP-mål, volatilitet eller featurefrekvens ska behandlas som uttryckliga matematikändringar med före/efter-bevis.

### Kvalitetsnivå
NyaNinja ska utvärdera spelet som en produkt, inte bara som kod:
- Är spelet omedelbart begripligt?
- Är symboler och vinster läsbara i verklig storlek?
- Är bonusar begripliga och korrekt presenterade?
- Känns animation och ljud konsekventa med händelserna?
- Är tempot avsiktligt och inte bara en samling slumpmässiga effekter?
- Är kontroller, mobilvy och återhämtning efter fel robusta?
- Kan varje påstående om funktionalitet styrkas med testbevis?

## 5. Gemensam arkitektur – bygg vidare på det som finns

| Del | Befintlig grund | Ansvar framåt |
|---|---|---|
| NyaNinja Core | Mission Core, agentloop, journal, verktyg | Samordnar uppdrag och gemensam projektkontext |
| Slot Intelligence | `slot-project-inspector`, slot-adaptrar | Förstår varierande projektarkitekturer och hittar kanoniska rundvägar |
| Production Engine | Game Production Guidance, Asset Studio, art bible, NyaKit | Producerar originalspel, assets, runtime och presentation |
| Moments Runtime | NyaMoments och `game_install_moments` | Återanvändbara, mätbara big-win- och bonusögonblick |
| Verification Engine | `wallet-round-audit`, `wallet-floor-harness`, claim ledger, Browser Run | Samlar bevis från spel, plånbok, UI och runtime |
| Repair | Befintlig RepairAgent, evidensgraf, Change Capsules och verifiering | En gemensam diagnos-, ändrings- och omtestloop |
| Frankstudio | Extern referens, skrivskyddad | Benchmark och adaptertestmaterial, aldrig produktionsberoende |

Ingen parallell slot-agent, ny jobbkö, separat asset-registry eller andra reparationsmotor ska införas för detta arbete. Slotkunskap ska vara ett domänlager ovanpå NyaNinjas gemensamma plattform.

## 6. Universell slotförståelse – adapter, inte universalmotor

Varje spelprojekt ska inspekteras för:
- Kanonisk rundfunktion och var den anropas.
- RNG-implementation, seedning och replaymöjlighet.
- Hjul/grid, symboler, paytable och vinstutvärdering.
- Insats-/utbetalningsenheter, avrundning och saldoavstämning.
- Bonusmaskiner, retriggers, feature buys, caps och separata spellägen.
- Klient-/servergräns och hur resultat presenteras.
- Simulatorer, RTP-skript, tester och deklarerade matematikprofiler.
- Byggartefakt, källrevision och relevanta asset-hashar.

Ett gemensamt adapterkontrakt ska beskriva hur dessa egenskaper exponeras för analys och verifiering. Det ska inte tvinga olika spel att använda samma interna spelmotor eller samma rundmodell.

Frankstudio används som referensmaterial för minst tre olika arkitekturfamiljer:
1. Aurelion – ren TypeScript-matematik med separerad engine/round/RNG.
2. The Grift – mer komplex feature-/tumble-arkitektur.
3. Ashfall Phoenix – React/Zustand-baserad spel- och store-väg.

Frankstudio förblir skrivskyddat. NyaNinja ska kunna analysera liknande externa projekt utan att vara beroende av Frankstudios filer.

## 7. Matematiklaboratoriet

Math & Simulation Lab är en central saknad förmåga och ska byggas adapterbaserat.

Det ska kunna producera:
- Reproducerbara rundor med seed och exakta rundspår.
- Mätt RTP med antal simuleringar och konfidensintervall.
- Hit frequency och vinstfördelning.
- Volatilitet och fördelning av små/stora vinster.
- Bonus- och feature-triggerfrekvenser.
- Separata resultat för base game, free spins, feature buy och relevanta lägen.
- Observerad maxvinst jämförd med spelets deklarerade maxvinst/cap.
- Deterministisk replay av utvalda rundor och fel.

Exekvering av främmande projektkod ska ske i isolerad sandbox med skrivskyddad källsnapshot, begränsade resurser och ingen nätverksåtkomst. Exakta beräkningar/enumerering ska användas där det är möjligt. Monte Carlo är en skattning med osäkerhet – aldrig i sig ett matematiskt bevis eller regulatorisk certifiering.

Verifieringen ska ha oberoende kontroller av rundbokföring och utvalda utfall. Om simulator och spelmotor delar samma fel får de inte räknas som oberoende bevis.

## 8. Playtest, säkerhet och artefaktidentitet

Varje speltest måste kunna knytas till exakt:
- Källrevision och workspace revision.
- Byggartefaktens digest.
- Matematik-/adapterversion.
- Verifierarversion och testscenario.
- Seed, viewport och testförutsättningar.

Resultat ska skilja på `proven`, `failed`, `not_implemented` och `not_run`. Saknad mätning är aldrig ett godkänt resultat.

Säkerhetsgränser:
- Publika, externa casinosidor får observeras – de ska inte automatiskt snurras eller få interaktion som kan påverka pengar eller konton.
- Spelrundor med syntetisk plånbok ska ske i en isolerad, disponibel testmiljö med inga användarcookies eller inloggningar, strikt origin-/meddelandevalidering och kontrollerad nätverksåtkomst.
- Ett demo-märke eller ett protokollnamn är inte tillräckligt bevis för att en extern sida saknar verkliga betalningsvägar.
- Slumpmässiga URL:er ska inte kunna användas som källa för automatisk spelinteraktion.
- Testverktygets riskklassning ska motsvara dess faktiska förmåga att ändra speltillstånd.
- Inget verkligt spel om pengar, betalningsintegration eller operatörsplånbok ska aktiveras utan separat uttryckligt mandat och oberoende granskning.

## 9. Reparationsförmåga – en gemensam loop

NyaNinja ska kunna reparera:
- Matematikfel och avvikelser mellan rundmotor, simulator och presentation.
- Fel i bonus-/feature-state machines, retriggers och avslut.
- Felaktig bokföring, avrundning och saldo.
- UI-/UX-problem, mobilbuggar och trasiga kontroller.
- Animationer/ljud som inte motsvarar rundresultatet.
- Prestanda-, laddnings-, asset- och byggproblem.
- Regressioner som uppstår efter en ändring.

Arbetsflöde:
1. Inspektera projekt och fastställ baseline.
2. Samla reproducerbart felbevis.
3. Formulera falsifierbara hypoteser och välj minsta säkra experiment.
4. Gör en avgränsad ändring med käll- och artefaktdigest.
5. Bygg om den nya revisionen.
6. Kör riktade tester, matematikreplay och browser-playtest.
7. Låt oberoende verifiering avgöra om felet är löst och om regressioner uppstått.
8. Spara hela episoden i befintlig journal/evidensgraf.

RepairAgent ska fortsätta vara den enda reparationsmotorn.

## 10. Genomförandeplan

### Fas 1 – Säker och identitetsbunden slotverifiering
- Granska Browser Run-sessionens isolering och livscykel.
- Skilj observation av externa URL:er från interaktiv testning av NyaNinja-byggda artefakter.
- Bind test till exakt artefakt, källrevision, testkontrakt och verifierarversion.
- Använd disponibel browser-context utan användarsession, syntetisk plånbok och kontrollerad nätverkstillgång.
- Isolera testlobbyn från spelets origin och validera protokollmeddelanden strikt.
- Korrigera riskklassning och lägg till adversarial regressionsprov.

### Fas 2 – Adapterbaserat Math & Simulation Lab
- Definiera adapterkontraktet och oberoende auditformatet.
- Implementera första adaptern mot Aurelions rena rundmotor.
- Lägg till The Grift som feature-/tumble-test.
- Lägg till Ashfall Phoenix som React/store-test.
- Producera reproducerbara rapporter med sample size och osäkerhet.

### Fas 3 – Full koppling till RepairAgent
- Mata in math- och playtestbevis i befintlig evidensgraf.
- Koppla hypotes → diagnostiskt experiment → Change Capsule → rebuild → holdout-test.
- Använd samma felidentitet och artefaktkedja genom hela reparationen.
- Bevara misslyckade ursprungsbevis; skriv aldrig över historiken med en grön slutstatus.

### Fas 4 – Premiumproduktion
- Skapa ett originalt referensspel från tomt workspace.
- Bygg komplett art bible, symbolfamilj, bakgrund, hjul, bonus-UI, VFX, animation och ljud.
- Använd NyaKit och NyaMoments där de passar, med riktig integration i spelkoden.
- Testa matematik, desktop, mobil, läsbarhet, animation och ljud i samma produktionsloop.
- Förbättra efter uppmätta brister, inte genom slumpmässig kosmetisk iteration.

### Fas 5 – Generalisering
- Testa fler spelgenrer och arkitekturfamiljer.
- Låt inspektören välja adapter från observerad kodstruktur, inte från hårdkodad titel-/ramverkslista.
- Utöka stöd först när varje ny förmåga har fixtures, negativa testfall och verifierbara resultat.

## 11. Startstatus och första arbetsordning

Vid dokumentstart är följande observerat i repot:
- Slotinspektör, slotdomänvägledning och Frank-protokoll finns.
- Wallet round audit och lokal wallet floor harness finns.
- `slot_playtest` finns för Browser Run, men den nuvarande implementationen arbetar mot en URL och är inte fullt bunden till en NyaNinja-ägd, oföränderlig byggartefakt.
- Den nuvarande Browser Run-lobbyn injiceras på spelets origin; detta är inte tillräcklig isolering för generell automatisk spelning av externa sidor.
- Fullständigt adapterbaserat matematiklaboratorium saknas.
- Kopplingen från slotbevis till hela RepairAgent-/Change Capsule-/omtestkedjan behöver verifieras och kompletteras.
- NyaMoments har nyligen lagts till för mätbara big-win- och bonusögonblick. Det är en viktig byggsten, men inte bevis för att hela premiumproduktionsmålet är uppnått.
- Den tidigare noteringen om en pågående Browser proof avsåg en äldre kontrollpunkt och ersätts av den aktuella verifieringsbilden i avsnitt 13.
- Ingen produktionsdeploy ingår i denna plan.

**Första implementationen:** gör slot-playtestens riskklassning sanningsenlig och lägg till regressionstest. Därefter ska den artifact-bundna, isolerade testvägen byggas innan automatiska spins tillåts på godtyckliga URL:er. Samtidigt ska detta dokument och produktionsvägledningen styra slotuppdrag mot ett komplett specialistteam och en mätbar kvalitetsstandard.

## 12. Definition av färdig förmåga

En förmåga är inte färdig för att en modul eller prompt finns. Den är färdig först när:
- Den fungerar på minst två relevanta, olika projektarkitekturer.
- Den har positiva och negativa regressionstester.
- Den kan köras reproducerbart mot en exakt revision/artefakt.
- Den rapporterar fel och `not_run` ärligt.
- Dess bevis är kopplade till projektets journal och verifieringskedja.
- Den kan repareras och omtestas genom befintlig RepairAgent.
- Den inte kräver att användaren manuellt samordnar specialister eller kopplar ihop fristående verktyg.

**Slutmålet:** användaren beskriver spelet. NyaNinja leder hela studioarbetet – från idé och matematik till originalgrafik, spelkänsla, bygge, testning och självreparation – och kan visa varför resultatet håller.

## 13. Verifieringsbild och referensresultat – 2026-12-07

Det här avsnittet skiljer mellan vad som finns i repot, vad som har testats lokalt och vad som ännu inte är bevisat. Statusen ska uppdateras när nya körningar faktiskt genomförs.

### NyaNinja-commits och implementation

- `cc63b91`: slotkartläggningen i `docs/slot-intelligence-map.md` och Frank floor-testlobbyn.
- `0fc2b51`: Browser Run-verktyget `slot_playtest`, med riktiga mus-/touchinteraktioner och rapport med skärmbilder. Enligt aktuell projektstatus är denna version driftsatt i produktion.
- `3c52faf`: rättelser för alternativa `creditBefore`-loggformat och väntan upp till 10 sekunder innan nästa snurrförsök, för att undvika dubbeltryck på långsamma hjul.
- Denna dokumentationsrevision och den efterföljande NyaNinja-väglednings-/riskklassningsändringen finns senare i samma `main)-historik.

### Testresultat – vad siffrorna betyder

- 972 tester rapporterades gröna.
- 5 tester rapporterades fallera på grund av lokal sandlådemiljö som inte kunde köras på utvecklarens dator. De ska inte räknas som godkända; de är miljöblockerade och behöver köras i en fungerande CI/sandboxmiljö.
- CI rapporterades grönt för de två första slotcommitsen.
- CI för `3c52faf` var inte färdig när den senaste manuella kontrollen avbröts. Den får därför inte beskrivas som verifierad av CI utan en senare körning.
- The Grift: lokalt test bekräftade 9 av 13 krav i ursprungligt skick och 13 av 13 efter lokala fixar. Detta är ett avgränsat lokalt resultat, inte ett generellt bevis för alla spel eller produktionsmiljöer.

### Produktionsanvändning och kvarvarande osäkerhet

- `slot_playtest` är implementerat och driftsatt enligt projektstatusen, men har ännu inte körts via Grok i produktionen eftersom xAI-krediterna var slut.
- Rättelserna i `3c52faf` har inte prövats mot samtliga spel. Körningen stoppades innan bred regression var klar.
- Fem av elva Frankstudio-spel kördes med den äldre versionen av testet. De observationerna ska betraktas som preliminära tills de körs om med den korrigerade versionen.
- Ashfall och Aurelion kan ha fått falska avvikelser mellan skärm och plånbok på grund av tidigare dubbeltryck på långsamma hjul. Detta är en sannolik felkälla, inte fastställd rotorsak.
- Aurelions plus/minus-kontroller rapporterades vara 18 px på mobil, under projektets 44 px-mål.
- Boo Lantern och Kiln Crow rapporterades sakna rundlogg. Där måste verifieringen skilja mellan saknad instrumentering och fel i själva spelmatematiken.

### Frankstudio-diffar – utanför NyaNinja-repot

Följande ändringar rapporterades finnas endast lokalt i `/workspace/frankstudio-diffs/` och är inte pushade:
- Avrunda rundloggen till hela ören.
- Inaktivera/gråa ut snurrknappen och visa meddelande vid otillräckligt saldo.
- Säkerställ minst 44 px mobilknappar och minst 10 px text.

De här diffarna är inte del av NyaNinja och ska inte automatiskt läggas in eller pushas. Frankstudio är fortsatt referens-/testmaterial och skrivskyddat tills ägaren uttryckligen godkänner ändringar där.

### Nästa verifieringsordning

1. Kör om samtliga elva Frankstudio-spel med samma korrigerade slot-playtest-version och spara artefakt-/källrevision, viewport, seed och ledger för varje spel.
2. Jämför Ashfall och Aurelion före/efter för att avgöra om wallet-/screen-avvikelserna försvinner när dubbeltrycksproblemet är åtgärdat.
3. Separera UI-brister (Aurelions 18 px-kontroller) från instrumenteringsluckor (Boo Lantern/Kiln Crow saknar rundlogg).
4. Kör CI för `3c52faf` eller dess efterföljande samlade main-revision och redovisa de fem sandboxfallen som miljöblockerade tills de körts i rätt miljö.
5. Kör `slot_playtest` genom den faktiska produktionsagenten när xAI-krediter och testförutsättningar finns; redovisa inte lokal harness som produktionsbevis.
6. Först därefter fastställ adapterkrav och börja Math & Simulation Lab med Aurelion, The Grift och Ashfall Phoenix som olika arkitekturfamiljer.

**Beslutsgräns:** inga Frankstudio-diffar pushas av NyaNinja-arbetet utan uttryckligt godkännande. Inga produktionsresultat, matematikcertifieringar eller breda kompatibilitetspåståenden får härledas enbart från lokala tester eller skärmbilder.

## 14. Implementation progress – first Math Lab foundation

**Implemented in main (code foundation, not a complete simulation runner):**
- `src/verification/slot-math-lab.mjs` defines a declarative, versioned adapter contract.
- The adapter binds a project architecture to exact source commit and SHA-256 digest, canonical round entrypoint identifier, RNG identity, deterministic seed support, money units and declared game modes.
- Simulation plans require explicit unique seeds, a bounded round budget, an exact source digest, read-only source snapshot, disabled network and sandbox-required execution.
- The report summarizer accepts integer minor-unit observations and calculates observed RTP, hit frequency, feature-trigger frequency, observed maximum payout multiple and return dispersion.
- A 95% normal-approximation interval is emitted only for fixed-stake samples with at least two observations. It is explicitly labeled approximate and is not a theoretical proof or regulatory certification.
- Plan/adapter mismatches, tampered plans, duplicate round IDs, invalid money observations and budget overruns fail closed. Every simulation plan now carries a deterministic SHA-256 `planDigest`, and the report carries the plan identity and bounded budget metadata.
- `createRepairEvidenceFromSimulationReport` converts findings into portable observations. It preserves source commit/digest and plan digest and accepts the built-artifact digest, evaluator digest and workspace revision from the trusted caller; it never invents missing identity.
- The shared RepairAgent evidence graph now binds observations independently against artifact, source, evaluator, plan, commit and workspace identity. Stale digests are marked stale; incomplete bindings remain unbound. RepairAgent receives these observations through its existing `repairContext.observations` path and retains the graph fingerprint in its existing repair loop / Change Capsule evidence.
- Regression coverage is in `test/slot-math-lab.test.mjs`, `test/repair-evidence-graph.test.mjs` and `test/repair-agent-loop.test.mjs`.

**Not implemented yet:**
- No project adapter currently executes Aurelion, The Grift or Ashfall Phoenix.
- No sandbox-side resolver invokes a project's canonical round function yet.
- No general-purpose Monte Carlo runner, exact enumerator, per-feature decomposition or independent payout evaluator is wired to arbitrary project code.
- No slot Math Lab tool/API is exposed to the agent yet; the evidence conversion is a code-level integration seam, not an end-to-end agent capability.
- The new integration has not yet passed the latest full CI run.

**Next engineering slice:** implement the sandbox-side adapter resolver by reusing the existing Bubblewrap execution boundary and immutable project snapshots. It must resolve only an adapter identifier from a reviewed descriptor, never dynamically import a model-supplied path. First target a local deterministic fixture and prove seed replay; then add adapters selected from inspected project architecture. The independent evaluator must be separate from the project's payout function and compare selected traces and accounting invariants. Do not mark the Math Lab as operational until this vertical slice passes CI and a reproducible sandbox proof.

## 15. Implementation progress – NyaSlot (fas 4: slots som NyaNinja bygger)

**Implementerat i main (vertikal skiva med bevis):**
- `src/core/game-slot-engine.mjs` – **NyaSlot**, en deterministisk rundmotor för spel NyaNinja skapar. Samma källkod körs i webbläsaren (`nyaninja-slot.js`, `window.NyaSlot`) och i Worker/Node. Deklarativ spec `nyaslot/v1`: vinstmodellerna `lines`, `ways`, `cluster` och `anywhere`, wilds, tumble, scatter → free spins med retrigger, multiplikatorsymboler (per spin eller ackumulerande), feature buy och maxvinsttak. Varje runda är en ren funktion av (spec, seed, insats, läge). Pengar räknas i heltal minor units. Klienten presenterar `round.base.steps`/`round.free` och räknar aldrig själv. RNG:n (sfc32/cyrb128) duger för lekpengar och simulering, men är **inte certifierad**.
- `src/core/game-slot-math.mjs` – stratifierad RTP-skattning: basspelets bidrag plus triggerfrekvens × featurens snittvinst, där snittvinsten mäts på köpta features. Den görs för att free spins annars dominerar variansen. Vinsttabellen skalas i ett steg mot mål-RTP (vikter lämnas orörda), feature buy prissätts till samma RTP och kontrollen görs på separata seeds. Fynden har åtgärdsförslag. Observationerna summeras via `summarizeSlotSimulation` (samma rapportformat som Math Lab). `replaySlotRounds` spelar om webbläsarens rundor.
- Verktyget `slot_design_math` skriver `slot-math.json` (spec + rapport) och `nyaninja-slot.js` via den hashade skrivvägen. Budgeten är anpassad för en Worker-request (cirka 6 s), med ett bredare intervall än i CI.
- Claim `slot_rounds` och scenariot `slotplay`: speltestaren klickar på spelets bundna snurrknapp på dator och 390 × 844 och trycker igenom NyaMoments-överlägg. Ledgern spelar sedan om varje registrerad runda mot projektets `slot-math.json` och kontrollerar vinst, visad text och saldo. Claimet kräver inte gameplay-kontraktet. `game_starts` godtar en slots tillstånd (saldo + insats/rutnät) i stället för en spelarfigur.
- Riktlinjerna kräver NyaSlot för varje slot. Ingen hjul-, vinsttabell- eller RTP-kod får skrivas för hand.

**Bevis:**
- `test/game-slot-engine.test.mjs`: determinism, att webbläsarbygget ger samma runda, de fyra vinstmodellerna på handgjorda rutnät, tumble/free spins/köp/tak, felkoder, inställning mot mål, fynd, omspelning och ledger-bedömning.
- `npm run slot:rounds-proof` (i CI): en ärlig slot bevisas med 9 rundor (6 desktop + 3 mobil), alla med visning och saldo kontrollerade. Underkända fall: ett spel som visar och krediterar mer än motorn betalade, ett spel som räknar egna vinster och en död snurrknapp. Ett obundet spel ger `not_implemented`.
- Originalfixturen Lantern Tide (6×5 anywhere, tumble, multiplikatorer, köp) ställs in mot 96,5 %. Kontrollen gav 96,4–97,0 % över tre seeds, med intervall på ±1,1 pp vid 300 000 basrundor + 100 000 features.

**Inte gjort / gränser:**
- Ingen exakt enumerering. Allt är Monte Carlo med redovisat intervall och ingen certifiering.
- Ingen adapter för externa spel (Aurelion/The Grift/Ashfall). Det är fortsatt Math Lab-arbetet i avsnitt 14; NyaSlot ersätter det inte.
- Feature-läget har inga separata volatilitetsprofiler eller ante-läge ännu. Hold & Win och Megaways-liknande variabla hjul saknas.
- Inget originalt referensspel med full grafik, animation och ljud är byggt från tomt workspace ännu (nästa steg i fas 4).
