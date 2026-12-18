import { McpSession } from '../../shared/mcp.js';
import { MockApi } from './mockApi.js';
import { ServerProcess } from './server.js';

/** A mock API, the built server pointing at it, and an MCP session with a signed token. */
export interface Harness {
  api: MockApi;
  server: ServerProcess;
  session: McpSession;
  token: string;
}

/**
 * Registers beforeAll/afterAll hooks that start and stop a harness, and returns it.
 * Its fields are set once beforeAll has run. `env` is read in beforeAll, so it can use values that
 * an earlier beforeAll sets.
 */
export function useHarness(
  headers: Record<string, string> = {},
  env: () => Record<string, string> = () => ({})
): Harness {
  const h = { api: new MockApi() } as Harness;
  beforeAll(async () => {
    await h.api.start();
    h.server = await ServerProcess.start(h.api.url, env());
    h.token = await h.api.sign(h.server.mcpUrl);
    h.session = await McpSession.open(h.server.mcpUrl, h.token, headers);
  });
  afterAll(async () => {
    await h.session?.close();
    await h.server?.stop();
    await h.api.stop();
  });
  return h;
}
