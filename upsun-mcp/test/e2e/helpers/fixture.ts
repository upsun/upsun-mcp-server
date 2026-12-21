import type { McpSession } from '../../shared/mcp.js';
import type { Fixture, FixtureKey } from '../../shared/readTools.js';
import type { E2eConfig } from './config.js';

type Invalid = Partial<Record<FixtureKey, string>>;

/**
 * Reads `field` of the first item of a list, or the first item itself when `field` is unset. An
 * empty list gives undefined; another shape records why in `invalid`, so that its cases fail.
 */
function firstField(
  list: unknown,
  field: string | undefined,
  key: FixtureKey,
  invalid: Invalid
): string | undefined {
  if (Array.isArray(list) && list.length === 0) {
    return undefined;
  }
  const first: unknown = Array.isArray(list) ? list[0] : undefined;
  const value =
    field === undefined
      ? first
      : typeof first === 'object' && first
        ? (first as Record<string, unknown>)[field]
        : undefined;
  if (typeof value === 'string' && value !== '') {
    return value;
  }
  invalid[key] = Array.isArray(list)
    ? `the first item of the list has no ${field ?? 'name'}`
    : 'the result holds no list';
  return undefined;
}

/** Reads the first key of a map, with the same rules as firstField. */
function firstKey(map: unknown, key: FixtureKey, invalid: Invalid): string | undefined {
  if (typeof map !== 'object' || map === null || Array.isArray(map)) {
    invalid[key] = 'the result holds no map';
    return undefined;
  }
  return Object.keys(map)[0];
}

/** The tool that gives each fixture value. */
const TOOL_OF_KEY: [string, FixtureKey][] = [
  ['info-project', 'organizationId'],
  ['list-route', 'primaryRoute'],
  ['list-route', 'blackfireTarget'],
  ['list-activity', 'activityId'],
  ['list-backup', 'backupId'],
  ['list-certificate', 'certificateId'],
  ['list-domain', 'domainName'],
  ['get-environment-observability', 'service'],
  ['get-environment-transactions', 'transaction'],
  ['list-environment-profiles', 'profileUuid'],
  ['list-continuous-profiling-apps', 'profilingApp'],
];

/** Reads the IDs of the fixture project through the list tools. */
export async function resolveFixture(session: McpSession, config: E2eConfig): Promise<Fixture> {
  const { projectId, environmentName } = config;
  const env = { project_id: projectId, environment_name: environmentName };

  // A failed call gives undefined, so the file still loads: the tool's own case reports the
  // error, and the values that it gives are recorded as invalid, so their cases fail.
  const failed = new Set<string>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const read = (tool: string, args: Record<string, unknown>): Promise<any> =>
    session.callJson(tool, args).catch(() => {
      failed.add(tool);
      return undefined;
    });

  const now = Math.floor(Date.now() / 1000);
  const lastDay = {
    ...env,
    from: new Date((now - 24 * 3600) * 1000).toISOString(),
    to: new Date(now * 1000).toISOString(),
  };

  const [
    project,
    routes,
    activities,
    backups,
    certificates,
    domains,
    observability,
    transactions,
    profilingApps,
  ] = await Promise.all([
    read('info-project', { project_id: projectId }),
    read('list-route', env),
    read('list-activity', { ...env, type: ['environment.push'] }),
    read('list-backup', env),
    read('list-certificate', { project_id: projectId }),
    read('list-domain', { project_id: projectId }),
    read('get-environment-observability', env),
    read('get-environment-transactions', lastDay),
    read('list-continuous-profiling-apps', env),
  ]);
  const invalid: Invalid = {};
  const transaction = firstField(
    transactions?.transactions?.data,
    'transaction',
    'transaction',
    invalid
  );
  const profiles = transaction
    ? await read('list-environment-profiles', {
        ...env,
        transaction,
        start_date: new Date((now - 7 * 24 * 3600) * 1000).toISOString(),
      })
    : undefined;

  // get-activity-log needs a log: a finished push has build output, other types can have none.
  const activity = activities?.find(
    (item: { type: string; state: string }) =>
      item.type === 'environment.push' && item.state === 'complete'
  );
  const primaryRoute = Object.entries(routes ?? {}).find(
    ([, route]) => (route as { primary?: boolean }).primary
  )?.[0];

  const backupId = firstField(backups, 'id', 'backupId', invalid);
  const certificateId = firstField(certificates, 'id', 'certificateId', invalid);
  const domainName = firstField(domains, 'name', 'domainName', invalid);
  const service = firstField(observability?.services, undefined, 'service', invalid);
  const profileUuid = transaction
    ? firstField(profiles?.profiles, 'uuid', 'profileUuid', invalid)
    : undefined;
  const profilingApp = firstKey(profilingApps?.applications, 'profilingApp', invalid);
  for (const [tool, key] of TOOL_OF_KEY) {
    if (failed.has(tool)) {
      invalid[key] = `${tool} failed`;
    }
  }
  // The profile is read from the transaction, so it cannot be read when the transaction is invalid.
  if (invalid.transaction) {
    invalid.profileUuid = `no transaction to list the profiles of: ${invalid.transaction}`;
  }

  return {
    organizationId: project?.organization,
    projectId,
    environmentName,
    primaryRoute,
    blackfireTarget: primaryRoute,
    activityId: activity?.id,
    backupId,
    certificateId,
    domainName,
    service,
    transaction,
    profileUuid,
    profilingApp,
    invalid,
  };
}
