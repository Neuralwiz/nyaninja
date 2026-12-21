# Anslutningar och extern identitet

## Produktkontrakt

Anslutningssidan är en översikt och en chattyta, inte en tokeninställning. Användaren uttrycker avsikten i chatten; den befintliga Operatorn identifierar leverantör, väljer minst privilegierade åtkomstväg, initierar leverantörens officiella samtycke och verifierar anslutningen med ett riktigt API-anrop.

Sidan får aldrig visa en integration som aktiv utifrån enbart konfiguration eller en lyckad OAuth callback. Aktiv status kräver verifierad extern identitet, aktuella scopes, tokenlivscykel och ett lyckat provider health-check.

## En enda anslutningskedja

Anslutningar ska inte bli ett nytt agent- eller integrationssystem. Den avsedda kedjan är:

`chat intent → Operator/Mission → ToolRegistry → provider adapter → project Durable Object → evidence journal`

- ToolRegistry förblir den enda modellvända verktygsytan. Provider adapters registreras där med version, schema, capability, risk och effekt.
- Den befintliga projekt-RepairCoordinator Durable Object äger anslutningsmetadata och krypterad credential state tillsammans med projektets övriga auktoritativa tillstånd.
- Provider adapters hämtar kortlivade credentials server-side vid behov. Tokens får aldrig skickas till Linux-containern, Browser Run-sidans modellkontext, klienten, journalen eller tool output.
- Varje provider-operation får samma Mission/run-korrelation, idempotency och receipt/evidence-flöde som övriga verktyg. En anslutning är en capability-källa, inte en fristående agent.
- Linux och webagenten använder provider adapters via Operatorn. De får inte ärva Worker secrets eller en generell credential dump.

Terminal och Browser Run är redan befintliga exekveringsverktyg i Operatorn: `terminal_exec` kör i NyaNinjas beständiga isolerade Linux-container och `browser_snapshot`/`browser_act`/`browser_read` använder den beständiga Browser Run-sessionen. De är inte blockerade i väntan på anslutningssidan. Det som saknas är officiell kontoautentisering och en kontrollerad credential broker för externa provider-API:er.

## Säkerhetsgräns och credential vault

Nuvarande project-owner cookie/key är projektbehörighet, inte en global användaridentitet. Den får inte återanvändas som kontoidentitet eller som nyckel för att dela integrationer mellan projekt. En owner-account med passkey kan öppna samma arbetsyta på flera enheter; GitHub-credentials förblir projektbundna i vaulten.

En första projekt-scopad krypterad vault är nu kopplad till den befintliga `RepairCoordinator` DO:n via `src/runner/project-connection-vault.mjs`. Den använder AES-256-GCM, unika IV:n och additional authenticated data bundet till project/provider/account. Endast krypterad token-payload lagras; listning returnerar enbart metadata och scopes. Vaultens interna DO-metoder kan lagra, läsa server-side, lista och återkalla en credential.

Vaulten är projekt-scopad och löser inte ett globalt NyaNinja account principal. GitHub-integrationen använder därför en avgränsad modell: projektägaren måste först bevisa projektåtkomst, OAuth-state skapas och konsumeras en gång i samma projekt-DO, och GitHubs externa user ID lagras som provider accountId i just det projektets vault. Project-owner key används aldrig som GitHub-identitet och credentials delas aldrig mellan projekt. En framtida global principal krävs innan kontoanslutningar kan delas eller återanvändas över projekt.
Worker secret för kryptering:
- `CONNECTION_VAULT_ENCRYPTION_KEY`: base64-kodad 32-byte AES-256-nyckel, sätts med `wrangler secret put CONNECTION_VAULT_ENCRYPTION_KEY`. Den får inte ligga i repo, wrangler-konfiguration, container eller loggar.

GitHub OAuth-state är implementerad som ett projektbundet, engångsanvänt nonce med tio minuters livstid i samma Durable Object. Callback konsumerar state innan tokenutbyte och accepterar inte replay. Redirect URI är fast för den konfigurerade produktdomänen. Nyckelrotation ska fortfarande stödja key version och kontrollerad re-encryption innan gammal nyckel tas bort; den första vault-versionen kräver därför en planerad rotation före bred användning.

## Leverantörsflöden

### GitHub

Använd GitHub App user-authorization flow för att koppla ett GitHub-konto till ett NyaNinja-projekt. Appen måste installeras på de repositories som användaren vill exponera. Begär endast repository metadata read och contents read. Worker byter OAuth code mot kortlivad user access token, lagrar access/refresh token krypterat i projektets vault och förnyar token server-side. API:t verifierar därefter GitHub user ID och app-installationer innan UI visar anslutningen som verifierad. Repository-listning och källmanifest kräver att repot faktiskt finns bland installationernas grants. Den här första versionen använder user access token; den mintar inte installation tokens och behöver därför inte App private key.

Publik källäsning är en separat, oautentiserad väg. `github_diagnose_source` skiljer publik läsning, saknad projektanslutning och saknad skrivväg. `github_inspect_public_source` får bara läsa ett repository efter att GitHub bekräftat att det är publikt. Inspektionen får läsa enstaka filer även när repot är större än arbetsytans importgräns. En URL-sökväg behandlas som sökfråga, inte som filnamn. Verktyget skickar ingen token, misslyckas stängt för privata eller saknade repon och importerar inte filer till arbetsytan. En saknad projektanslutning stoppar privata GitHub-åtgärder, men inte den publika läsningen. Skrivning tillbaka till GitHub kräver en ansluten grant med contents write och ett ägargodkännande bundet till exakt repository, baskommit och patch. Publiceringen skapar en ny gren och en pull request och uppdaterar aldrig standardgrenen. GitHub-anslutningen är fortfarande projektbunden. En owner-account kan öppna samma projekt på telefon och dator, men GitHub-token delas inte automatiskt mellan projekt.

Nödvändiga plattformsinställningar:
- `GITHUB_APP_CLIENT_ID`
- `GITHUB_APP_CLIENT_SECRET`
- `CONNECTION_VAULT_ENCRYPTION_KEY`
- Callback URL: `https://nyaninja.cryptchat.chat/api/connections/github/callback`

GitHub App repository permissions för läsning: `Metadata: read-only`, `Contents: read-only`. Publicering kräver dessutom `Contents: read and write` och `Pull requests: read and write`. Utan de skrivrättigheterna misslyckas `github_writeback_publish` stängt. Installera appen endast på valda repositories.

### Cloudflare

Använd Cloudflare OAuth authorization-code flow, inte användarens API-token. Registrera OAuth-klienten på plattformens verifierade domän och konfigurera callback URL och scopes för de operationer som faktiskt stöds.

Nödvändiga plattformsinställningar:
- `CLOUDFLARE_OAUTH_CLIENT_ID`
- `CLOUDFLARE_OAUTH_CLIENT_SECRET`
- `CLOUDFLARE_OAUTH_CALLBACK_URL`

## Leveransordning

1. Projektbunden GitHub App OAuth med engångs-state, krypterad credential storage, token refresh och verifierad extern user identity.
2. Repository-grant discovery, ref-resolution och immutable commit/tree manifest.
3. Materialisera manifestets blobbar i en separat content-addressed repository snapshot store och bind generationen till Mission.
4. Kör approved build/test i befintlig isolerad execution container och verifiera samma candidate i Browser Run.
5. Lägg GitHub read/write-operationer i befintlig ToolRegistry med explicit capability, approval och evidence; inga credentials i shell.
6. Owner-account öppnar samma arbetsyta på flera enheter. GitHub-credentials förblir projektbundna tills en separat, granskad delningsmodell finns. Cloudflare OAuth implementeras separat.
7. E2E proof: repo grants respekteras, revoked/expired token stängs, manifestet matchar upstream tree, kandidatdiff och build/test/browser-evidence hör till samma pinned commit.

## Nuvarande status

- Finns: en Operator/ToolRegistry, beständig Linux-container, persistent Browser Run, projekt-DO och mission/journal/evidence-infrastruktur.
- Tillagt: AES-256-GCM vault i befintlig projekt-RepairCoordinator DO, projektbunden GitHub App OAuth callback med engångs-state, refresh-token-stöd, GitHub identity/installations health check, repo-listning och beständiga pinned commit/tree manifests.
- Studio visar endast GitHub som verifierat efter ett riktigt API health check. Anslutningssidan kan låsa en källversion och importera den till en tom projektarbetsyta. Operatorn kan pinna samma snapshot och begära import; första importen kräver ägarens godkännande.
- Inte färdigt: GitHub write/export via ToolRegistry som produktionsverifierad väg, delade GitHub-credentials över projekt, och Cloudflare OAuth. Owner-account med passkey är implementerad i kandidaten och är inte produktionsdeployad. Build, repair och Browser Run för ett importerat repo använder den befintliga projektarbetsytan och ska redovisas med samma evidenskrav som övriga projekt.

Ingen användar-API-nyckel ska behövas när officiella OAuth/App-flöden är registrerade och aktiverade av plattformsägaren.
