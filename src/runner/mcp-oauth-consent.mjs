import { accountHash, readAccessEmail } from './owner-workspace-http.mjs';
import { coordinator } from './repair-control-http.mjs';
import { projectAccessKeyFromRequest } from './project-access.mjs';
import { resolveWorkspaceProjectKey } from './owner-workspace-http.mjs';
import { OWNER_WORKSPACE_DIRECTORY, ownerWorkspaceSessionFromRequest, ownerWorkspaceCoordinatorName } from './owner-workspace.mjs';

const escape = value => String(value ?? '').replace(
  /[&<>"']/g,
  char => `&#${char.charCodeAt(0)};`
);

async function workspaceBinding(request, env, email) {
  const account = await coordinator(env, OWNER_WORKSPACE_DIRECTORY)
    .lookupOwnerWorkspaceAccount({ emailHash: accountHash(email) });
  if (typeof account === 'string' && /^[a-f0-9]{32}$/.test(account)) {
    return { workspaceId: account, sessionId: null };
  }
  const session = ownerWorkspaceSessionFromRequest(request);
  if (!session) return null;
  const workspace = coordinator(env, ownerWorkspaceCoordinatorName(session.workspaceId));
  const access = await workspace.authorizeOwnerWorkspace(session);
  if (!access?.authorized || access.mergedInto) return null;
  return { workspaceId: session.workspaceId, sessionId: session.sessionId };
}

async function projectField(request, env, email) {
  let binding;
  try { binding = await workspaceBinding(request, env, email); } catch { /* Manual project access remains available. */ }
  if (binding) {
    let projects = [];
    const session = ownerWorkspaceSessionFromRequest(request);
    if (session?.workspaceId === binding.workspaceId) {
      try {
        const workspace = coordinator(env, ownerWorkspaceCoordinatorName(binding.workspaceId));
        const snapshot = await workspace.readOwnerWorkspace({ session, includeKeys: false });
        projects = snapshot.projects.filter(item => /^[a-f0-9]{32}$/.test(item?.projectId ?? ''));
      } catch { /* Account consent does not require a Studio cookie. */ }
    }
    const options = projects.map(item => '<option value="' + escape(item.projectId) + '">' +
      escape(item.title || item.projectId) + '</option>').join('');
    return '<label>Omfattning<select name="projectId" required>' +
      '<option value="workspace:' + binding.workspaceId + '">Hela NyaNinja – alla mina projekt</option>' +
      options + '<option value="manual">Ett annat projekt via ID</option></select></label>' +
      '<small>Hela NyaNinja omfattar alla nuvarande och framtida projekt i arbetsytan, även för de extra behörigheter du väljer nedan.</small>' +
      '<details><summary>Ange ID för ett annat projekt</summary>' +
      '<label>Projekt-ID (endast vid val via ID)<input name="manualId" maxlength="32" autocapitalize="none" spellcheck="false"></label></details>';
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
input[name="projectId"], input[name="manualId"], select[name="projectId"] { display: block; box-sizing: border-box; width: 100%; padding: .8rem; margin: .5rem 0; font: inherit; border: 1px solid #666; border-radius: 6px; }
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
<p>Läsåtkomst inom vald omfattning. Standardtiden är två timmar.
Terminalexekvering är en separat, uttrycklig och återkallningsbar behörighet.</p>
<form method="post">
<input type="hidden" name="handle" value="${escape(consent.handle)}">
${await projectField(request, env, email)}
<label>Behörighetens längsta giltighetstid
<select name="duration">
<option value="2h" selected>2 timmar</option>
<option value="24h">24 timmar</option>
<option value="30d">30 dagar</option>
</select></label>
<p>Gäller även valda extrabehörigheter. Återkallning eller en avslutad session kan avbryta åtkomsten tidigare.</p>
<p><label><input type="checkbox" name="computerObserve" value="yes">
Tillåt även mätning av CPU, minne, disk och antal jobb med en fast systemkontroll
i respektive projekts redan aktiva Linux-miljö. Inga egna kommandon. En sovande miljö startas inte.</label></p>
<p><label><input type="checkbox" name="terminalExecute" value="yes">
Tillåt terminalexekvering (nyaninja.terminal.execute) i respektive projekts beständiga Linux-miljö.
Kommandon körs utan Grok-inferens, återanvänder terminalmotorn, arbetsytesynkronisering och Blender.
Behörigheten gäller hela den valda omfattningen.</label></p>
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

      if (form.getAll('duration').length > 1) return reject(400);
      const duration = form.get('duration') ?? '2h';
      if (!['2h', '24h', '30d'].includes(duration)) return reject(400);
      const ttlMs = { '2h': 2, '24h': 24, '30d': 720 }[duration] * 3600000;
      const selection = String(form.get('projectId') ?? '');
      if (selection !== 'manual' && form.get('manualId')) return reject(400);
      let binding, project, projectId;
      if (selection.startsWith('workspace:')) {
        binding = await workspaceBinding(request, env, email);
        if (!binding || selection !== 'workspace:' + binding.workspaceId) return reject();
        projectId = binding.workspaceId;
        project = coordinator(env, ownerWorkspaceCoordinatorName(projectId));
      } else {
        projectId = selection === 'manual' ? String(form.get('manualId') ?? '') : selection;
        if (!/^[a-f0-9]{32}$/.test(projectId)) return reject(400);
        const projectKey = projectAccessKeyFromRequest(request, projectId) ??
          await resolveWorkspaceProjectKey(request, env, projectId, { existingOnly: true });
        if (!projectKey) return reject();
        project = coordinator(env, projectId);
        const existing = await project.matchesProjectAccess({ projectId, projectKey });
        if (existing?.authorized !== true) return reject();
      }

      const approved = await oauth.approveConsent(
        request, handle, { scope: ['mcp:read'] }
      );

      const computerObserve = form.get('computerObserve') === 'yes';
      const terminalExecute = form.get('terminalExecute') === 'yes';
      const grant = await project.mintDelegatedAgentGrant({
        projectId,
        scopes: ['workspace.read', 'mission.read', ...(computerObserve ? ['computer.observe'] : []), ...(terminalExecute ? ['terminal.execute'] : [])],
        budgetUsd: 0.01,
        ttlMs,
        ...(duration === '2h' ? {} : { oauthConsentDuration: duration }),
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
          ...(binding ?? { projectId }),
          computerObserve,
          terminalExecute,
          grantToken: grant.token
        }
        }));
      } catch (error) {
        await project.revokeDelegatedAgentGrant({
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
