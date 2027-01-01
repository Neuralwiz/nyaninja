const READ_TOOLS = Object.freeze([
  'nyaninja.workspace.list',
  'nyaninja.workspace.read',
  'nyaninja.replay',
  'nyaninja.mirror'
]);

export const MCP_READ_SCOPE = 'mcp:read';

export function authorizeOAuthMcpCall({
  auth, tool, args
} = {}) {
  const deny = reason => ({
    authorized: false, reason
  });

  if (!Array.isArray(auth?.scope) ||
      !auth.scope.includes(MCP_READ_SCOPE)) {
    return deny('MCP_SCOPE_REQUIRED');
  }

  const projectId = auth.props?.projectId;

  if (typeof projectId !== 'string' ||
      !/^[a-f0-9]{32}$/.test(projectId)) {
    return deny('MCP_PROJECT_BINDING_REQUIRED');
  }

  if (!isAuthorizedTool(tool, auth)) {
    return deny('MCP_TOOL_NOT_AUTHORIZED');
  }

  if (args?.projectId !== projectId) {
    return deny('MCP_PROJECT_MISMATCH');
  }

  return { authorized: true, projectId };
}

function isAuthorizedTool(name, auth) {
  return READ_TOOLS.includes(name) ||
    (name === 'nyaninja.computer.observe' && auth?.props?.computerObserve === true) ||
    (name === 'nyaninja.terminal.execute' && auth?.props?.terminalExecute === true);
}

export function filterOAuthMcpTools(tools, auth) {
  if (!Array.isArray(auth?.scope) || !auth.scope.includes(MCP_READ_SCOPE) ||
      typeof auth.props?.projectId !== 'string' || !/^[a-f0-9]{32}$/.test(auth.props.projectId)) {
    return [];
  }
  return tools.filter(tool =>
    isAuthorizedTool(tool.name, auth)
  );
}
