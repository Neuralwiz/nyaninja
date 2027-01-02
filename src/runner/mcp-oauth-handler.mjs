import { coordinator } from './repair-control-http.mjs';
import { ownerWorkspaceCoordinatorName } from './owner-workspace.mjs';
import {
  validBinding, workspaceBound,
  authorizeOAuthMcpCall,
  filterOAuthMcpTools
} from './mcp-oauth-policy.mjs';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    }
  });
}

// Studio uses UUIDs. Keep accepting the original compact Mission IDs.
const missionIdPattern = '^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$';
const missionIdFormat = new RegExp(missionIdPattern);

const projectList = {
  name: 'nyaninja.projects.list',
  description: 'List current NyaNinja projects and IDs. Use the matching projectId for other tools.',
  annotations: { readOnlyHint: true },
  inputSchema: { type: 'object', properties: {}, additionalProperties: false }
};

function scopeForTool(tool) {
  return tool === 'nyaninja.terminal.execute' ? 'terminal.execute'
    : tool === 'nyaninja.computer.observe' ? 'computer.observe'
    : ['nyaninja.missions.list', 'nyaninja.replay', 'nyaninja.mirror'].includes(tool) ? 'mission.read' : 'workspace.read';
}

async function workspaceCall(env, props, tool, args, forward, deny, id) {
  const { workspaceId, sessionId, grantToken } = props;
  const listing = tool === projectList.name;
  const scope = scopeForTool(tool);
  const projectId = listing ? null : args.projectId;
  try {
    const workspace = coordinator(env, ownerWorkspaceCoordinatorName(workspaceId));
    const target = await workspace.resolveMcpWorkspaceTarget({ workspaceId, sessionId, grantToken, scope, projectId });
    if (!target) return deny('MCP_WORKSPACE_ACCESS_DENIED');
    if (listing) {
      return json({ jsonrpc: '2.0', id, result: { content: [
        { type: 'text', text: JSON.stringify({ projects: target.projects }) }
      ] } });
    }
    const project = coordinator(env, projectId);
    const access = await project.matchesProjectAccess({ projectId, projectKey: target.projectKey });
    if (access?.authorized !== true) return deny('MCP_WORKSPACE_ACCESS_DENIED');
    // Keep downstream enforcement project-scoped. No owner key enters the request.
    const grant = await project.mintDelegatedAgentGrant({
      projectId, scopes: [scope], budgetUsd: 0.01, ttlMs: 180000, maxDelegationDepth: 1
    });
    try {
      if (!/^[a-f0-9]{64}$/.test(grant?.token ?? '')) return deny('MCP_GRANT_UNAVAILABLE');
      return await forward(grant.token);
    } finally {
      // Never replay a completed command because cleanup failed. TTL bounds orphan grants.
      try { await project.revokeDelegatedAgentGrant({ projectId, grantId: grant.grantId }); }
      catch { console.warn('MCP_PROJECT_GRANT_CLEANUP_FAILED'); }
    }
  } catch {
    return deny('MCP_WORKSPACE_CALL_FAILED');
  }
}

function describeBoundRead(tool, workspace) {
  const schema = tool.inputSchema;
  const properties = {
    ...schema.properties,
    projectId: {
      type: 'string', pattern: '^[a-f0-9]{32}$',
      description: workspace ? 'Omit only when the workspace has one authorized project. For multiple projects, use nyaninja.workspace.list without arguments to discover project IDs and pass the intended ID.' : 'Omit to use the project approved during OAuth.'
    }
  };
  if (schema.required.includes('missionId')) {
    properties.missionId = { type: 'string', pattern: missionIdPattern };
  }
  return {
    ...tool,
    annotations: { ...tool.annotations, readOnlyHint: !['nyaninja.chat', 'nyaninja.terminal.execute'].includes(tool.name) },
    inputSchema: {
      ...schema, properties,
      required: schema.required.filter(key => key !== 'projectId')
    }
  };
}

export function createOAuthMcpHandler({ dispatch }) {
  if (typeof dispatch !== 'function') {
    throw new Error('MCP_DISPATCH_REQUIRED');
  }

  return {
    async fetch(request, env, ctx) {
      const auth = {
        scope: ctx?.auth?.scope,
        props: ctx?.props
      };

      if (!Array.isArray(auth.scope) ||
          !auth.scope.includes('mcp:read') ||
          !validBinding(auth.props) ||
          typeof auth.props?.grantToken !== 'string' ||
          !/^[a-f0-9]{64}$/.test(auth.props?.grantToken ?? '')) {
        return json({ error: 'MCP_AUTHORIZATION_REQUIRED' }, 403);
      }

      const origin = request.headers.get('origin');

      if (origin !== null &&
          origin !== new URL(request.url).origin) {
        return json({ error: 'MCP_ORIGIN_REJECTED' }, 403);
      }

      if (request.method !== 'POST') {
        return new Response(null, {
          status: 405,
          headers: { allow: 'POST' }
        });
      }

      let body;
      try {
        const reader = request.body.getReader();
        const decoder = new TextDecoder();
        let size = 0;
        let raw = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;

          if (size > 32768) {
            await reader.cancel();
            return json({ error: 'MCP_REQUEST_TOO_LARGE' }, 413);
          }

          raw += decoder.decode(value, { stream: true });
        }

        raw += decoder.decode();
        body = JSON.parse(raw);
      } catch {
        return json({ error: 'MCP_INVALID_JSON' }, 400);
      }

      const deny = (message, data = undefined) => json({
        jsonrpc: '2.0',
        id: body?.id ?? null,
        error: { code: -32001, message, ...(data === undefined ? {} : { data }) }
      });

      if (body?.jsonrpc !== '2.0') {
        return deny('MCP_INVALID_REQUEST');
      }

      const workspace = workspaceBound(auth.props);
      const forward = token => dispatch(new Request(new URL('/mcp', request.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-nyaninja-agent-grant': token },
        body: JSON.stringify(body)
      }), env);

      if (body.method === 'tools/call') {
        const tool = body.params?.name;
        const supplied = body.params?.arguments;
        if (supplied !== undefined &&
            (!supplied || typeof supplied !== 'object' || Array.isArray(supplied))) {
          return deny('MCP_INVALID_ARGUMENTS');
        }
        if (workspace && (tool === projectList.name ||
            (tool === 'nyaninja.workspace.list' && Object.keys(supplied ?? {}).length === 0))) {
          if (Object.keys(supplied ?? {}).length) return deny('MCP_INVALID_ARGUMENTS');
          return workspaceCall(env, auth.props, projectList.name, {}, forward, deny, body.id ?? null);
        }
        // Explicit mismatches must still be rejected by the policy.
        const args = { projectId: auth.props.projectId, ...supplied };

        // A global consent binds a workspace, not a mutable active-project pointer.
        // Resolve an omitted target only when there is exactly one authorized project.
        // Explicit invalid or foreign targets still reach the existing rejection path.
        if (workspace && !Object.hasOwn(supplied ?? {}, 'projectId')) {
          if (!filterOAuthMcpTools([{ name: tool }], auth).length) return deny('MCP_TOOL_NOT_AUTHORIZED');
          try {
            const { workspaceId, sessionId, grantToken } = auth.props;
            const target = await coordinator(env, ownerWorkspaceCoordinatorName(workspaceId))
              .resolveMcpWorkspaceTarget({ workspaceId, sessionId, grantToken, scope: scopeForTool(tool), projectId: null });
            if (!Array.isArray(target?.projects)) return deny('MCP_WORKSPACE_ACCESS_DENIED');
            if (target.projects.length !== 1) {
              return deny('MCP_PROJECT_BINDING_REQUIRED', {
                hint: 'Use nyaninja.workspace.list without arguments and pass the intended projectId.',
                projects: target.projects.map(({ projectId, title }) => ({ projectId, title }))
              });
            }
            args.projectId = target.projects[0].projectId;
          } catch { return deny('MCP_WORKSPACE_CALL_FAILED'); }
        }

        if (['nyaninja.replay', 'nyaninja.mirror'].includes(tool) &&
            (typeof args?.missionId !== 'string' ||
             !missionIdFormat.test(args.missionId))) {
          return deny('MCP_MISSION_ID_INVALID');
        }

        const decision = authorizeOAuthMcpCall({
          auth,
          tool, args
        });

        if (!decision.authorized) {
          return deny(decision.reason);
        }
        body.params.arguments = args;
        if (workspace) return workspaceCall(env, auth.props, tool, args, forward, deny, body.id ?? null);
      } else if (![
        'initialize',
        'notifications/initialized',
        'ping',
        'tools/list'
      ].includes(body.method)) {
        return deny('MCP_METHOD_NOT_AUTHORIZED');
      }

      const result = await forward(auth.props.grantToken);

      if (body.method !== 'tools/list' || !result.ok) {
        return result;
      }

      const payload = await result.json();

      if (Array.isArray(payload?.result?.tools)) {
        payload.result.tools =
          filterOAuthMcpTools(payload.result.tools, auth).map(tool => describeBoundRead(tool, workspace));
        if (workspace) payload.result.tools.unshift(projectList);
      }

      return json(payload);
    }
  };
}
