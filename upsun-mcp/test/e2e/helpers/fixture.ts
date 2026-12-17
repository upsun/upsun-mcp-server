import type { McpSession } from '../../shared/mcp.js';
import type { Fixture, FixtureKey } from '../../shared/readTools.js';
import type { E2eConfig } from './config.js';

/**
 * Reads `field` of the first item of a list tool result. An empty list gives undefined; another
 * shape records why in `invalid`, so that the cases that need it fail.
 */
function firstField(
  list: unknown,
  field: string,
  key: FixtureKey,
  invalid: Partial<Record<FixtureKey, string>>
): string | undefined {
  if (Array.isArray(list) && list.length === 0) {
    return undefined;
  }
  const first: unknown = Array.isArray(list) ? list[0] : undefined;
  const value =
    typeof first === 'object' && first ? (first as Record<string, unknown>)[field] : undefined;
  if (typeof value === 'string' && value !== '') {
    return value;
  }
  invalid[key] = Array.isArray(list)
    ? `the first item of the list has no ${field}`
    : 'the list tool did not return a list';
  return undefined;
}

/** The tool that gives each fixture value. */
const TOOL_OF_KEY: [string, FixtureKey][] = [
  ['info-project', 'organizationId'],
  ['list-route', 'primaryRoute'],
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
  const transaction: string | undefined = transactions?.transactions?.data?.[0]?.transaction;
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

  const invalid: Partial<Record<FixtureKey, string>> = {};
  const backupId = firstField(backups, 'id', 'backupId', invalid);
  const certificateId = firstField(certificates, 'id', 'certificateId', invalid);
  const domainName = firstField(domains, 'name', 'domainName', invalid);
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
    activityId: activity?.id,
    backupId,
    certificateId,
    domainName,
    service: observability?.services?.[0],
    transaction,
    profileUuid: profiles?.profiles?.[0]?.uuid,
    profilingApp: Object.keys(profilingApps?.applications ?? {})[0],
    invalid,
  };
}
