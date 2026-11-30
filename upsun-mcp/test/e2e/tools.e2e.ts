import { loadConfig } from './helpers/config.js';
import { resolveFixture, type Fixture, type FixtureKey } from './helpers/fixture.js';
import { McpSession } from './helpers/mcp.js';
import { cliAccessToken } from './helpers/token.js';

const config = loadConfig();
const session = await McpSession.open(config.mcpUrl, cliAccessToken(config.cli));
afterAll(() => session.close());
const fixture = await resolveFixture(session, config);

interface ToolCase {
  /** Test name; defaults to the tool name. */
  name?: string;
  tool: string;
  args: (f: Fixture) => Record<string, unknown>;
  /** A fixture value the case needs; the case is skipped, with its reason, when it is missing. */
  needs?: FixtureKey;
  /** The case reads logs; MCP_E2E_SKIP_LOGS=1 skips it. */
  logs?: boolean;
  /** Checks on the tool text, after the call succeeded. */
  check?: (text: string) => void;
}

const env = (f: Fixture): Record<string, unknown> => ({
  project_id: f.projectId,
  environment_name: f.environmentName,
});
const lastHour = (): Record<string, unknown> => {
  const now = Math.floor(Date.now() / 1000);
  return { from: now - 3600, to: now };
};
const json = (text: string): unknown => JSON.parse(text);

/**
 * One row per call of a read tool. Add a row when a tool is added or a bug is fixed;
 * the coverage test below fails while a read tool has no row.
 */
const CASES: ToolCase[] = [
  { tool: 'list-organization', args: () => ({}) },
  {
    tool: 'info-organization',
    args: f => ({ organization_id: f.organizationId }),
    needs: 'organizationId',
  },
  {
    tool: 'list-project',
    args: f => ({ organization_id: f.organizationId }),
    needs: 'organizationId',
  },
  { tool: 'info-project', args: f => ({ project_id: f.projectId }) },

  { tool: 'list-environment', args: f => ({ project_id: f.projectId }) },
  { tool: 'info-environment', args: env },
  { tool: 'get-environment-urls', args: env },
  { tool: 'get-environment-deployment', args: env },

  {
    tool: 'list-route',
    args: env,
    check: text => expect(Object.keys(json(text) as object).length).toBeGreaterThan(0),
  },
  {
    // AI-233: route_id is optional and selects the primary route.
    name: 'get-route without route_id returns the primary route',
    tool: 'get-route',
    args: env,
    check: text => expect(json(text)).toMatchObject({ primary: true }),
  },
  { tool: 'list-domain', args: f => ({ project_id: f.projectId }) },
  {
    tool: 'get-domain',
    args: f => ({ project_id: f.projectId, domain_name: f.domainName }),
    needs: 'domainName',
  },

  { tool: 'list-activity', args: f => ({ project_id: f.projectId }) },
  {
    tool: 'get-activity',
    args: f => ({ project_id: f.projectId, activity_id: f.activityId }),
    needs: 'activityId',
  },
  {
    // AI-234: the log comes from the activity log stream.
    tool: 'get-activity-log',
    args: f => ({ project_id: f.projectId, activity_id: f.activityId }),
    needs: 'activityId',
    check: text => expect(text.trim().length).toBeGreaterThan(0),
  },

  { tool: 'list-backup', args: env },
  {
    // AI-232: real backup IDs have no fixed length.
    tool: 'get-backup',
    args: f => ({ ...env(f), backup_id: f.backupId }),
    needs: 'backupId',
  },
  { tool: 'list-certificate', args: f => ({ project_id: f.projectId }) },
  {
    // AI-232: real certificate IDs have no fixed length.
    tool: 'get-certificate',
    args: f => ({ project_id: f.projectId, certificate_id: f.certificateId }),
    needs: 'certificateId',
  },

  { tool: 'get-environment-log-overview', args: f => ({ ...env(f), ...lastHour() }), logs: true },
  { tool: 'query-environment-log', args: f => ({ ...env(f), ...lastHour() }), logs: true },
];

describe(`Read tools of ${config.mcpUrl} on project ${config.projectId}`, () => {
  for (const c of CASES) {
    const name = c.name ?? c.tool;
    if (c.needs && !fixture[c.needs]) {
      it.skip(`${name} (skipped: the fixture has no ${c.needs})`, () => {});
      continue;
    }
    if (c.logs && config.skipLogs) {
      it.skip(`${name} (skipped: MCP_E2E_SKIP_LOGS=1)`, () => {});
      continue;
    }
    it(name, async () => {
      const text = await session.callText(c.tool, c.args(fixture));
      c.check?.(text);
    });
  }

  it('get-route accepts a route URL from list-route (AI-233)', async () => {
    const routes = await session.callJson('list-route', env(fixture));
    const url = Object.keys(routes)[0];
    expect(await session.callJson('get-route', { ...env(fixture), route_id: url })).toMatchObject({
      url,
    });
  });

  it('every read tool of tools/list has a case', async () => {
    const covered = new Set(CASES.map(c => c.tool));
    const missing = (await session.toolNames()).filter(name => !covered.has(name));
    expect(missing).toEqual([]);
  });
});

describe('Errors', () => {
  it('an unknown project gives a tool error with the API 404', async () => {
    const text = await session.callError('info-project', { project_id: 'aaaaaaaaaaaaa' });
    expect(text).toContain('404');
  });

  it('an unknown route_id gives a tool error that points to list-route', async () => {
    const text = await session.callError('get-route', {
      ...env(fixture),
      route_id: 'https://no-such-route.invalid/',
    });
    expect(text).toContain('list-route');
  });

  it('an unknown tool gives a JSON-RPC error', async () => {
    await expect(session.rawCall('no-such-tool', {})).rejects.toThrow(/no-such-tool/);
  });
});
