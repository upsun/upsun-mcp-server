import { McpSession } from '../shared/mcp.js';
import { describeReadTools } from '../shared/readTools.js';
import { loadConfig } from './helpers/config.js';
import { resolveFixture } from './helpers/fixture.js';
import { cliAccessToken } from './helpers/token.js';

const config = loadConfig();
const session = await McpSession.open(config.mcpUrl, cliAccessToken(config.cli));
afterAll(() => session.close());
const fixture = await resolveFixture(session, config);

describe(`${config.mcpUrl} on project ${config.projectId}`, () => {
  describeReadTools(() => session, fixture, {
    skipObservability: config.skipObservability ? 'MCP_E2E_SKIP_OBSERVABILITY=1' : undefined,
    checkOutputSchemas: config.checkOutputSchemas,
  });
});
