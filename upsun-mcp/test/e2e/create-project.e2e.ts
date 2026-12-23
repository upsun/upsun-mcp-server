import { McpSession } from '../shared/mcp.js';
import { loadConfig, requireStagingToken } from './helpers/config.js';
import { cliAccessToken, renewCliAccessToken } from './helpers/token.js';

const config = loadConfig();
const suite = config.createProject ? describe : describe.skip;
const skipped = config.createProject ? '' : ' (skipped: MCP_E2E_CREATE_PROJECT is not set)';

suite(`create-project on ${config.mcpUrl}${skipped}`, () => {
  const title = `mcp-e2e-create-${Date.now()}`;
  let session: McpSession | undefined;
  let organizationId: string | undefined;
  let region: string;
  let renewals = 0;
  let createSent = false;

  async function createdProjects(): Promise<
    { id: string; status: string; subscriptionId: string }[]
  > {
    const found = [];
    let pageLink: string | undefined;
    do {
      const page = await session!.callJson('list-project', {
        organization_id: organizationId,
        ...(pageLink && { page_link: pageLink }),
      });
      found.push(...page.items.filter((project: { title: string }) => project.title === title));
      pageLink = page.links?.next?.href;
    } while (pageLink);
    return found;
  }

  beforeAll(async () => {
    let token = cliAccessToken(config.cli);
    session = await McpSession.open(
      config.mcpUrl,
      {
        token: async () => {
          requireStagingToken(token);
          return token;
        },
        onUnauthorized: async () => {
          token = await renewCliAccessToken(config.cli, token);
          renewals++;
        },
      },
      { 'enable-write': 'true' }
    );
    const fixture = await session.callJson('info-project', { project_id: config.projectId });
    organizationId = fixture.organization;
    region = fixture.region;
  });

  afterAll(async () => {
    const errors: unknown[] = [];
    let projects: { id: string }[] = [];
    try {
      projects = createSent ? await createdProjects() : [];
      if (createSent && projects.length === 0) {
        errors.push('list-project does not show the project');
      }
    } catch (error) {
      errors.push(error);
    }
    for (const { id } of projects) {
      await session!
        .callText('delete-project', { project_id: id })
        .catch(error => errors.push(`project ${id}: ${error}`));
    }
    await session?.close();
    if (errors.length > 0) {
      throw new Error(
        `Look for projects named ${title}, and delete them by hand. ${errors.join('; ')}`
      );
    }
  });

  // The platform revokes the token of the caller while it creates the project. The client then
  // renews its token and sends the refused call again.
  it('creates one project when the client renews its token during the creation', async () => {
    renewals = 0;
    createSent = true;
    const subscription = await session!.callJson('create-project', {
      organization_id: organizationId,
      region_host: region,
      name: title,
    });

    const deadline = Date.now() + 180_000;
    let projects = await createdProjects();
    while (renewals === 0 || !projects.some(project => project.status === 'active')) {
      if (Date.now() > deadline) {
        throw new Error(
          `No active project or no token renewal after 180 s: ${renewals} renewals, ${JSON.stringify(projects)}`
        );
      }
      await new Promise(resolve => setTimeout(resolve, 3_000));
      projects = await createdProjects();
    }

    expect(projects).toEqual([expect.objectContaining({ subscriptionId: subscription.id })]);
  }, 300_000);
});
