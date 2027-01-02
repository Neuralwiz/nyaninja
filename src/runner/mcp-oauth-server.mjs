import { OAuthProvider } from '@cloudflare/workers-oauth-provider';
import { createOAuthMcpHandler } from './mcp-oauth-handler.mjs';
import { handleRepairControlRequest } from './worker-api.mjs';
import { publicRepairControlEnvironment } from './worker-environment.mjs';

export function createMcpOAuthProvider({ origin, consentHandler }) {
  const resource = new URL('/mcp/oauth', origin).href;

  return new OAuthProvider({
    apiRoute: '/mcp/oauth',
    apiHandler: createOAuthMcpHandler({
      dispatch: (request, env) =>
        handleRepairControlRequest(
          request,
          publicRepairControlEnvironment(env)
        )
    }),
    defaultHandler: consentHandler,
    authorizeEndpoint: '/oauth/authorize',
    tokenEndpoint: '/oauth/token',
    clientRegistrationEndpoint: '/oauth/register',
    scopesSupported: ['mcp:read'],
    requiredScopes: ['mcp:read'],
    resourceMetadata: { resource },
    clientIdMetadataDocumentEnabled: true,
    accessTokenTTL: 900,
    // OAuth transport refresh must not expire earlier than 30-day consent.
    // The independently checked, revocable delegated grant still sets access lifetime.
    refreshTokenTTL: 30 * 24 * 60 * 60,
    allowTokenExchangeGrant: false
  });
}
