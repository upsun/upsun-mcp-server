import type { McpSession } from './mcp.js';

/** IDs that feed the read tools: seed data of the mock, or values read from a fixture project. */
export interface Fixture {
  organizationId?: string;
  projectId: string;
  environmentName: string;
  primaryRoute?: string;
  activityId?: string;
  /** Text that the activity log must contain; unknown on a deployed server. */
  activityLog?: string;
  backupId?: string;
  certificateId?: string;
  domainName?: string;
}

/** A fixture value that a case can need. */
export type FixtureKey =
  'organizationId' | 'primaryRoute' | 'activityId' | 'backupId' | 'certificateId' | 'domainName';

// A fixture project may have none of these; a case that needs another missing value fails.
const OPTIONAL_KEYS: FixtureKey[] = ['backupId', 'certificateId', 'domainName'];

interface ToolCase {
  /** Test name; defaults to the tool name. */
  name?: string;
  tool: string;
  args: (f: Fixture) => Record<string, unknown>;
  needs?: FixtureKey;
  /** The case reads environment logs, which some targets cannot serve. */
  logs?: boolean;
  /** Checks on the tool text, after the call succeeded. */
  check?: (text: string, f: Fixture) => void;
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
 * the coverage test fails while a read tool has no row.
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
  {
    tool: 'get-environment-urls',
    args: env,
    needs: 'primaryRoute',
    check: (text, f) => expect(text).toContain(f.primaryRoute),
  },
  { tool: 'get-environment-deployment', args: env },

  {
    tool: 'list-route',
    args: env,
    needs: 'primaryRoute',
    check: (text, f) => expect(Object.keys(json(text) as object)).toContain(f.primaryRoute),
  },
  {
    // AI-233: route_id is optional and selects the primary route.
    name: 'get-route without route_id returns the primary route',
    tool: 'get-route',
    args: env,
    needs: 'primaryRoute',
    check: (text, f) => expect(json(text)).toMatchObject({ url: f.primaryRoute, primary: true }),
  },
  {
    name: 'get-route with a route URL',
    tool: 'get-route',
    args: f => ({ ...env(f), route_id: f.primaryRoute }),
    needs: 'primaryRoute',
    check: (text, f) => expect(json(text)).toMatchObject({ url: f.primaryRoute }),
  },
  { tool: 'list-domain', args: f => ({ project_id: f.projectId }) },
  {
    tool: 'get-domain',
    args: f => ({ project_id: f.projectId, domain_name: f.domainName }),
    needs: 'domainName',
  },

  { tool: 'list-activity', args: f => ({ project_id: f.projectId }) },
  {
    name: 'list-activity of one environment with a type filter and a count',
    tool: 'list-activity',
    args: f => ({ ...env(f), type: ['environment.push'], count: 2 }),
    check: text => {
      const activities = json(text) as { type: string }[];
      expect(activities.length).toBeLessThanOrEqual(2);
      expect(activities.map(a => a.type)).toEqual(activities.map(() => 'environment.push'));
    },
  },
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
    check: (text, f) => {
      expect(text.trim()).not.toBe('');
      if (f.activityLog) {
        expect(text).toContain(f.activityLog);
      }
    },
  },

  { tool: 'list-backup', args: env },
  {
    // AI-232: real backup IDs have no fixed length.
    tool: 'get-backup',
    args: f => ({ ...env(f), backup_id: f.backupId }),
    needs: 'backupId',
    check: (text, f) => expect(text).toContain(f.backupId),
  },
  { tool: 'list-certificate', args: f => ({ project_id: f.projectId }) },
  {
    // AI-232: real certificate IDs have no fixed length.
    tool: 'get-certificate',
    args: f => ({ project_id: f.projectId, certificate_id: f.certificateId }),
    needs: 'certificateId',
    check: (text, f) => expect(text).toContain(f.certificateId),
  },

  { tool: 'get-environment-log-overview', args: f => ({ ...env(f), ...lastHour() }), logs: true },
  { tool: 'query-environment-log', args: f => ({ ...env(f), ...lastHour() }), logs: true },
];

export interface ReadToolOptions {
  /** When set, the log cases are skipped with this reason. */
  skipLogs?: string;
}

/**
 * Registers one test per row of CASES, the coverage test and the error tests.
 * `session` is a getter because a suite can open its session in `beforeAll`.
 */
export function describeReadTools(
  session: () => McpSession,
  fixture: Fixture,
  options: ReadToolOptions = {}
): void {
  describe('read tools', () => {
    for (const c of CASES) {
      const name = c.name ?? c.tool;
      if (c.needs && !fixture[c.needs]) {
        const reason = `the fixture has no ${c.needs}`;
        if (OPTIONAL_KEYS.includes(c.needs)) {
          it.skip(`${name} (skipped: ${reason})`, () => {});
        } else {
          it(name, () => {
            throw new Error(
              `${reason}: the tool that gives it failed, changed its output, or found none`
            );
          });
        }
        continue;
      }
      if (c.logs && options.skipLogs) {
        it.skip(`${name} (skipped: ${options.skipLogs})`, () => {});
        continue;
      }
      it(name, async () => {
        const text = await session().callText(c.tool, c.args(fixture));
        c.check?.(text, fixture);
      });
    }

    it('every read tool of tools/list has a case', async () => {
      const covered = new Set(CASES.map(c => c.tool));
      const missing = (await session().toolNames()).filter(name => !covered.has(name));
      expect(missing).toEqual([]);
    });
  });

  describe('errors', () => {
    it('an unknown project gives a tool error with the API 404', async () => {
      const text = await session().callError('info-project', { project_id: 'aaaaaaaaaaaaa' });
      expect(text).toContain('404');
    });

    it('an unknown route_id gives a tool error that points to list-route', async () => {
      const text = await session().callError('get-route', {
        ...env(fixture),
        route_id: 'https://no-such-route.invalid/',
      });
      expect(text).toContain('list-route');
    });

    it('an unknown tool gives a JSON-RPC error', async () => {
      await expect(session().rawCall('no-such-tool', {})).rejects.toThrow(/no-such-tool/);
    });
  });
}
