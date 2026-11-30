import { loadConfig } from './helpers/config.js';
import { cliAccessToken } from './helpers/token.js';

const config = loadConfig();
const token = cliAccessToken(config.cli);

const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'upsun-mcp-e2e', version: '1.0.0' },
  },
};

function postInitialize(authorization?: string): Promise<globalThis.Response> {
  return fetch(config.mcpUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(authorization ? { authorization } : {}),
    },
    body: JSON.stringify(INITIALIZE),
  });
}

function base64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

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
    const response = await postInitialize(`Bearer ${token}`);
    expect(response.status).toBe(200);
  });

  describe('refuses a request without a valid token (AI-231)', () => {
    const [header, payload] = token.split('.');
    // Flip the first signature character, so that the signature no longer matches the payload.
    const signature = token.split('.')[2];
    const tampered = `${header}.${payload}.${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
    const unsigned = `${base64url({ alg: 'none', typ: 'JWT' })}.${payload}.`;

    it.each([
      ['no Authorization header', undefined],
      ['a token that is not a JWT', 'Bearer not-a-jwt'],
      ['an unsigned token (alg none)', `Bearer ${unsigned}`],
      ['a token with a tampered signature', `Bearer ${tampered}`],
    ])('%s gets 401 with a pointer to the resource metadata', async (_label, authorization) => {
      const response = await postInitialize(authorization);
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toContain(
        `resource_metadata="${config.serverUrl}/.well-known/oauth-protected-resource"`
      );
    });
  });
});
