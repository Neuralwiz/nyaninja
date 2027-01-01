import { readAccessEmail } from './owner-workspace-http.mjs';
import { coordinator } from './repair-control-http.mjs';
import { projectAccessKeyFromRequest } from './project-access.mjs';
import { resolveWorkspaceProjectKey } from './owner-workspace-http.mjs';
import { ownerWorkspaceSessionFromRequest, ownerWorkspaceCoordinatorName } from './owner-workspace.mjs';

const escape = value => String(value ?? '').replace(
  /[&<>"']/g,
  char => `&#${char.charCodeAt(0)};`
);

async function projectField(request, env) {
  const session = ownerWorkspaceSessionFromRequest(request);
  if (session) {
    try {
      const workspace = coordinator(env, ownerWorkspaceCoordinatorName(session.workspaceId));
      const access = await workspace.authorizeOwnerWorkspace(session);
      if (access?.authorized && !access.mergedInto) {
        const snapshot = await workspace.readOwnerWorkspace({ session, includeKeys: false });
        const projects = (snapshot?.projects ?? []).filter(item => /^[a-f0-9]{32}$/.test(item?.projectId ?? ''));
        if (projects.length) {
          const options = projects.map(item => '<option value="' + escape(item.projectId) + '">' +
            escape(item.title || item.projectId) + '</option>').join('');
          return '<label>Projekt<select name="projectId" required><option value="">Välj projekt</option>' +
            options + '</select></label>';
        }
      }
    } catch { /* Preserve the existing manually authorized project path. */ }
  }
  return '<label>Projekt-ID<input name="projectId" required pattern="[a-f0-9]{32}" minlength="32" maxlength="32" autocapitalize="none" spellcheck="false" aria-describedby="project-help"></label>' +
    '<small id="project-help">Ange ID för ett befintligt projekt som du har åtkomst till (32 gemena hextecken).</small>';
}

function reject(status = 403) {
  return new Response('Authorization denied. Restart the connection.', {
    status,
    headers: {
      'cache-control': 'no-store',
      'content-type': 'text/plain; charset=utf-8'
    }
  });
}

export const mcpConsentHandler = {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname !== '/oauth/authorize') {
      return reject(404);
    }

    try {
      const email = await readAccessEmail(request, env);
      if (!email) return reject(401);

      const oauth = env.OAUTH_PROVIDER;
      if (!oauth) return reject(503);

      if (request.method === 'GET') {
        const authRequest = await oauth.parseAuthRequest(request);
        const details = await oauth.describeConsent(authRequest);
        const consent = await oauth.beginConsent(authRequest);

        consent.headers.set(
          'content-type', 'text/html; charset=utf-8'
        );
        consent.headers.set('cache-control', 'no-store');

        return new Response(`<!doctype html>
<html lang="sv">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
:root { color-scheme: dark; font-family: system-ui, sans-serif; }
body { max-width: 34rem; margin: 3rem auto; padding: 0 1.25rem; background: #101114; color: #f3f4f6; line-height: 1.55; }
h1 { font-size: 1.65rem; }
form { padding: 1.25rem; border: 1px solid #444; border-radius: 12px; background: #191b20; }
input[name="projectId"], select[name="projectId"] { display: block; box-sizing: border-box; width: 100%; padding: .8rem; margin: .5rem 0; font: inherit; border: 1px solid #666; border-radius: 6px; }
button { font: inherit; padding: .65rem 1rem; border: 1px solid #777; border-radius: 8px; margin: .25rem .5rem .25rem 0; }
button[value="approve"] { background: #ff9a45; color: #171717; border-color: #ff9a45; }
:focus-visible { outline: 2px solid #ff9a45; outline-offset: 3px; }
</style>
<title>NyaNinja authorization</title>
<h1>Anslut till NyaNinja</h1>
<p>Klient: ${escape(details.clientName)}</p>
<p>Klientdomän: ${escape(details.clientDomain || 'Ej verifierad')}</p>
<p>Omdirigering: ${escape(details.redirectHost)}</p>
${details.redirectIsLoopback ? '<p>Varning: lokal klient.</p>' : ''}
<p>Behörighet: mcp:read</p>
<p>Läsåtkomst till projektet i högst två timmar.
Terminalexekvering är en separat, uttrycklig och återkallningsbar behörighet.</p>
<form method="post">
<input type="hidden" name="handle" value="${escape(consent.handle)}">
${await projectField(request, env)}
<p><label><input type="checkbox" name="computerObserve" value="yes">
Tillåt även mätning av CPU, minne, disk och antal jobb med en fast systemkontroll
i projektets redan aktiva Linux-miljö. Inga egna kommandon. En sovande miljö startas inte.</label></p>
<p><label><input type="checkbox" name="terminalExecute" value="yes">
Tillåt terminalexekvering (nyaninja.terminal.execute) i projektets beständiga Linux-miljö.
Kommandon körs utan Grok-inferens, återanvänder terminalmotorn, arbetsytesynkronisering och Blender.
Behörigheten är projektbunden och kan återkallas när som helst.</label></p>
<button name="decision" value="approve">Godkänn</button>
<button name="decision" value="deny" formnovalidate>Neka</button>
</form>
</html>`, { headers: consent.headers });
      }

      if (request.method !== 'POST') return reject(405);
      if (request.headers.get('origin') !== url.origin) {
        return reject();
      }

      const form = await request.formData();
      const handle = String(form.get('handle') ?? '');

      if (form.get('decision') !== 'approve') {
        const denied = await oauth.denyConsent(request, handle);
        return new Response(null, {
          status: 302,
          headers: denied.headers
        });
      }

      const projectId = String(form.get('projectId') ?? '');
      if (!/^[a-f0-9]{32}$/.test(projectId)) {
        return reject(400);
      }

      const projectKey =
        projectAccessKeyFromRequest(request, projectId) ??
        await resolveWorkspaceProjectKey(
          request, env, projectId, { existingOnly: true }
        );

      if (!projectKey) return reject();

      const access = {
        project: coordinator(env, projectId),
        projectKey
      };

      const existing = await access.project.matchesProjectAccess({
        projectId,
        projectKey: access.projectKey
      });

      if (existing?.authorized !== true) return reject();

      const approved = await oauth.approveConsent(
        request, handle, { scope: ['mcp:read'] }
      );

      const computerObserve = form.get('computerObserve') === 'yes';
      const terminalExecute = form.get('terminalExecute') === 'yes';
      const grant = await access.project.mintDelegatedAgentGrant({
        projectId,
        scopes: ['workspace.read', 'mission.read', ...(computerObserve ? ['computer.observe'] : []), ...(terminalExecute ? ['terminal.execute'] : [])],
        budgetUsd: 0.01,
        ttlMs: 7200000,
        maxDelegationDepth: 1
      });

      if (!/^[a-f0-9]{64}$/.test(grant?.token ?? '')) {
        return reject(503);
      }

      let redirectTo;
      try {
        ({ redirectTo } = await oauth.completeAuthorization({
        request: approved.request,
        userId: email,
        metadata: {},
        scope: ['mcp:read'],
        props: {
          projectId,
          computerObserve,
          terminalExecute,
          grantToken: grant.token
        }
        }));
      } catch (error) {
        await access.project.revokeDelegatedAgentGrant({
          projectId,
          grantId: grant.grantId
        });
        throw error;
      }

      approved.headers.set('Location', redirectTo);

      return new Response(null, {
        status: 302,
        headers: approved.headers
      });
    } catch {
      return reject();
    }
  }
};
