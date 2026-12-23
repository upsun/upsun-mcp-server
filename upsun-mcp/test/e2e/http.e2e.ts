import { DERIVED_BAD_TOKENS, postInitialize, REFUSED_BODIES } from '../shared/mcp.js';
import { loadConfig } from './helpers/config.js';
import { cliAccessToken } from './helpers/token.js';

const config = loadConfig();
const token = cliAccessToken(config.cli);

describe(`HTTP surface of ${config.serverUrl}`, () => {
  it('answers the health check', async () => {
    const response = await fetch(`${config.serverUrl}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'healthy' });
  });

  it('names this server as the resource and the target Auth as authorization server', async () => {
    const response = await fetch(`${config.serverUrl}/.well-known/oauth-protected-resource`);
    expect(response.status).toBe(200);
    const metadata = await response.json();
    expect(metadata.resource).toBe(config.mcpUrl);
    expect(metadata.authorization_servers).toEqual([config.authUrl]);
  });

  it('serves the authorization server metadata of the target Auth', async () => {
    const response = await fetch(`${config.serverUrl}/.well-known/oauth-authorization-server`);
    expect(response.status).toBe(200);
    expect((await response.json()).issuer).toBe(config.authUrl);
  });

  it('accepts the CLI access token', async () => {
    const response = await postInitialize(config.mcpUrl, `Bearer ${token}`);
    expect(response.status).toBe(200);
  });

  it.each(DERIVED_BAD_TOKENS)(
    'refuses %s with 401 and the resource metadata URL (AI-231)',
    async (_, make) => {
      const bad = make(token);
      const response = await postInitialize(
        config.mcpUrl,
        bad === undefined ? undefined : `Bearer ${bad}`
      );
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toContain(
        `resource_metadata="${config.serverUrl}/.well-known/oauth-protected-resource"`
      );
    }
  );

  it.each(REFUSED_BODIES)(
    'answers %s with a JSON-RPC error',
    async (_, body, contentType, status, code) => {
      const response = await fetch(config.mcpUrl, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': contentType },
        body,
      });
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({
        jsonrpc: '2.0',
        error: { code, message: expect.any(String) },
        id: null,
      });
    }
  );
});
