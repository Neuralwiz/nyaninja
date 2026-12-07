# Anslutningar och extern identitet

## Produktkontrakt

Anslutningssidan är en översikt och en chattyta, inte en tokeninställning. Användaren uttrycker avsikten i chatten; Operatorn identifierar leverantör, väljer minst privilegierade åtkomstväg, initierar leverantörens officiella samtycke och verifierar anslutningen med ett riktigt API-anrop.

Sidan får aldrig visa en integration som aktiv utifrån enbart konfiguration eller en lyckad OAuth callback. Aktiv status kräver verifierad extern identitet, aktuella scopes, tokenlivscykel och ett lyckat provider health-check.

## Säkerhetsgräns

Nuvarande project-owner cookie/key är projektbehörighet, inte en global användaridentitet. Den får inte återanvändas som kontoidentitet eller som nyckel för att dela integrationer mellan projekt.

Innan OAuth-token lagras måste NyaNinja ha en verifierad account principal och en krypterad credential vault. Token måste vara separerade per principal/provider/account, krypterade med en plattformshemlighet och aldrig returneras till klienten, journalen, chattkontexten eller tool output. OAuth state ska vara kortlivig, engångsanvänd, CSRF-säkrad och bunden till den initierande principalen. Callback ska verifiera state, issuer, redirect URI och token audience där leverantören stöder det.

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

## Nödvändig leveransordning

1. Verifierad NyaNinja principal och konto-session.
2. Connection Vault med kryptering, rotation, revoke och audit.
3. OAuth state store och GitHub App install callback.
4. Cloudflare OAuth callback och token refresh/revoke.
5. Provider clients via befintlig ToolRegistry och samma Mission/DO journal.
6. Chat intent resolver: modellen föreslår integration och scope; deterministic policy validerar principal, scope, risk och approval.
7. Anslutningsstatus och verklig health check i Studio.
8. E2E proof: två användare kan inte läsa varandras anslutningar; revoked/expired token stängs; fel scopes ger inte connected; chatten kan välja repo/worker och utföra en läsoperation.

## Nuvarande status

Studio-vyn är en design- och navigationsleverans. OAuth-anslutningar är ännu inte aktiverade. GitHub App och Cloudflare OAuth-klient måste först registreras av NyaNinjas plattformsägare; därefter kan secrets läggas in som Worker secrets. Ingen användar-API-nyckel ska behövas.
