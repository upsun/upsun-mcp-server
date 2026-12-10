import type { McpSession } from '../../shared/mcp.js';
import type { Fixture } from '../../shared/readTools.js';
import type { E2eConfig } from './config.js';

/** Reads the IDs of the fixture project through the list tools. */
export async function resolveFixture(session: McpSession, config: E2eConfig): Promise<Fixture> {
  const { projectId, environmentName } = config;
  const env = { project_id: projectId, environment_name: environmentName };

  // A failed list call leaves its value unset, so the file still loads: the list tool's own case
  // reports the error, and describeReadTools fails or skips the cases that need the value.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const read = (tool: string, args: Record<string, unknown>): Promise<any> =>
    session.callJson(tool, args).catch(() => undefined);

  const [project, routes, activities, backups, certificates, domains] = await Promise.all([
    read('info-project', { project_id: projectId }),
    read('list-route', env),
    read('list-activity', { ...env, type: ['environment.push'] }),
    read('list-backup', env),
    read('list-certificate', { project_id: projectId }),
    read('list-domain', { project_id: projectId }),
  ]);

  // get-activity-log needs a log: a finished push has build output, other types can have none.
  const activity = activities?.find(
    (item: { type: string; state: string }) =>
      item.type === 'environment.push' && item.state === 'complete'
  );
  const primaryRoute = Object.entries(routes ?? {}).find(
    ([, route]) => (route as { primary?: boolean }).primary
  )?.[0];

  return {
    organizationId: project?.organization,
    projectId,
    environmentName,
    primaryRoute,
    activityId: activity?.id,
    backupId: backups?.[0]?.id,
    certificateId: certificates?.[0]?.id,
    domainName: domains?.[0]?.name,
  };
}
