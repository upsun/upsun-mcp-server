import { generateKeyPair, SignJWT } from 'jose';
import { DERIVED_BAD_TOKENS, postInitialize } from '../shared/mcp.js';
import { describeReadTools } from '../shared/readTools.js';
import { useHarness } from './helpers/harness.js';
import { SEED } from './helpers/mockApi.js';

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
});
