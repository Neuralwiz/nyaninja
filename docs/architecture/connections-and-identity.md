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

Nuvarande project-owner cookie/key är projektbehörighet, inte en global användaridentitet. Den får inte återanvändas som kontoidentitet eller som nyckel för att dela integrationer mellan projekt.

En första projekt-scopad krypterad vault är nu kopplad till den befintliga `RepairCoordinator` DO:n via `src/runner/project-connection-vault.mjs`. Den använder AES-256-GCM, unika IV:n och additional authenticated data bundet till project/provider/account. Endast krypterad token-payload lagras; listning returnerar enbart metadata och scopes. Vaultens interna DO-metoder kan lagra, läsa server-side, lista och återkalla en credential.

Vaulten är ett lagringsprimitiv – inte bevis på att en OAuth-anslutning är live. Den är projekt-scopad och löser inte ännu ett globalt account principal. Innan användarstyrd OAuth aktiveras måste NyaNinja ha en verifierad account principal och en konto-session. Därefter binds anslutningar till principal/provider/account och projekt får explicita grants i stället för att dela project-owner-hemligheter.

Worker secret för kryptering:
- `CONNECTION_VAULT_ENCRYPTION_KEY`: base64-kodad 32-byte AES-256-nyckel, sätts med `wrangler secret put CONNECTION_VAULT_ENCRYPTION_KEY`. Den får inte ligga i repo, wrangler-konfiguration, container eller loggar.

OAuth state ska vara kortlivig, engångsanvänd, CSRF-säkrad och bunden till den initierande principalen. Callback ska verifiera state, issuer, redirect URI och token audience där leverantören stöder det. Nyckelrotation ska stödja key version och kontrollerad re-encryption innan gammal nyckel tas bort; den första vault-versionen kräver därför en planerad rotation före bred användning.

## Leverantörsflöden

### GitHub

Använd GitHub App installation flow för repository access. Plattformen måste registrera och äga GitHub App, konfigurera callback URL och välja minsta nödvändiga repository permissions. Installation token ska skapas server-side och användas kortlivat. Användaren väljer vilka repositories appinstallationen får se.

Nödvändiga plattformsinställningar:
- `GITHUB_APP_ID`
- `GITHUB_APP_SLUG`
- `GITHUB_APP_PRIVATE_KEY`
- `GITHUB_APP_CLIENT_ID` och `GITHUB_APP_CLIENT_SECRET` om separat user identity OAuth används
- `GITHUB_APP_CALLBACK_URL`

### Cloudflare

Använd Cloudflare OAuth authorization-code flow, inte användarens API-token. Registrera OAuth-klienten på plattformens verifierade domän och konfigurera callback URL och scopes för de operationer som faktiskt stöds.

Nödvändiga plattformsinställningar:
- `CLOUDFLARE_OAUTH_CLIENT_ID`
- `CLOUDFLARE_OAUTH_CLIENT_SECRET`
- `CLOUDFLARE_OAUTH_CALLBACK_URL`

## Leveransordning

1. Verifierad NyaNinja account principal och konto-session – separat från project-owner key.
2. Vault key versioning/rotation samt engångs-OAuth-state store i samma projekt/account Durable Object-arkitektur.
3. GitHub App install callback och Cloudflare OAuth callback med provider identity, scope validation, refresh/revoke och health checks.
4. Provider adapters i befintlig ToolRegistry. Varje operation får en explicit capability och kortlivad credential lease; aldrig ambient credentials i shell.
5. Chat intent resolver: modellen föreslår integration och scope; deterministic authorization binder principal, project grant, scope, risk och approval till samma Mission.
6. Anslutningssidan visar verklig status, identitet, scopes, senaste health check och återkallning – inga falska aktiva indikatorer.
7. E2E proof: två principals kan inte läsa varandras anslutningar; project grants är separata; revoked/expired token stängs; fel scopes ger inte connected; chatten kan välja repo/Worker och utföra en läsoperation genom ToolRegistry.

## Nuvarande status

- Finns: en Operator/ToolRegistry, beständig Linux-container, persistent Browser Run, projekt-DO och mission/journal/evidence-infrastruktur.
- Tillagt i denna uppdatering: AES-256-GCM vault-primitiv i befintlig projekt-RepairCoordinator DO, med metadata-listning, server-side credential read och revoke.
- Inte aktiverat ännu: global account principal, OAuth callbacks/state, GitHub App/Cloudflare OAuth-klient, provider adapters och live health checks.
- OAuth-anslutningar är ännu inte aktiverade. Därför visar Studio fortfarande anslutningar som väntar på plattformsaktivering. Vault-primitivet ska inte presenteras som en färdig användaranslutning.

Ingen användar-API-nyckel ska behövas när officiella OAuth/App-flöden är registrerade och aktiverade av plattformsägaren.
