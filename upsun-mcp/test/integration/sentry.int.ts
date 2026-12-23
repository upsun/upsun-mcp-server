import { connect } from 'node:net';
import { useHarness } from './helpers/harness.js';
import { SEED } from './helpers/mockApi.js';
import { McpSession, postInitialize } from '../shared/mcp.js';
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
  h.api.rawReplies.clear();
  sink.envelopes.length = 0;
});

describe('Sentry error reports', () => {
  it('sends one event for an upstream 500 in a tool, tagged with the tool, without the token', async () => {
    h.api.faults.set(projectPath, 500);
    await h.session.callError('info-project', { project_id: SEED.projectId });

    const events = await sink.settledEvents(1);
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event.tags).toMatchObject({ tool: 'info-project' });
    expect(event.environment).toBe('development');
    expect(event.exception?.values?.at(-1)?.value).toBe('HTTP 500 Internal Server Error');
    // The token and the API response body stay on the server.
    expect(sink.envelopes.join('\n')).not.toContain(h.token);
    expect(sink.envelopes.join('\n')).not.toContain('Mock fault');
    // The MCP SDK writes a console warning on each request: a breadcrumb would carry it.
    expect(event.breadcrumbs).toBeUndefined();
  });

  it('sends one event for an upstream 500 in a tool with metrics', async () => {
    h.api.faults.set(`/organizations/${SEED.organizationId}/projects`, 500);
    await h.session.callError('list-project', { organization_id: SEED.organizationId });

    const events = await sink.settledEvents(1);
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event.tags).toMatchObject({ tool: 'list-project' });
  });

  // A fresh server, so that its first JWKS fetch meets the fault.
  it('sends one event when the JWKS cannot be fetched', async () => {
    h.api.faults.set('/.well-known/jwks.json', 500);
    const server = await ServerProcess.start(h.api.url, { SENTRY_DSN: sink.dsn });
    try {
      const token = await h.api.sign(server.mcpUrl);
      expect((await postInitialize(server.mcpUrl, `Bearer ${token}`)).status).toBe(500);

      const events = await sink.settledEvents(1);
      expect(events).toHaveLength(1);
      const [event] = events;
      expect(event.tags).toMatchObject({ component: 'auth' });
    } finally {
      await server.stop();
    }
  });

  // SIGTERM comes right after the 500 response, while the SDK still builds the event.
  it('sends the queued event on SIGTERM, and only error events', async () => {
    h.api.faults.set('/.well-known/jwks.json', 500);
    const server = await ServerProcess.start(h.api.url, { SENTRY_DSN: sink.dsn });
    try {
      const token = await h.api.sign(server.mcpUrl);
      expect((await postInitialize(server.mcpUrl, `Bearer ${token}`)).status).toBe(500);
    } finally {
      await server.stop();
    }

    await sink.waitForEvents(1, 2000);
    expect(sink.items.map(item => item.type)).toEqual(['event']);
  });

  it('adds no Sentry trace headers to the requests to the Upsun API', async () => {
    await h.session.callJson('info-project', { project_id: SEED.projectId });

    const headers = h.api.requests.at(-1)?.headers ?? {};
    expect(headers['sentry-trace']).toBeUndefined();
    expect(headers.baggage).toBeUndefined();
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
    // A 2025-era request that does not accept an event stream: the SDK transport reports it to onerror.
    const legacy = await post(
      'application/json',
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'test', version: '1' },
        },
      }),
      { accept: 'application/json' }
    );
    expect(legacy.status).toBe(406);
    h.api.faults.set(environmentsPath, 500);
    await h.session.callError('list-environment', { project_id: SEED.projectId });

    expect((await sink.settledEvents(1)).map(event => event.tags?.tool)).toEqual([
      'list-environment',
    ]);
  });

  // express.json() skips text/plain, so the MCP adapter reads the body itself: it answers 499 and calls no onerror.
  it('sends no event when the client closes the connection during the request body', async () => {
    const { hostname, port } = new URL(h.server.url);
    const socket = connect(Number(port), hostname);
    await new Promise(resolve => socket.once('connect', resolve));
    const closed = new Promise(resolve => socket.once('close', resolve));
    socket.write(
      [
        'POST /mcp HTTP/1.1',
        `Host: ${hostname}:${port}`,
        `Authorization: Bearer ${h.token}`,
        'Accept: application/json, text/event-stream',
        'Content-Type: text/plain',
        'Content-Length: 100',
        '',
        '{"partial":',
      ].join('\r\n')
    );
    await new Promise(resolve => setTimeout(resolve, 100));
    socket.destroy();
    await closed;
    // Sentry's Dedupe drops an event equal to the one before it: no other test here uses a 502, in any test order.
    h.api.faults.set(environmentsPath, 502);
    await h.session.callError('list-environment', { project_id: SEED.projectId });

    const events = await sink.settledEvents(1);
    expect(events.map(event => event.tags?.tool)).toEqual(['list-environment']);
    expect(events[0].exception?.values?.at(-1)?.value).toBe('HTTP 502 Bad Gateway');
  });

  it('sends no event for an API key that Upsun Auth refuses', async () => {
    const session = await McpSession.open(h.server.mcpUrl, undefined, {
      'upsun-api-token': 'unknown-api-token',
    });
    try {
      expect(await session.callError('info-project', { project_id: SEED.projectId })).toContain(
        'Token exchange failed'
      );
    } finally {
      await session.close();
    }
    h.api.faults.set(environmentsPath, 500);
    await h.session.callError('list-environment', { project_id: SEED.projectId });

    expect((await sink.settledEvents(1)).map(event => event.tags?.tool)).toEqual([
      'list-environment',
    ]);
  });

  // JSON.parse quotes the start of the text that it cannot parse.
  it('sends the event of an API reply that is not JSON without the reply text', async () => {
    h.api.rawReplies.set(
      `${environmentsPath}/${SEED.environmentName}/observability/logs/query`,
      'DEMO_CUSTOMER_DATA'
    );
    const now = Date.now();
    await h.session.callError('query-environment-log', {
      project_id: SEED.projectId,
      environment_name: SEED.environmentName,
      from: new Date(now - 3600 * 1000).toISOString(),
      to: new Date(now).toISOString(),
    });

    const [event] = await sink.settledEvents(1);
    expect(event.tags).toMatchObject({ tool: 'query-environment-log' });
    expect(sink.envelopes.join('\n')).not.toContain('DEMO_CUSTOMER_DATA');
  });

  it('sends one warning for an output schema violation, without the output values', async () => {
    h.api.rawReplies.set(
      `${environmentsPath}/${SEED.environmentName}/backups`,
      JSON.stringify([{ id: SEED.backupId, size_used: 'DEMO_CUSTOMER_DATA' }])
    );
    const args = { project_id: SEED.projectId, environment_name: SEED.environmentName };
    await h.session.callText('list-backup', args);
    // The second call finds the same violations: the server reports them once per hour.
    await h.session.callText('list-backup', args);

    const events = await sink.settledEvents(1, () => sink.warnings);
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(event.level).toBe('warning');
      expect(event.tags).toMatchObject({ tool: 'list-backup' });
      expect(event.fingerprint?.slice(0, 2)).toEqual(['output-schema', 'list-backup']);
    }
    const sizeUsed = events.filter(event => event.tags?.['output.path'] === '$[*].size_used');
    expect(sizeUsed).toHaveLength(1);
    expect(sizeUsed[0].message).toBe(
      'Output schema violation in list-backup at $[*].size_used: invalid_type'
    );
    // One event per violated field, not one per call.
    expect(new Set(events.map(event => event.tags?.['output.path'])).size).toBe(events.length);
    expect(sink.envelopes.join('\n')).not.toContain('DEMO_CUSTOMER_DATA');
  });

  // The 404 call comes first: if it sent an event, the sink would get it before the 500 event.
  it('sends no event for an upstream 404', async () => {
    h.api.faults.set(projectPath, 404);
    await h.session.callError('info-project', { project_id: SEED.projectId });
    h.api.faults.set(environmentsPath, 500);
    await h.session.callError('list-environment', { project_id: SEED.projectId });

    expect((await sink.settledEvents(1)).map(event => event.tags?.tool)).toEqual([
      'list-environment',
    ]);
  });
});
