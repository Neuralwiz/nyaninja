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
- Vid senaste kontroll var CI och Browser game exploit/repair proof för referenscommitten fortfarande `in_progress`; de får inte rapporteras som gröna förrän resultat finns.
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
