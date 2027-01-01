import {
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

function describeBoundRead(tool) {
  const schema = tool.inputSchema;
  const properties = {
    ...schema.properties,
    projectId: {
      type: 'string', pattern: '^[a-f0-9]{32}$',
      description: 'Omit to use the project approved during OAuth.'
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
          typeof auth.props?.projectId !== 'string' ||
          typeof auth.props?.grantToken !== 'string' ||
          !/^[a-f0-9]{32}$/.test(auth.props?.projectId ?? '') ||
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

      const deny = message => json({
        jsonrpc: '2.0',
        id: body?.id ?? null,
        error: { code: -32001, message }
      });

      if (body?.jsonrpc !== '2.0') {
        return deny('MCP_INVALID_REQUEST');
      }

      if (body.method === 'tools/call') {
        const tool = body.params?.name;
        const supplied = body.params?.arguments;
        if (supplied !== undefined &&
            (!supplied || typeof supplied !== 'object' || Array.isArray(supplied))) {
          return deny('MCP_INVALID_ARGUMENTS');
        }
        // Explicit mismatches must still be rejected by the policy.
        const args = { projectId: auth.props.projectId, ...supplied };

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
      } else if (![
        'initialize',
        'notifications/initialized',
        'ping',
        'tools/list'
      ].includes(body.method)) {
        return deny('MCP_METHOD_NOT_AUTHORIZED');
      }

      // Never forward caller-supplied owner credentials.
      const headers = new Headers({
        'content-type': 'application/json',
        'x-nyaninja-agent-grant': auth.props.grantToken
      });

      const internal = new Request(
        new URL('/mcp', request.url),
        {
          method: 'POST',
          headers,
          body: JSON.stringify(body)
        }
      );

      const result = await dispatch(internal, env);

      if (body.method !== 'tools/list' || !result.ok) {
        return result;
      }

      const payload = await result.json();

      if (Array.isArray(payload?.result?.tools)) {
        payload.result.tools =
          filterOAuthMcpTools(payload.result.tools, auth).map(describeBoundRead);
      }

      return json(payload);
    }
  };
}
