import { generateKeyPair, SignJWT } from 'jose';
import { useHarness } from './helpers/harness.js';
import { SEED } from './helpers/mockApi.js';
import { BLACKFIRE_TRANSACTION, CONPROF_APP, PROFILE_UUID } from './helpers/observability.js';

const h = useHarness();

const env = { project_id: SEED.projectId, environment_name: SEED.environmentName };
const range = { ...env, from: '2026-10-26T07:33:20Z', to: '2026-10-26T09:33:20+01:00' };
// The Unix seconds of range.from and range.to, which the API gets.
const rangeQuery = { from: '1793000000', to: '1793003600' };
const conprof = { ...env, app: CONPROF_APP, profile_type: 'cpu' };
const json = (text: string): unknown => JSON.parse(text);
const lastQuery = (): Record<string, string> =>
  Object.fromEntries(new URLSearchParams(h.api.requests.at(-1)?.query));

function postInitialize(authorization?: string): Promise<globalThis.Response> {
  return fetch(h.server.mcpUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(authorization ? { authorization } : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'upsun-mcp-integration', version: '1.0.0' },
      },
    }),
  });
}

describe('bearer token verification (AI-231)', () => {
  it('accepts a token signed by the JWKS key and forwards it to the API', async () => {
    expect((await postInitialize(`Bearer ${h.token}`)).status).toBe(200);
    await h.session.callText('info-project', { project_id: SEED.projectId });
    expect(h.api.requests).toContainEqual(
      expect.objectContaining({
        path: `/projects/${SEED.projectId}`,
        authorization: `Bearer ${h.token}`,
      })
    );
  });

  const b64 = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = (): number => Math.floor(Date.now() / 1000);

  const badTokens: [string, () => Promise<string | undefined>][] = [
    ['no Authorization header', async () => undefined],
    ['a token that is not a JWT', async () => 'not-a-jwt'],
    [
      'an unsigned token (alg none)',
      async () => `${b64({ alg: 'none', typ: 'JWT' })}.${h.token.split('.')[1]}.`,
    ],
    [
      'a tampered signature',
      async () => {
        const [header, payload, signature] = h.token.split('.');
        return `${header}.${payload}.${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
      },
    ],
    [
      'a key that is not in the JWKS',
      async () => {
        const { privateKey } = await generateKeyPair('ES256');
        return new SignJWT({ iss: h.api.issuer, aud: h.server.mcpUrl, exp: now() + 300 })
          .setProtectedHeader({ alg: 'ES256', kid: 'mock-key' })
          .sign(privateKey);
      },
    ],
    ['another issuer', () => h.api.sign(h.server.mcpUrl, { iss: 'https://auth.invalid' })],
    ['another audience', () => h.api.sign('https://other.invalid/mcp')],
    ['an expired token', () => h.api.sign(h.server.mcpUrl, { iat: now() - 600, exp: now() - 300 })],
  ];

  it.each(badTokens)('refuses %s with 401 and the resource metadata URL', async (_, make) => {
    const bad = await make();
    const response = await postInitialize(bad === undefined ? undefined : `Bearer ${bad}`);
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain(
      `resource_metadata="${h.server.url}/.well-known/oauth-protected-resource"`
    );
  });
});

interface ToolCase {
  name?: string;
  tool: string;
  args: Record<string, unknown>;
  check?: (text: string) => void;
}

// One row per read tool call, in the shape of the e2e suite's CASES.
const CASES: ToolCase[] = [
  { tool: 'list-organization', args: {} },
  { tool: 'info-organization', args: { organization_id: SEED.organizationId } },
  { tool: 'list-project', args: { organization_id: SEED.organizationId } },
  { tool: 'info-project', args: { project_id: SEED.projectId } },
  { tool: 'list-environment', args: { project_id: SEED.projectId } },
  { tool: 'info-environment', args: env },
  {
    tool: 'get-environment-urls',
    args: env,
    check: text => expect(text).toContain(SEED.primaryRoute),
  },
  { tool: 'get-environment-deployment', args: env },
  {
    tool: 'list-route',
    args: env,
    check: text => expect(Object.keys(json(text) as object)).toContain(SEED.primaryRoute),
  },
  {
    // AI-233: route_id is optional and selects the primary route.
    name: 'get-route without route_id returns the primary route',
    tool: 'get-route',
    args: env,
    check: text => expect(json(text)).toMatchObject({ url: SEED.primaryRoute, primary: true }),
  },
  {
    name: 'get-route with a route URL',
    tool: 'get-route',
    args: { ...env, route_id: SEED.primaryRoute },
    check: text => expect(json(text)).toMatchObject({ url: SEED.primaryRoute }),
  },
  { tool: 'list-domain', args: { project_id: SEED.projectId } },
  { tool: 'get-domain', args: { project_id: SEED.projectId, domain_name: SEED.domainName } },
  { tool: 'list-activity', args: { project_id: SEED.projectId } },
  {
    name: 'list-activity of one environment with filters and paging',
    tool: 'list-activity',
    args: {
      ...env,
      type: ['environment.push', 'environment.deploy'],
      count: 2,
      starts_at: '2026-12-08T10:00:00+00:00',
    },
    check: () => {
      const request = h.api.requests
        .filter(
          r =>
            r.path === `/projects/${SEED.projectId}/environments/${SEED.environmentName}/activities`
        )
        .at(-1);
      const query = new URLSearchParams(request?.query);
      expect(query.getAll('type')).toEqual(['environment.push', 'environment.deploy']);
      expect(query.get('count')).toBe('2');
      expect(query.get('starts_at')).toBe('2026-12-08T10:00:00+00:00');
    },
  },
  { tool: 'get-activity', args: { project_id: SEED.projectId, activity_id: SEED.activityId } },
  {
    // AI-234: the log comes from the activity log stream.
    tool: 'get-activity-log',
    args: { project_id: SEED.projectId, activity_id: SEED.activityId },
    check: text => expect(text).toContain(SEED.activityLog),
  },
  { tool: 'list-backup', args: env },
  {
    // AI-232: real backup IDs are 26 characters.
    tool: 'get-backup',
    args: { ...env, backup_id: SEED.backupId },
    check: text => expect(text).toContain(SEED.backupId),
  },
  { tool: 'list-certificate', args: { project_id: SEED.projectId } },
  {
    // AI-232: real certificate IDs are 64 characters.
    tool: 'get-certificate',
    args: { project_id: SEED.projectId, certificate_id: SEED.certificateId },
    check: text => expect(text).toContain(SEED.certificateId),
  },
  {
    tool: 'get-environment-observability',
    args: env,
    check: text =>
      expect(json(text)).toMatchObject({
        services: ['app'],
        available_tools: [
          'get-environment-http-breakdown',
          'get-environment-resources',
          'get-environment-server-metrics',
          'get-environment-transactions',
          'get-environment-top-spans',
          'list-continuous-profiling-apps',
        ],
      }),
  },
  { tool: 'get-environment-http-breakdown', args: { ...range, kind: 'user_agents' } },
  { tool: 'get-environment-resources', args: { ...range, view: 'service', service: 'app' } },
  // The mock answers 404 when keys is missing, as the API requires it.
  { tool: 'get-environment-server-metrics', args: { ...range, view: 'global' } },
  {
    tool: 'get-environment-transactions',
    args: range,
    check: text => {
      expect(json(text)).toEqual({
        transactions: { data: [{ transaction: BLACKFIRE_TRANSACTION, impact: 0.42 }] },
      });
      expect(lastQuery()).toMatchObject(rangeQuery);
    },
  },
  { tool: 'get-environment-top-spans', args: { ...range, transaction: BLACKFIRE_TRANSACTION } },
  {
    tool: 'list-environment-profiles',
    args: { ...env, transaction: BLACKFIRE_TRANSACTION, start_date: '2026-11-01T00:00:00Z' },
    check: text =>
      expect(json(text)).toMatchObject({
        profiles: [{ uuid: PROFILE_UUID, blackfire_url: expect.stringContaining(PROFILE_UUID) }],
      }),
  },
  {
    tool: 'get-environment-profile-recommendations',
    args: env,
    check: text =>
      expect(json(text)).toMatchObject({ recommendations: [{ profile_uuid: PROFILE_UUID }] }),
  },
  { tool: 'get-environment-profile', args: { ...env, uuid: PROFILE_UUID, view: 'graph' } },
  {
    tool: 'list-continuous-profiling-apps',
    args: env,
    check: text => expect(Object.keys((json(text) as any).applications)).toEqual([CONPROF_APP]),
  },
  {
    name: 'list-continuous-profiling-apps with a time range',
    tool: 'list-continuous-profiling-apps',
    args: range,
    check: () => expect(lastQuery()).toMatchObject(rangeQuery),
  },
  { tool: 'get-continuous-profiling-filters', args: conprof },
  { tool: 'get-continuous-profiling-timeline', args: conprof },
  {
    tool: 'get-continuous-profiling-merge',
    args: conprof,
    check: text =>
      expect(json(text)).toEqual({
        units: 'nanoseconds',
        total: 100,
        coverage: 1,
        functions: [
          {
            name: 'App\\Kernel::handle',
            filename: '/app/src/Kernel.php',
            self: 90,
            total: 90,
            lines: [{ line: 42, self: 90 }],
          },
        ],
      }),
  },
  {
    name: 'get-continuous-profiling-merge with out "dot"',
    tool: 'get-continuous-profiling-merge',
    args: { ...conprof, out: 'dot' },
    check: text => expect(text).toContain('digraph'),
  },
];

// Covered in logs.int.ts.
const LOG_TOOLS = ['get-environment-log-overview', 'query-environment-log'];

describe('read tools against the mock API', () => {
  it.each(CASES.map(c => [c.name ?? c.tool, c] as const))('%s', async (_, c) => {
    const text = await h.session.callText(c.tool, c.args);
    c.check?.(text);
  });

  it('every read tool of tools/list has a case', async () => {
    const covered = new Set([...CASES.map(c => c.tool), ...LOG_TOOLS]);
    const missing = (await h.session.toolNames()).filter(name => !covered.has(name));
    expect(missing).toEqual([]);
  });
});

describe('errors', () => {
  it('an unknown project gives a tool error with the API 404', async () => {
    expect(await h.session.callError('info-project', { project_id: 'aaaaaaaaaaaaa' })).toContain(
      '404'
    );
  });

  it('an unknown route_id gives a tool error that points to list-route', async () => {
    const text = await h.session.callError('get-route', {
      ...env,
      route_id: 'https://no-such-route.invalid/',
    });
    expect(text).toContain('list-route');
  });
});
