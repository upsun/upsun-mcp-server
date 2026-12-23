import { useHarness } from './helpers/harness.js';
import { McpSession } from '../shared/mcp.js';
import { BLACKFIRE_SIGNATURE, SEED, type ApiRequest } from './helpers/mockApi.js';

const h = useHarness({ 'enable-write': 'true' });

const P = SEED.projectId;
const env = { project_id: P, environment_name: SEED.environmentName };
const e = `/projects/${P}/environments/${SEED.environmentName}`;
const child = `/projects/${P}/environments/${SEED.childEnvironmentName}`;

interface WriteCase {
  name?: string;
  tool: string;
  args: Record<string, unknown>;
  /** The API requests that the call must send, in order (method, path, and body fields if any). */
  sends: Partial<ApiRequest>[];
}

// One row per write tool. Each request path is in the public OpenAPI spec.
const CASES: WriteCase[] = [
  {
    tool: 'create-project',
    args: { organization_id: SEED.organizationId, name: 'New', region_host: 'eu-5.platform.sh' },
    sends: [
      {
        method: 'POST',
        path: `/organizations/${SEED.organizationId}/subscriptions`,
        body: { project_region: 'eu-5.platform.sh', project_title: 'New', default_branch: 'main' },
      },
    ],
  },
  {
    name: 'restore-backup without code, into the same environment',
    tool: 'restore-backup',
    args: { ...env, backup_id: SEED.backupId, no_code: true },
    sends: [
      {
        method: 'POST',
        path: `${e}/backups/${SEED.backupId}/restore`,
        body: { restore_code: false, restore_resources: true },
      },
    ],
  },
  {
    tool: 'delete-project',
    args: { project_id: P },
    sends: [
      { method: 'GET', path: `/projects/${P}` },
      {
        method: 'DELETE',
        path: `/organizations/${SEED.organizationId}/subscriptions/${SEED.subscriptionId}`,
      },
    ],
  },
  { tool: 'activate-environment', args: env, sends: [{ method: 'POST', path: `${e}/activate` }] },
  {
    tool: 'deactivate-environment',
    args: { project_id: P, environment_name: SEED.childEnvironmentName },
    sends: [
      { method: 'GET', path: child },
      { method: 'POST', path: `${child}/deactivate` },
    ],
  },
  { tool: 'delete-environment', args: env, sends: [{ method: 'DELETE', path: e }] },
  { tool: 'merge-environment', args: env, sends: [{ method: 'POST', path: `${e}/merge` }] },
  { tool: 'pause-environment', args: env, sends: [{ method: 'POST', path: `${e}/pause` }] },
  { tool: 'redeploy-environment', args: env, sends: [{ method: 'POST', path: `${e}/redeploy` }] },
  { tool: 'resume-environment', args: env, sends: [{ method: 'POST', path: `${e}/resume` }] },
  {
    tool: 'create-backup',
    args: env,
    sends: [{ method: 'POST', path: `${e}/backup`, body: { safe: true } }],
  },
  {
    tool: 'delete-backup',
    args: { ...env, backup_id: SEED.backupId },
    sends: [{ method: 'DELETE', path: `${e}/backups/${SEED.backupId}` }],
  },
  {
    tool: 'restore-backup',
    args: { ...env, backup_id: SEED.backupId, target_environment_name: 'restored' },
    sends: [
      {
        method: 'POST',
        path: `${e}/backups/${SEED.backupId}/restore`,
        body: {
          environment_name: 'restored',
          restore_code: true,
          restore_resources: true,
          resources: { init: 'backup' },
        },
      },
    ],
  },
  {
    tool: 'add-certificate',
    args: { project_id: P, certificate: 'CERT', key: 'KEY', chain: ['CA1', 'CA2'] },
    sends: [
      {
        method: 'POST',
        path: `/projects/${P}/certificates`,
        body: { certificate: 'CERT', key: 'KEY', chain: ['CA1', 'CA2'] },
      },
    ],
  },
  {
    name: 'add-certificate without a chain',
    tool: 'add-certificate',
    args: { project_id: P, certificate: 'CERT', key: 'KEY' },
    sends: [
      {
        method: 'POST',
        path: `/projects/${P}/certificates`,
        body: { certificate: 'CERT', key: 'KEY' },
      },
    ],
  },
  {
    tool: 'delete-certificate',
    args: { project_id: P, certificate_id: SEED.certificateId },
    sends: [{ method: 'DELETE', path: `/projects/${P}/certificates/${SEED.certificateId}` }],
  },
  {
    tool: 'add-domain',
    args: { project_id: P, domain_name: 'new.example.com' },
    sends: [{ method: 'POST', path: `/projects/${P}/domains`, body: { name: 'new.example.com' } }],
  },
  {
    tool: 'update-domain',
    args: { project_id: P, domain_name: SEED.domainName, is_default: true },
    sends: [
      {
        method: 'PATCH',
        path: `/projects/${P}/domains/${SEED.domainName}`,
        body: { is_default: true },
      },
    ],
  },
  {
    tool: 'delete-domain',
    args: { project_id: P, domain_name: SEED.domainName },
    sends: [{ method: 'DELETE', path: `/projects/${P}/domains/${SEED.domainName}` }],
  },
  {
    tool: 'create-organization',
    args: { organization_name: 'new-org' },
    sends: [{ method: 'POST', path: '/organizations', body: { label: 'new-org' } }],
  },
  {
    tool: 'delete-organization',
    args: { organization_id: SEED.organizationId },
    sends: [{ method: 'DELETE', path: `/organizations/${SEED.organizationId}` }],
  },
  {
    tool: 'add-sshkey',
    args: { user_id: SEED.userId, ssh_key: 'ssh-ed25519 AAAA test', label: 'k' },
    sends: [
      {
        method: 'POST',
        path: `/users/${SEED.userId}/ssh-keys`,
        body: { value: 'ssh-ed25519 AAAA test', label: 'k' },
      },
    ],
  },
  {
    tool: 'delete-sshkey',
    args: { user_id: SEED.userId, key_id: String(SEED.sshKeyId) },
    sends: [{ method: 'DELETE', path: `/users/${SEED.userId}/ssh-keys/${SEED.sshKeyId}` }],
  },
  {
    tool: 'create-blackfire-profile-unsafe',
    args: {
      ...env,
      method: 'POST',
      title: 'Integration test',
      body: '{"name":"profiled"}',
      content_type: 'application/json',
      // The mock's URL is known once the harness has started.
      get url() {
        return `${h.api.url}${SEED.blackfireTargetPath}`;
      },
    },
    sends: [
      { method: 'GET', path: `${e}/deployments/current` },
      { method: 'GET', path: `/projects/${P}/integrations` },
      { method: 'GET', path: `/projects/${P}/integrations/${SEED.blackfireIntegrationId}` },
      {
        method: 'POST',
        path: '/agent-api/v1/signatures',
        query: '?qty=1&intention=cli-server&no_signature_forwarding=0&expires=120',
      },
      {
        method: 'POST',
        path: SEED.blackfireTargetPath,
        body: { name: 'profiled' },
        blackfireQuery:
          `${BLACKFIRE_SIGNATURE.query_string}&signature=${BLACKFIRE_SIGNATURE.signature}` +
          '&aggreg_samples=1&timespan_threshold_ratio=0.10&profile_title=' +
          '%7B%22blackfire-metadata%22%3A%7B%22title%22%3A%22Integration%20test%22%7D%7D',
      },
      { method: 'GET', path: `${e}/observability/profiles/${BLACKFIRE_SIGNATURE.uuid}/profile` },
    ],
  },
  {
    tool: 'cancel-activity',
    args: { project_id: P, activity_id: SEED.activityId },
    sends: [{ method: 'POST', path: `/projects/${P}/activities/${SEED.activityId}/cancel` }],
  },
];

describe('write tools with enable-write', () => {
  for (const c of CASES) {
    const name = c.name ?? c.tool;
    it(name, async () => {
      const before = h.api.requests.length;
      await h.session.callText(c.tool, c.args);
      expect(h.api.requests.slice(before)).toEqual(
        c.sends.map(({ body, ...req }) =>
          expect.objectContaining({
            ...req,
            ...(body ? { body: expect.objectContaining(body) } : {}),
          })
        )
      );
    });
  }

  it('deactivate-environment refuses the default environment and sends no write request', async () => {
    const before = h.api.requests.length;
    const error = await h.session.callError('deactivate-environment', env);
    expect(error).toContain('main is the default environment of the project');
    expect(h.api.requests.slice(before)).toEqual([
      expect.objectContaining({ method: 'GET', path: e }),
    ]);
  });

  it('list-project finds a new project by its subscription when create-project returns no project ID', async () => {
    const created = await h.session.callJson('create-project', {
      organization_id: SEED.organizationId,
      name: 'New',
    });
    expect(created).toMatchObject({ id: SEED.subscriptionId, status: 'requested' });
    expect(created).not.toHaveProperty('projectId');

    const { items } = await h.session.callJson('list-project', {
      organization_id: SEED.organizationId,
    });
    expect(items).toContainEqual(expect.objectContaining({ id: P, subscriptionId: created.id }));
  });

  it('every write tool of tools/list has a case', async () => {
    const readOnly = new Set(await readOnlyTools());
    const covered = new Set(CASES.map(c => c.tool));
    const missing = (await h.session.toolNames()).filter(n => !readOnly.has(n) && !covered.has(n));
    expect(missing).toEqual([]);
  });
});

/** The tools listed without enable-write. */
async function readOnlyTools(): Promise<string[]> {
  const readOnly = await McpSession.open(h.server.mcpUrl, h.token);
  try {
    return await readOnly.toolNames();
  } finally {
    await readOnly.close();
  }
}

describe('without enable-write', () => {
  it('lists no write tool', async () => {
    const names = await readOnlyTools();
    expect(names).toEqual(expect.arrayContaining(['info-project']));
    expect(names.filter(n => CASES.some(c => c.tool === n))).toEqual([]);
  });
});
