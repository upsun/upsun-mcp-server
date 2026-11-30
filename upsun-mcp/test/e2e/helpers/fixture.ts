import type { E2eConfig } from './config.js';
import type { McpSession } from './mcp.js';

/** IDs read from the fixture project through the list tools, to feed the get tools. */
export interface Fixture {
  organizationId?: string;
  projectId: string;
  environmentName: string;
  activityId?: string;
  backupId?: string;
  certificateId?: string;
  domainName?: string;
}

/** A fixture value that a case can need; the case is skipped when the value is missing. */
export type FixtureKey =
  'organizationId' | 'activityId' | 'backupId' | 'certificateId' | 'domainName';

export async function resolveFixture(session: McpSession, config: E2eConfig): Promise<Fixture> {
  const { projectId, environmentName } = config;
  const env = { project_id: projectId, environment_name: environmentName };

  // A failed list call leaves its value unset: the list tool's own case reports the error,
  // and the cases that need the value are skipped with the reason.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const read = (tool: string, args: Record<string, unknown>): Promise<any> =>
    session.callJson(tool, args).catch(() => undefined);

  const [project, activities, backups, certificates, domains] = await Promise.all([
    read('info-project', { project_id: projectId }),
    read('list-activity', { project_id: projectId }),
    read('list-backup', env),
    read('list-certificate', { project_id: projectId }),
    read('list-domain', { project_id: projectId }),
  ]);

  // get-activity-log needs a log: a finished push has build output, other types can have none.
  const activity = activities?.find(
    (item: { type: string; state: string }) =>
      item.type === 'environment.push' && item.state === 'complete'
  );

  return {
    organizationId: project?.organization,
    projectId,
    environmentName,
    activityId: activity?.id,
    backupId: backups?.[0]?.id,
    certificateId: certificates?.[0]?.id,
    domainName: domains?.[0]?.name,
  };
}
