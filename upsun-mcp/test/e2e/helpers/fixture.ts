import type { E2eConfig } from './config.js';
import type { McpSession } from './mcp.js';

/** IDs read from the fixture project through the list tools, to feed the get tools. */
export interface Fixture {
  organizationId: string;
  projectId: string;
  environmentName: string;
  activityId: string;
  backupId?: string;
  certificateId?: string;
  domainName?: string;
}

export async function resolveFixture(session: McpSession, config: E2eConfig): Promise<Fixture> {
  const { projectId, environmentName } = config;

  const project = await session.callJson('info-project', { project_id: projectId });
  const activities: { id: string; state: string }[] = await session.callJson('list-activity', {
    project_id: projectId,
  });
  const backups: { id: string }[] = await session.callJson('list-backup', {
    project_id: projectId,
    environment_name: environmentName,
  });
  const certificates: { id: string }[] = await session.callJson('list-certificate', {
    project_id: projectId,
  });
  const domains: { name: string }[] = await session.callJson('list-domain', {
    project_id: projectId,
  });

  // get-activity-log reads the log of a finished activity.
  const activity = activities.find(item => item.state === 'complete');
  if (!activity) {
    throw new Error(`Fixture project ${projectId} has no complete activity`);
  }

  return {
    organizationId: project.organization,
    projectId,
    environmentName,
    activityId: activity.id,
    backupId: backups[0]?.id,
    certificateId: certificates[0]?.id,
    domainName: domains[0]?.name,
  };
}
