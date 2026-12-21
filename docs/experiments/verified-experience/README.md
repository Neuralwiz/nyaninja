# NyaNinja • verifierad erfarenhet och releasekontroll

Mätning 2026-12-21. Den oberoende kontrollen hittade ett fungerande kodresultat i produktion. Ingen av de sju körningarna fick ett eget oberoende slutkvitto i NyaNinja. Det går ännu inte att belägga en förbättring med oförändrad livemodell.

## Revisioner

| Roll | Git-SHA |
|---|---|
| Produktion före och efter alla försök | 9a1e2ecfd2d3a5a630719ccdc36dfeca5b800be2 |
| Bas efter #442 | fb2cc7f37893e971c71b60e058978ad12f39a89b |
| Steg 1 på main | cb5c4196f396e6caee5a5501fab0ae6d8eea9b1b |
| Steg 2 i [#447](https://github.com/Neuralwiz/nyaninja/pull/447) | 1cb49ca596b5d8c0ad04b9db34106b4fbc9c96a5 |
| #444 ursprungligt protokoll | 440501d1afb47e1a05d584095a29a365195011f6 |
| Första lokala kombinationen | ed1a4c7b63e0bd7188e6ab75655260437ab90df8 |
| Parallell uppdatering av #444 | 39a3c682970fafe0476732939e8068389d7d369e |
| Integration på codex/verify-flywheel | 55cd974d8316018d946f027622192d70cce64d58 |

## Liveförsök

Tak 12 försök och 3 USD. Sju försök med sammanlagda granttak 2,72 USD. Varje försök fick nytt isolerat projekt, slumpad ägarnyckel i minnet och ett delegerat grant på 480 sekunder med djup 1. Ingen publicering. `missions.json` innehåller oförändrade instruktioner. `observations.json` innehåller avgränsade mätdata utan nycklar eller råa användarsvar.

| Försök | Tak USD | Sekunder till svar | Kostnad USD | Resultat |
|---|---:|---:|---:|---|
| A webbläsning | 0,15 | 1,899 | 0 | budgetstopp |
| B källspårning | 0,24 | 12,446 | 0,016278 | källan begränsad, inga belagda kodrader |
| C autonom kod | 0,50 | 1,870 | 0 | budgetstopp |
| D produktbeslut och plan | 0,25 | 1,880 | 0 | budgetstopp efter diagnos |
| H1 minnesspårning | 0,28 | 1,757 | 0 | budgetstopp |
| H2 intervallkod | 0,40 | 1,919 | 0 | budgetstopp |
| C separat kapacitetstest | 0,90 | 72,576 | 0,148501 | kömodul skapad och körd, försiktigt svar |

Fem genomförda modellkall, 173 710 indata- och 1 958 utdatatokens. 1 306 rapporterade resonemangstokens redovisas separat. Leverantörens 0,164779 USD stämde mot differensen i krediter. Kostnader för CI och infrastruktur saknar mätunderlag. Sluttelemetri angav grok-4.3 även när startstatus för C angav grok-4.7. Exakt underliggande modellbygge är okänt. Fem verktygshändelser, varav fyra lyckades på transportnivå. B försökte återanvända GitHub efter rate limit och avstod från att hävda att koden saknades. Inga belägg för framgångsrik kanalväxling. Kontextförlust och felaktiga slutsatser går inte att frekvensskatta från fem blockerade försök.

Alla sju replaykedjor var intakta. Samtliga hade outcomeVerification=not_run. Tid till internt verifierat resultat saknas. B fick completed utan att lösa uppdraget. Båda holdoutstoppen återfördes via Friction och återlästes i Mirror med verified_against_journal. Det belägger observationen, inte en orsak eller ny färdighet.

Kapacitetstestet var en separat budgetkategori på samma produktionskod. Den exporterade queue.mjs hade SHA-256 c758adbf060e27d0d2b041169aaf59cc47fc9bc325390e3bd751a610a2bd31c3. Den kördes oförändrad i nätverksisolerad Bubblewrap med rensad miljö, skrivskyddade filer och uid 65534. Egna tester och 8/8 externa fall i check.mjs.txt (kördes som check.mjs) passerade. De externa fallen skrevs efter inspektion. De är efterkontroll, inte en blind holdout. Ingen ny kod skrevs för att komplettera agentens lösning.

## Kontrollerad jämförelse och åtgärder

* Samma 18 fall i test/experience-cycle.test.mjs gav 2/18 på #442 och 18/18 på steg 1. Sex felaktiga bevis avvisades i 0/6 respektive 6/6 fall. Bland annat kunde ett korrekt filnamn dölja fel HTTP-metod, fel rad, ändrat innehåll eller misslyckad körning. Sökning och återläsning binds nu till mål, metod, rad, text och digest.
* Cognitive Skill Engine och Pattern Engine kunde återuppliva ersatt eller motbevisat underlag vid inläsning från Project Memory. Status, bevis och projekt kontrolleras vid återläsning. Operator ersätter föråldrade referenser vid återupptagning. Budgetreservering räknar in verktygsscheman och kan begränsa katalogen inom befintligt tak. Ett resursstopp ger Intelligence Pulse en konkret fråga om modellreservering.
* Åtta negativa fall för motsägande eller obundna kvitton och sen återkoppling misslyckades på steg 1. Steg 2 passerade dessa och ett positivt omkontrollfall. Uppdragsutfall, Mirror och Experience Consolidation använder samma kontroll av resultatets digest och senaste omprövning. Friction knyts till rätt körning och sekvens. Dubbletter ska inte ge upprepade väckningar. En sen signal kan ge en begränsad puls utan modellkall.
* 2 805/2 805 lokala tester på steg 2 och 2 822/2 822 på integrationen med Bubblewrap och FFmpeg. 762 moduler syntaxkontrollerades. Wrangler-bygget utan container klarade dry-run. Den lokala containerhämtningen fick HTTP 403. Ingen manuell deploy.

## Negativa resultat och avgränsningar

På integrationen klarade den uppdaterade #444-sviten 8/8 grindar, 3/3 upptäcktsfall och 2/2 holdouter. Den ersatte två POST-fall med GET-fall och rättade målets digest i ett negativt test. Med det ursprungliga låsta skriptet blev det 6/8 både före och efter integrationen, 2/3 respektive 1/2 på källfallen. Den senare körningen klarade återanvändning efter ny runtime men underkände kausal holdout och spärr efter felaktigt målbundet återbruk. POST via delegerade hanterare är fortsatt olöst. Resultaten finns i merged-before.json, after.json och frozen-after.json. Ingen verifieringsregel ändrades i #447.

I den uppdaterade sviten syntes en sparad färdighet i en kontrollerad modelladapter efter ny runtime. Försämrad återanvändning hölls sedan tillbaka. Det är ett simulerat återstartstest i samma process. Två prognoser löstes, träffandel 0,5. Active Experiment Selection, Prediction Calibration, Causal Learning och Evolution Cycle prövades med styrda observationer och en försämrad strategi. Den enkla baslinjen behandlar uttryckligen en lokator som en filsökväg. Research Frontier rangordnade fördefinierade frågor. Pulse tog upp friction-missing-capability. Självständig upptäckt av nästa lucka, effekt av Capability Graph, Reality Loop och Skeptic Ratchet på livebeslut, långsiktig planering och varaktig överföring efter verklig omstart är fortfarande obevisade. Inga liveutfall har tvångspromoverats. Ingen kandidat kördes i produktion.

## Reproduktion

Använd rena arbetskopior med angivna revisioner, Node 22.24 och projektets CI-beroenden. Kopiera det första testet från cb5c4196 till en ren fb2cc7f3-kopia under test/ och kör node --test test/experience-cycle.test.mjs på båda. SHA-256 för testfilen är b06a24d7c1438d151793688dafc3bc846673cf632b1afa770520b81defa0026a. Kör motsvarande jämförelse för test/evidence-continuity.test.mjs från steg 2 och särredovisa det sist tillagda positiva fallet. Kör följande på integrationen.

```sh
NYANINJA_REQUIRE_BWRAP=1 NYANINJA_REQUIRE_FFMPEG_BWRAP=1 npm test
node --experimental-vm-modules scripts/check-syntax.mjs
node scripts/run-cognitive-flywheel-proof.mjs
git show 440501d1:scripts/run-cognitive-flywheel-proof.mjs > scripts/.frozen-recheck.mjs
node scripts/.frozen-recheck.mjs
```

Sista kommandot förväntas returnera fel. Liveprotokollet använder POST /v1/projects/{projectId}/agent-grants med chat, mission.read, credits.read, github.read och workspace.read, sedan POST /api/chat med stream=true, webSearch=false och delegationDepth=1. Jämför hälsotagg och krediter före och efter, summera model_completed och hämta replay, workspace och mirror. Stoppa vid avvikande version. Nya liveförsök kostar pengar. Uppdragshash 1112d4531a68fa5a0005903691342befa81a5eb98eab62bb2b6333415b1221b0.

## Release

[Self-repair proof](https://github.com/Neuralwiz/nyaninja/actions/runs/50888556349) stoppade korrekt. Ändringen från produktion till #442 omfattade src/repair/bubblewrap-executor.mjs i filtret. src/core/journal.mjs ändrades inte i denna diff. Producenten saknade signeringsnyckel och nyckel-ID vid körning. Slutjobbet saknade nio variabler. Den äldre gröna körningen 47070249419 kunde avslutas grönt vid INCOMPLETE och är ingen säker källa för pinnarna.

GitHub-integrationen fick 403 på variabel- och hemlighetslistorna. trust-review.json innehåller sju oavhängigt kontrollräknade källmätningar för #442 utan godkännande. En behörig ägare behöver kontrollera den befintliga signeringshemligheten, nyckel-ID, publik nyckel och sju godkända SHA-värden mot docs/architecture/proof-trust-bootstrap.md. Kör om hela kedjan inklusive producenten. Kontrollera sedan aktuell main och skyddad Workers Builds på samma godkända revision, följt av hälsotagg och funktionstest. Inget förtroende har installerats från kandidatens egna värden.
