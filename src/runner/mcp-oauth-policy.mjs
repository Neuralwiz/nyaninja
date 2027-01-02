const READ_TOOLS = Object.freeze([
  'nyaninja.workspace.list',
  'nyaninja.workspace.read',
  'nyaninja.missions.list',
  'nyaninja.replay',
  'nyaninja.mirror'
]);

export const MCP_READ_SCOPE = 'mcp:read';

export function workspaceBound(props) {
  return props?.projectId === undefined && typeof props?.workspaceId === 'string' &&
    /^[a-f0-9]{32}$/.test(props.workspaceId) &&
    (props.sessionId === null || (typeof props.sessionId === 'string' && /^[a-f0-9]{16}$/.test(props.sessionId)));
}

export function validBinding(props) {
  return workspaceBound(props) || (props?.workspaceId === undefined &&
    typeof props?.projectId === 'string' && /^[a-f0-9]{32}$/.test(props.projectId));
}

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

  const projectId = workspaceBound(auth.props) ? args?.projectId : auth.props?.projectId;

  if (!validBinding(auth.props) || typeof projectId !== 'string' ||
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
      !validBinding(auth.props)) {
    return [];
  }
  return tools.filter(tool =>
    isAuthorizedTool(tool.name, auth)
  );
}
