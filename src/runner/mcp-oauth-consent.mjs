import { readAccessEmail } from './owner-workspace-http.mjs';
import { coordinator } from './repair-control-http.mjs';
import { projectAccessKeyFromRequest } from './project-access.mjs';
import { resolveWorkspaceProjectKey } from './owner-workspace-http.mjs';

const escape = value => String(value ?? '').replace(
  /[&<>"']/g,
  char => `&#${char.charCodeAt(0)};`
);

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
<title>NyaNinja authorization</title>
<h1>Anslut till NyaNinja</h1>
<p>Klient: ${escape(details.clientName)}</p>
<p>Klientdomän: ${escape(details.clientDomain || 'Ej verifierad')}</p>
<p>Omdirigering: ${escape(details.redirectHost)}</p>
${details.redirectIsLoopback ? '<p>Varning: lokal klient.</p>' : ''}
<p>Behörighet: mcp:read</p>
<p>Läsåtkomst till projektet i högst två timmar.
Ingen terminalexekvering eller skrivåtkomst.</p>
<form method="post">
<input type="hidden" name="handle" value="${escape(consent.handle)}">
<label>Projekt-ID
<input name="projectId" required pattern="[a-f0-9]{32}">
</label>
<p><label><input type="checkbox" name="computerObserve" value="yes">
Tillåt även mätning av CPU, minne, disk och antal jobb med en fast systemkontroll
i projektets redan aktiva Linux-miljö. Inga egna kommandon. En sovande miljö startas inte.</label></p>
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
      const grant = await access.project.mintDelegatedAgentGrant({
        projectId,
        scopes: ['workspace.read', 'mission.read', ...(computerObserve ? ['computer.observe'] : [])],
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
