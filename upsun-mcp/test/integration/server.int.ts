import { generateKeyPair, SignJWT } from 'jose';
import { checkOutput } from '../../src/core/outputSchemas.js';
import { DERIVED_BAD_TOKENS, McpSession, postInitialize } from '../shared/mcp.js';
import { describeReadTools } from '../shared/readTools.js';
import type { E2eConfig } from '../e2e/helpers/config.js';
import { resolveFixture } from '../e2e/helpers/fixture.js';
import { useHarness } from './helpers/harness.js';
import { BLACKFIRE_SIGNATURE, SEED } from './helpers/mockApi.js';
import {
  BLACKFIRE_TRANSACTION,
  CONPROF_APP,
  PROFILE_GRAPH_URL,
  PROFILE_UUID,
} from './helpers/observability.js';

const h = useHarness();

describe('bearer token verification (AI-231)', () => {
  it('accepts a token signed by the JWKS key and forwards it to the API', async () => {
    expect((await postInitialize(h.server.mcpUrl, `Bearer ${h.token}`)).status).toBe(200);
    await h.session.callText('info-project', { project_id: SEED.projectId });
    expect(h.api.requests).toContainEqual(
      expect.objectContaining({
        path: `/projects/${SEED.projectId}`,
        authorization: `Bearer ${h.token}`,
      })
    );
  });

  const now = (): number => Math.floor(Date.now() / 1000);

  const badTokens: [string, () => Promise<string | undefined>][] = [
    ...DERIVED_BAD_TOKENS.map(([label, make]): [string, () => Promise<string | undefined>] => [
      label,
      async () => make(h.token),
    ]),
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
    const response = await postInitialize(
      h.server.mcpUrl,
      bad === undefined ? undefined : `Bearer ${bad}`
    );
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain(
      `resource_metadata="${h.server.url}/.well-known/oauth-protected-resource"`
    );
  });
});

describe('field names of a list', () => {
  // A wrong casing in the output schema reports each date as missing or as unknown.
  const expectSchemaCasing = (tool: string, items: unknown): void => {
    const paths = checkOutput(tool, items).map(finding => finding.path);
    expect(paths.filter(path => /created_?at/i.test(path))).toEqual([]);
  };

  const project = { project_id: SEED.projectId };
  const environment = { ...project, environment_name: SEED.environmentName };

  // The SDK converts a list and a single object with different parsers.
  it.each([
    ['list-environment', project, 'info-environment', environment],
    ['list-domain', project, 'get-domain', { ...project, domain_name: SEED.domainName }],
    ['list-backup', environment, 'get-backup', { ...environment, backup_id: SEED.backupId }],
    [
      'list-certificate',
      project,
      'get-certificate',
      { ...project, certificate_id: SEED.certificateId },
    ],
  ])('%s returns the same object as the read of one item', async (list, listArgs, get, getArgs) => {
    const items = await h.session.callJson(list, listArgs);
    expect(items).toEqual([await h.session.callJson(get, getArgs)]);
    expect(items[0]).toHaveProperty('createdAt', '2026-11-01T10:00:00.000Z');
    expectSchemaCasing(list, items);
  });

  it('list-activity keeps the exact created_at, which starts_at takes, and drops _links', async () => {
    const [activity] = await h.session.callJson('list-activity', project);
    expect(activity).toHaveProperty('created_at', '2026-11-01T10:00:00.000000+00:00');
    expect(activity).not.toHaveProperty('_links');
    expectSchemaCasing('list-activity', [activity]);
  });

  it('list-activity returns _links with full', async () => {
    const [activity] = await h.session.callJson('list-activity', { ...project, full: true });
    expect(activity).toHaveProperty('_links.self.href');
  });
});

it('answers a request body that is too large with a JSON-RPC error and no server path', async () => {
  const response = await fetch(h.server.mcpUrl, {
    method: 'POST',
    headers: { authorization: `Bearer ${h.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ padding: 'x'.repeat(200 * 1024) }),
  });

  expect(response.status).toBe(413);
  expect(await response.json()).toEqual({
    jsonrpc: '2.0',
    error: { code: -32000, message: 'request entity too large' },
    id: null,
  });
});

it('logs a malformed request body by its error type, without the body', async () => {
  const response = await fetch(h.server.mcpUrl, {
    method: 'POST',
    headers: { authorization: `Bearer ${h.token}`, 'content-type': 'application/json' },
    body: 'secret-key',
  });

  expect(response.status).toBe(400);
  expect(await h.server.logLine('HTTP 400')).toMatch(/HTTP 400: entity\.parse\.failed$/);
});

it('list-activity sends the environment, type, count and starts_at to the API', async () => {
  await h.session.callText('list-activity', {
    project_id: SEED.projectId,
    environment_name: SEED.environmentName,
    type: ['environment.push', 'environment.deploy'],
    count: 2,
    starts_at: '2026-12-08T10:00:00+00:00',
  });
  const request = h.api.requests
    .filter(
      r => r.path === `/projects/${SEED.projectId}/environments/${SEED.environmentName}/activities`
    )
    .at(-1);
  const query = new URLSearchParams(request?.query);
  expect(query.getAll('type')).toEqual(['environment.push', 'environment.deploy']);
  expect(query.get('count')).toBe('2');
  expect(query.get('starts_at')).toBe('2026-12-08T10:00:00+00:00');
});

it('create-blackfire-profile sends the signed query to the route and returns the profile', async () => {
  const env = { project_id: SEED.projectId, environment_name: SEED.environmentName };
  const text = await h.session.callText('create-blackfire-profile', {
    ...env,
    method: 'GET',
    title: 'Integration test',
    url: `${h.api.url}${SEED.blackfireTargetPath}`,
  });
  expect(JSON.parse(text)).toEqual({
    uuid: PROFILE_UUID,
    status: 'finished',
    http_status: 200,
    blackfire_url: PROFILE_GRAPH_URL,
    next: {
      tool: 'get-environment-profile',
      arguments: { ...env, uuid: PROFILE_UUID, view: 'graph' },
    },
  });
  const request = h.api.requests.filter(r => r.path === SEED.blackfireTargetPath).at(-1);
  expect(request?.method).toBe('GET');
  expect(request?.blackfireQuery).toBe(
    `${BLACKFIRE_SIGNATURE.query_string}&signature=${BLACKFIRE_SIGNATURE.signature}` +
      '&aggreg_samples=1&timespan_threshold_ratio=0.10&profile_title=' +
      '%7B%22blackfire-metadata%22%3A%7B%22title%22%3A%22Integration%20test%22%7D%7D'
  );
  expect(text).not.toContain(SEED.blackfireServerToken);
});

// A 2026-07-28 client cancels a call by closing its HTTP request. A 2025-era client sends
// notifications/cancelled in another request, which a stateless server cannot match to the call.
it('create-blackfire-profile sends no request to the route when a 2026-07-28 client cancels the call', async () => {
  h.api.signatureDelayMs = 500;
  const session = await McpSession.open(h.server.mcpUrl, h.token, {}, true);
  try {
    const controller = new AbortController();
    const call = session.rawCall(
      'create-blackfire-profile',
      {
        project_id: SEED.projectId,
        environment_name: SEED.environmentName,
        method: 'GET',
        url: `${h.api.url}${SEED.blackfireTargetPath}`,
      },
      controller.signal
    );
    const signatures = (): number =>
      h.api.requests.filter(r => r.path === '/agent-api/v1/signatures').length;
    const before = signatures();
    const targets = h.api.requests.filter(r => r.path === SEED.blackfireTargetPath).length;
    while (signatures() === before) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    controller.abort();
    await expect(call).rejects.toThrow();
    // The signature reply comes 500 ms after the request: the server must not send the profiled request then.
    await new Promise(resolve => setTimeout(resolve, 1000));
    expect(h.api.requests.filter(r => r.path === SEED.blackfireTargetPath)).toHaveLength(targets);
  } finally {
    h.api.signatureDelayMs = 0;
    await session.close();
  }
});

it('resolveFixture reads every fixture value from the tool results', async () => {
  const config = { projectId: SEED.projectId, environmentName: SEED.environmentName } as E2eConfig;
  expect(await resolveFixture(h.session, config)).toMatchObject({
    organizationId: SEED.organizationId,
    primaryRoute: SEED.primaryRoute,
    activityId: SEED.activityId,
    backupId: SEED.backupId,
    certificateId: SEED.certificateId,
    domainName: SEED.domainName,
    service: 'app',
    transaction: BLACKFIRE_TRANSACTION,
    profileUuid: PROFILE_UUID,
    profilingApp: CONPROF_APP,
    invalid: {},
  });
});

describeReadTools(() => h.session, {
  organizationId: SEED.organizationId,
  projectId: SEED.projectId,
  environmentName: SEED.environmentName,
  primaryRoute: SEED.primaryRoute,
  activityId: SEED.activityId,
  activityLog: SEED.activityLog,
  backupId: SEED.backupId,
  certificateId: SEED.certificateId,
  domainName: SEED.domainName,
  service: 'app',
  transaction: BLACKFIRE_TRANSACTION,
  profileUuid: PROFILE_UUID,
  profilingApp: CONPROF_APP,
  // A getter: the mock's port is known once beforeAll has started it.
  get blackfireTarget() {
    return `${h.api.url}${SEED.blackfireTargetPath}`;
  },
});

describe('Observability results of the mock', () => {
  const env = { project_id: SEED.projectId, environment_name: SEED.environmentName };
  const range = { ...env, from: '2026-10-26T07:33:20Z', to: '2026-10-26T09:33:20+01:00' };
  // The Unix seconds of range.from and range.to, which the API gets.
  const rangeQuery = { from: '1793000000', to: '1793003600' };
  const lastQuery = (): Record<string, string> =>
    Object.fromEntries(new URLSearchParams(h.api.requests.at(-1)?.query));
  const conprof = { ...env, app: CONPROF_APP, profile_type: 'cpu' };

  it('get-environment-observability lists the tools that the entrypoint links to', async () => {
    expect(await h.session.callJson('get-environment-observability', env)).toMatchObject({
      services: ['app'],
      available_tools: [
        'get-environment-http-breakdown',
        'get-environment-resources',
        'get-environment-server-metrics',
        'get-environment-transactions',
        'get-environment-top-spans',
        'list-continuous-profiling-apps',
      ],
    });
  });

  it('get-environment-transactions drops the links and sends the range as Unix seconds', async () => {
    expect(await h.session.callJson('get-environment-transactions', range)).toEqual({
      transactions: { data: [{ transaction: BLACKFIRE_TRANSACTION, impact: 0.42 }] },
    });
    expect(lastQuery()).toMatchObject(rangeQuery);
  });

  it('list-environment-profiles gives the Blackfire URL of each profile', async () => {
    const result = await h.session.callJson('list-environment-profiles', {
      ...env,
      transaction: BLACKFIRE_TRANSACTION,
      start_date: '2026-11-01T00:00:00Z',
    });
    expect(result).toMatchObject({
      profiles: [
        { uuid: PROFILE_UUID, blackfire_url: expect.stringContaining(PROFILE_UUID) },
        expect.objectContaining({ uuid: expect.any(String) }),
      ],
    });
  });

  it('get-environment-profile-recommendations names the profile', async () => {
    expect(await h.session.callJson('get-environment-profile-recommendations', env)).toMatchObject({
      recommendations: [{ profile_uuid: PROFILE_UUID }],
    });
  });

  it('list-continuous-profiling-apps lists the applications', async () => {
    const result = await h.session.callJson('list-continuous-profiling-apps', env);
    expect(Object.keys(result.applications)).toEqual([CONPROF_APP]);
  });

  it('list-continuous-profiling-apps sends a time range as Unix seconds', async () => {
    await h.session.callJson('list-continuous-profiling-apps', range);
    expect(lastQuery()).toMatchObject(rangeQuery);
  });

  it('get-continuous-profiling-merge returns the functions with their lines', async () => {
    expect(await h.session.callJson('get-continuous-profiling-merge', conprof)).toEqual({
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
    });
  });

  // A 401 with no challenge does not refuse the token: the client must not sign in again.
  it('list-continuous-profiling-apps gives a tool error when the API answers 401 with no challenge', async () => {
    const path = `/projects/${SEED.projectId}/environments/${SEED.environmentName}/continuous-profiling`;
    h.api.faults.set(path, 401);
    try {
      expect(await h.session.callError('list-continuous-profiling-apps', env)).toContain(
        'HTTP 401 Unauthorized'
      );
    } finally {
      h.api.faults.delete(path);
    }
  });
});
