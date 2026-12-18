import { useHarness } from './helpers/harness.js';
import { SEED } from './helpers/mockApi.js';
import { postInitialize } from '../shared/mcp.js';
import { ServerProcess } from './helpers/server.js';
import { SentrySink } from './helpers/sentrySink.js';

const sink = new SentrySink();
// Registered before the harness, so the sink listens when the server starts.
beforeAll(() => sink.start());
afterAll(() => sink.stop());

const h = useHarness({}, () => ({ SENTRY_DSN: sink.dsn }));

const projectPath = `/projects/${SEED.projectId}`;
const environmentsPath = `${projectPath}/environments`;

afterEach(() => {
  h.api.faults.clear();
  sink.envelopes.length = 0;
});

describe('Sentry error reports', () => {
  it('sends one event for an upstream 500 in a tool, tagged with the tool, without the token', async () => {
    h.api.faults.set(projectPath, 500);
    await h.session.callError('info-project', { project_id: SEED.projectId });

    const [event] = await sink.waitForEvents(1);
    expect(event.tags).toMatchObject({ tool: 'info-project' });
    expect(event.environment).toBe('development');
    expect(event.exception?.values?.at(-1)?.value).toBe('HTTP 500 Internal Server Error');
    // The token and the API response body stay on the server.
    expect(sink.envelopes.join('\n')).not.toContain(h.token);
    expect(sink.envelopes.join('\n')).not.toContain('Mock fault');
  });

  it('sends one event for an upstream 500 in a tool with metrics', async () => {
    h.api.faults.set(`/organizations/${SEED.organizationId}/projects`, 500);
    await h.session.callError('list-project', { organization_id: SEED.organizationId });

    const [event] = await sink.waitForEvents(1);
    expect(event.tags).toMatchObject({ tool: 'list-project' });
  });

  // A fresh server, so that its first JWKS fetch meets the fault.
  it('sends one event when the JWKS cannot be fetched', async () => {
    h.api.faults.set('/.well-known/jwks.json', 500);
    const server = await ServerProcess.start(h.api.url, { SENTRY_DSN: sink.dsn });
    try {
      const token = await h.api.sign(server.mcpUrl);
      expect((await postInitialize(server.mcpUrl, `Bearer ${token}`)).status).toBe(500);

      const [event] = await sink.waitForEvents(1);
      expect(event.tags).toMatchObject({ component: 'auth' });
    } finally {
      await server.stop();
    }
  });

  // The SDK and express.json() reject these requests for a client fault and report them as errors.
  it('sends no event for a request that the server rejects for a client fault', async () => {
    const post = (contentType: string, body: string, headers: Record<string, string> = {}) =>
      fetch(h.server.mcpUrl, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${h.token}`,
          'content-type': contentType,
          accept: 'application/json, text/event-stream',
          ...headers,
        },
        body,
      });
    expect((await post('application/json', '{not json')).status).toBe(400);
    expect((await post('text/plain', '{}')).status).toBeGreaterThanOrEqual(400);
    // The SDK reports this one as a plain error: "Rejected inbound request (name-header-mismatch) ...".
    const mismatch = await post(
      'application/json',
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'info-project',
          arguments: { project_id: SEED.projectId },
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      }),
      {
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': 'tools/call',
        'mcp-name': 'list-project',
      }
    );
    expect(mismatch.status).toBe(400);
    h.api.faults.set(environmentsPath, 500);
    await h.session.callError('list-environment', { project_id: SEED.projectId });

    await sink.waitForEvents(1);
    // Wait for a late event of the rejected requests.
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(sink.events.map(event => event.tags?.tool)).toEqual(['list-environment']);
  });

  // The 404 call comes first: if it sent an event, the sink would get it before the 500 event.
  it('sends no event for an upstream 404', async () => {
    h.api.faults.set(projectPath, 404);
    await h.session.callError('info-project', { project_id: SEED.projectId });
    h.api.faults.set(environmentsPath, 500);
    await h.session.callError('list-environment', { project_id: SEED.projectId });

    await sink.waitForEvents(1);
    // Wait for a late event of the 404 call.
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(sink.events.map(event => event.tags?.tool)).toEqual(['list-environment']);
  });
});
