import { afterEach, describe, expect, it } from '@jest/globals';
import { ServerProcess } from './helpers/server.js';

// Nothing listens there: these tests call no tool.
const NO_API = 'http://127.0.0.1:9';

describe('production logs', () => {
  let server: ServerProcess | undefined;

  afterEach(async () => {
    await server?.stop();
  });

  // DEBUG gives several lines at shutdown.
  const start = () => ServerProcess.start(NO_API, { NODE_ENV: 'production', LOG_LEVEL: 'DEBUG' });

  it('writes one JSON object per stdout line, up to the last line of the shutdown', async () => {
    server = await start();
    expect(await server.stop()).toBe(0);

    const entries = server.stdoutLines.map(line => JSON.parse(line));
    expect(entries).toContainEqual(
      expect.objectContaining({ level: 'info', msg: 'Starting Upsun MCP Server...' })
    );
    expect(entries.at(-1)).toMatchObject({
      level: 'debug',
      component: 'telemetry',
      msg: 'OpenTelemetry not initialized, nothing to shutdown',
    });
  });

  it('exits on SIGTERM when the reader of stdout stopped first', async () => {
    server = await start();
    server.closeStdout();
    expect(await server.stop()).toBe(0);
  });
});
