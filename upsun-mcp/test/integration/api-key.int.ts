import { McpSession } from './helpers/mcp.js';
import { MockApi, SEED } from './helpers/mockApi.js';
import { ServerProcess } from './helpers/server.js';

// The server caches one SDK client per API key for its lifetime, so these tests run in order.
const api = new MockApi();
let server: ServerProcess;

beforeAll(async () => {
  await api.start();
  server = await ServerProcess.start(api.url);
});

afterAll(async () => {
  await server?.stop();
  await api.stop();
});

async function withSession<T>(
  headers: Record<string, string>,
  run: (session: McpSession) => Promise<T>,
  token?: string
): Promise<T> {
  const session = await McpSession.open(server.mcpUrl, token, headers);
  try {
    return await run(session);
  } finally {
    await session.close();
  }
}

const apiKey = { 'upsun-api-token': SEED.apiToken };
const infoProject = (session: McpSession): Promise<string> =>
  session.callText('info-project', { project_id: SEED.projectId });
const projectRequests = (): (string | undefined)[] =>
  api.requests.filter(r => r.path === `/projects/${SEED.projectId}`).map(r => r.authorization);

describe('upsun-api-token header', () => {
  it('exchanges the API key with the api_token grant and calls the API with the access token', async () => {
    await withSession(apiKey, infoProject);

    expect(api.requests.filter(r => r.path === '/oauth2/token')).toEqual([
      expect.objectContaining({
        method: 'POST',
        authorization: `Basic ${btoa('platform-api-user:')}`,
        body: expect.objectContaining({ grant_type: 'api_token', api_token: SEED.apiToken }),
      }),
    ]);
    expect(projectRequests()).toEqual(['Bearer api-access-token-1']);
    // The API key itself only goes to the token endpoint.
    expect(api.requests.filter(r => r.authorization?.includes(SEED.apiToken))).toEqual([]);
  });

  it('reuses the access token across MCP sessions', async () => {
    await withSession(apiKey, infoProject);

    expect(api.issuedTokens).toEqual(['api-access-token-1']);
    expect(projectRequests().at(-1)).toBe('Bearer api-access-token-1');
  });

  it('exchanges the API key again when the API refuses the access token', async () => {
    api.revoke('api-access-token-1');

    await withSession(apiKey, infoProject);

    expect(api.issuedTokens).toEqual(['api-access-token-1', 'api-access-token-2']);
    expect(projectRequests().slice(-2)).toEqual([
      'Bearer api-access-token-1',
      'Bearer api-access-token-2',
    ]);
  });

  it('takes precedence over the Authorization header', async () => {
    await withSession(apiKey, infoProject, 'not-a-jwt');

    expect(projectRequests().at(-1)).toBe('Bearer api-access-token-2');
  });

  it('gives a tool error for an unknown API key', async () => {
    const text = await withSession({ 'upsun-api-token': 'unknown-api-token' }, session =>
      session.callError('info-project', { project_id: SEED.projectId })
    );

    expect(text).toContain('Token exchange failed');
  });

  describe('with an unsubstituted placeholder, e.g. ${UPSUN_API_TOKEN}', () => {
    const placeholder = { 'upsun-api-token': '${UPSUN_API_TOKEN}' };

    it('falls back to the bearer token', async () => {
      const token = await api.sign(server.mcpUrl);
      await withSession(placeholder, infoProject, token);

      expect(projectRequests().at(-1)).toBe(`Bearer ${token}`);
    });

    it('gets 401 without a bearer token', async () => {
      const response = await fetch(server.mcpUrl, {
        method: 'POST',
        headers: {
          ...placeholder,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(response.status).toBe(401);
    });
  });
});
