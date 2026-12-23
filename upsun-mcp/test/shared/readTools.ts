import type { McpSession } from './mcp.js';
import { checkOutput, outputSchemaFor } from '../../src/core/outputSchemas.js';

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
  /** A service name from get-environment-observability. */
  service?: string;
  /** A transaction name from get-environment-transactions. */
  transaction?: string;
  profileUuid?: string;
  /** An application name from list-continuous-profiling-apps. */
  profilingApp?: string;
  /** A URL of a route to profile with create-blackfire-profile, behind FIXTURE_BASIC_AUTH. */
  blackfireTarget?: string;
  /** Why a value could not be read from a malformed tool result; its cases fail. */
  invalid?: Partial<Record<FixtureKey, string>>;
}

/** A fixture value that a case can need. */
export type FixtureKey =
  | 'organizationId'
  | 'primaryRoute'
  | 'activityId'
  | 'backupId'
  | 'certificateId'
  | 'domainName'
  | 'service'
  | 'transaction'
  | 'profileUuid'
  | 'profilingApp'
  | 'blackfireTarget';

// A fixture project may have none of these; a case that needs another missing value fails.
// The backup is required: `npm run test:e2e:setup` creates one for the AI-232 check of get-backup.
const OPTIONAL_KEYS: FixtureKey[] = [
  'certificateId',
  'domainName',
  'service',
  'transaction',
  'profileUuid',
  'profilingApp',
  'blackfireTarget',
];

export interface ToolCase {
  /** Test name; defaults to the tool name. */
  name?: string;
  tool: string;
  args: (f: Fixture) => Record<string, unknown>;
  needs?: FixtureKey;
  /** The case reads the Observability API, which some regions cannot serve. */
  observability?: boolean;
  /** Checks on the tool text, after the call succeeded. */
  check?: (text: string, f: Fixture) => void;
}

const env = (f: Fixture): Record<string, unknown> => ({
  project_id: f.projectId,
  environment_name: f.environmentName,
});
const lastHour = (): Record<string, unknown> => {
  const now = Date.now();
  return { from: new Date(now - 3600 * 1000).toISOString(), to: new Date(now).toISOString() };
};
const lastWeek = (): string => new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
const conprof = (f: Fixture): Record<string, unknown> => ({
  ...env(f),
  app: f.profilingApp,
  profile_type: 'cpu',
});
const json = (text: string): unknown => JSON.parse(text);

/**
 * The basic auth of the fixture environment: the mock sends it, and `npm run test:e2e:setup` sets it.
 * The API returns the password in clear text; no tool may send it to the agent.
 */
export const FIXTURE_BASIC_AUTH = { user: 'mcp-e2e', password: 'mcp-e2e-redaction-check' };
const BASIC_AUTH_HEADER = `Basic ${Buffer.from(
  `${FIXTURE_BASIC_AUTH.user}:${FIXTURE_BASIC_AUTH.password}`
).toString('base64')}`;
const hidesBasicAuth = (text: string): void => {
  expect(text).not.toContain(FIXTURE_BASIC_AUTH.password);
  // The deployed routes hold the password as a crypt hash.
  expect(text).not.toMatch(/"\$[0-9a-z]+\$/);
};
const redactsBasicAuth = (text: string): void => {
  hidesBasicAuth(text);
  expect(text).toContain(`"${FIXTURE_BASIC_AUTH.user}": "[redacted]"`);
};

/** The SDK converts each item of a list, as it does a single object: camelCase, with no HAL block. */
const itemsAreSdkModels = (text: string): void => {
  for (const item of json(text) as object[]) {
    expect(item).toHaveProperty('createdAt');
    expect(item).not.toHaveProperty('_links');
  }
};
const capabilitiesAreNames = (organization: { capabilities?: unknown }): void => {
  const { capabilities } = organization;
  expect(Array.isArray(capabilities)).toBe(true);
  for (const name of capabilities as unknown[]) {
    expect(typeof name).toBe('string');
  }
};
/** The default reply leaves out the variables, which can hold secrets. */
const hidesVariables = (text: string): void => {
  const deployment = json(text) as Record<string, Record<string, object> | undefined>;
  for (const key of ['webapps', 'workers', 'tasks', 'services']) {
    for (const entry of Object.values(deployment[key] ?? {})) {
      expect(entry).not.toHaveProperty('variables');
    }
  }
};

/**
 * One row per call of a read tool. Add a row when a tool is added or a bug is fixed;
 * the coverage test fails while a read tool has no row.
 */
const CASES: ToolCase[] = [
  {
    tool: 'list-organization',
    args: () => ({}),
    check: text => {
      const { items } = json(text) as { items: object[] };
      expect(items.length).toBeGreaterThan(0);
      items.forEach(capabilitiesAreNames);
    },
  },
  {
    tool: 'info-organization',
    args: f => ({ organization_id: f.organizationId }),
    needs: 'organizationId',
    check: text => capabilitiesAreNames(json(text) as object),
  },
  {
    tool: 'list-project',
    args: f => ({ organization_id: f.organizationId }),
    needs: 'organizationId',
  },
  { tool: 'info-project', args: f => ({ project_id: f.projectId }) },

  {
    tool: 'list-environment',
    args: f => ({ project_id: f.projectId }),
    check: text => {
      redactsBasicAuth(text);
      itemsAreSdkModels(text);
    },
  },
  { tool: 'info-environment', args: env, check: redactsBasicAuth },
  {
    tool: 'get-environment-urls',
    args: env,
    needs: 'primaryRoute',
    check: (text, f) => expect(text).toContain(f.primaryRoute),
  },
  {
    tool: 'get-environment-deployment',
    args: env,
    check: text => {
      redactsBasicAuth(text);
      hidesVariables(text);
    },
  },
  {
    name: 'get-environment-deployment with full',
    tool: 'get-environment-deployment',
    args: f => ({ ...env(f), full: true }),
    check: redactsBasicAuth,
  },

  {
    tool: 'list-route',
    args: env,
    needs: 'primaryRoute',
    check: (text, f) => {
      expect(Object.keys(json(text) as object)).toContain(f.primaryRoute);
      redactsBasicAuth(text);
    },
  },
  {
    // AI-233: route_id is optional and selects the primary route.
    name: 'get-route without route_id returns the primary route',
    tool: 'get-route',
    args: env,
    needs: 'primaryRoute',
    check: (text, f) => {
      expect(json(text)).toMatchObject({ url: f.primaryRoute, primary: true });
      redactsBasicAuth(text);
    },
  },
  {
    name: 'get-route with a route URL',
    tool: 'get-route',
    args: f => ({ ...env(f), route_id: f.primaryRoute }),
    needs: 'primaryRoute',
    check: (text, f) => expect(json(text)).toMatchObject({ url: f.primaryRoute }),
  },
  {
    tool: 'list-domain',
    args: f => ({ project_id: f.projectId }),
    check: itemsAreSdkModels,
  },
  {
    tool: 'get-domain',
    args: f => ({ project_id: f.projectId, domain_name: f.domainName }),
    needs: 'domainName',
  },

  { tool: 'list-activity', args: f => ({ project_id: f.projectId }) },
  {
    // The API leaves http_access out of the activity payload: no redaction is needed.
    name: 'list-activity of the basic auth change',
    tool: 'list-activity',
    args: f => ({ ...env(f), type: ['environment.update.http_access'], full: true }),
    check: text => {
      const activities = json(text) as { type: string }[];
      expect(activities.length).toBeGreaterThan(0);
      expect(activities.map(a => a.type)).toEqual(
        activities.map(() => 'environment.update.http_access')
      );
      hidesBasicAuth(text);
    },
  },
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

  { tool: 'list-backup', args: env, check: itemsAreSdkModels },
  {
    // AI-232: real backup IDs have no fixed length.
    tool: 'get-backup',
    args: f => ({ ...env(f), backup_id: f.backupId }),
    needs: 'backupId',
    check: (text, f) => expect(text).toContain(f.backupId),
  },
  {
    tool: 'list-certificate',
    args: f => ({ project_id: f.projectId }),
    check: itemsAreSdkModels,
  },
  {
    // AI-232: real certificate IDs have no fixed length.
    tool: 'get-certificate',
    args: f => ({ project_id: f.projectId, certificate_id: f.certificateId }),
    needs: 'certificateId',
    check: (text, f) => expect(text).toContain(f.certificateId),
  },

  {
    tool: 'get-environment-log-overview',
    args: f => ({ ...env(f), ...lastHour() }),
    observability: true,
  },
  { tool: 'query-environment-log', args: f => ({ ...env(f), ...lastHour() }), observability: true },
  {
    tool: 'get-environment-observability',
    args: env,
    observability: true,
    check: text => expect(json(text)).toHaveProperty('available_tools'),
  },
  {
    tool: 'get-environment-http-breakdown',
    args: f => ({ ...env(f), ...lastHour(), kind: 'user_agents' }),
    observability: true,
  },
  {
    name: 'get-environment-resources overview with the default types and aggs',
    tool: 'get-environment-resources',
    args: f => ({ ...env(f), ...lastHour(), view: 'overview' }),
    observability: true,
  },
  {
    name: 'get-environment-resources summary with the default types and aggs',
    tool: 'get-environment-resources',
    args: f => ({ ...env(f), ...lastHour(), view: 'summary' }),
    observability: true,
  },
  {
    tool: 'get-environment-resources',
    args: f => ({ ...env(f), ...lastHour(), view: 'service', service: f.service }),
    needs: 'service',
    observability: true,
  },
  {
    tool: 'get-environment-server-metrics',
    args: f => ({ ...env(f), ...lastHour(), view: 'global' }),
    observability: true,
  },
  {
    tool: 'get-environment-transactions',
    args: f => ({ ...env(f), ...lastHour() }),
    observability: true,
  },
  {
    tool: 'get-environment-top-spans',
    args: f => ({ ...env(f), ...lastHour(), transaction: f.transaction }),
    needs: 'transaction',
    observability: true,
  },
  {
    tool: 'list-environment-profiles',
    args: f => ({ ...env(f), transaction: f.transaction, start_date: lastWeek() }),
    needs: 'transaction',
    observability: true,
  },
  {
    // The API ignored a page size it did not read: one page held all the profiles.
    name: 'list-environment-profiles with one profile on each page',
    tool: 'list-environment-profiles',
    args: f => ({ ...env(f), items_per_page: 1 }),
    // With no profile, the page count does not show the page size.
    needs: 'profileUuid',
    observability: true,
    check: text => {
      const body = json(text) as { profiles: unknown[]; pages: number; total: number };
      expect(body.profiles.length).toBeLessThanOrEqual(1);
      expect(body.pages).toBe(body.total);
    },
  },
  {
    // The API ignored a date bound that came alone, and returned all the profiles.
    name: 'list-environment-profiles with only an end_date before every profile',
    tool: 'list-environment-profiles',
    args: f => ({ ...env(f), end_date: '2020-01-01T00:00:00Z' }),
    // With no profile, an empty result does not show that the API applied end_date.
    needs: 'profileUuid',
    observability: true,
    check: text => {
      const body = json(text) as { profiles: unknown[]; total: number };
      expect(body.profiles).toEqual([]);
      expect(body.total).toBe(0);
    },
  },
  { tool: 'get-environment-profile-recommendations', args: env, observability: true },
  {
    tool: 'get-environment-profile',
    args: f => ({ ...env(f), uuid: f.profileUuid, view: 'graph' }),
    needs: 'profileUuid',
    observability: true,
  },
  { tool: 'list-continuous-profiling-apps', args: env, observability: true },
  {
    tool: 'get-continuous-profiling-filters',
    args: conprof,
    needs: 'profilingApp',
    observability: true,
  },
  {
    tool: 'get-continuous-profiling-timeline',
    args: conprof,
    needs: 'profilingApp',
    observability: true,
  },
  {
    tool: 'get-continuous-profiling-merge',
    args: conprof,
    needs: 'profilingApp',
    observability: true,
  },
  {
    name: 'get-continuous-profiling-merge with out "dot"',
    tool: 'get-continuous-profiling-merge',
    args: f => ({ ...conprof(f), out: 'dot' }),
    needs: 'profilingApp',
    observability: true,
    check: text => expect(text).toContain('digraph'),
  },
  {
    tool: 'create-blackfire-profile',
    args: f => ({
      ...env(f),
      method: 'GET',
      title: 'Read tools case',
      url: f.blackfireTarget,
      headers: { Authorization: BASIC_AUTH_HEADER },
    }),
    needs: 'blackfireTarget',
    observability: true,
    check: (text, f) => {
      const reply = json(text);
      expect(reply).toMatchObject({
        http_status: 200,
        next: { tool: 'get-environment-profile', arguments: { ...env(f), view: 'graph' } },
      });
      // The tool returns "pending" when Blackfire needs more than its call limit; the profile still exists.
      expect(['finished', 'pending']).toContain((reply as { status: unknown }).status);
    },
  },
];

export interface ReadToolOptions {
  /** When set, the Observability cases are skipped with this reason. */
  skipObservability?: string;
  /**
   * Fail a case whose output violates the tool's output schema. Only the real API can prove
   * conformance: the mock sends the fields that the tools read, not every field of the spec.
   */
  checkOutputSchemas?: boolean;
}

/**
 * Tells whether a case must run, be skipped, or fail with the given reason. The Observability
 * skip comes first: on staging, the Observability values are invalid because their calls fail.
 */
export function caseGap(
  c: Pick<ToolCase, 'needs' | 'observability'>,
  fixture: Fixture,
  options: ReadToolOptions = {}
): { action: 'skip' | 'fail'; reason: string } | undefined {
  if (c.observability && options.skipObservability) {
    return { action: 'skip', reason: options.skipObservability };
  }
  const key = c.needs;
  if (!key) {
    return undefined;
  }
  const invalid = fixture.invalid?.[key];
  if (invalid) {
    return { action: 'fail', reason: invalid };
  }
  if (fixture[key]) {
    return undefined;
  }
  const reason = `the fixture has no ${key}`;
  if (OPTIONAL_KEYS.includes(key)) {
    return { action: 'skip', reason };
  }
  return {
    action: 'fail',
    reason: `${reason}: the tool that gives it failed, changed its output, or found none`,
  };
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
      const gap = caseGap(c, fixture, options);
      if (gap?.action === 'skip') {
        it.skip(`${name} (skipped: ${gap.reason})`, () => {});
        continue;
      }
      if (gap?.action === 'fail') {
        const { reason } = gap;
        it(name, () => {
          throw new Error(reason);
        });
        continue;
      }
      it(name, async () => {
        const args = c.args(fixture);
        const text = await session().callText(c.tool, args);
        c.check?.(text, fixture);
        // The server checks this schema in shadow only: here a violation fails the case.
        if (options.checkOutputSchemas && args.full !== true && outputSchemaFor(c.tool, args)) {
          const violations = checkOutput(c.tool, JSON.parse(text), args).filter(
            finding => finding.kind === 'violation'
          );
          expect(violations).toEqual([]);
        }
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
