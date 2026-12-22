import { afterEach, describe, expect, it } from '@jest/globals';
import { ServerProcess } from './helpers/server.js';

// Nothing listens there: these tests call no tool.
const NO_API = 'http://127.0.0.1:9';

function listTools(server: ServerProcess, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(server.mcpUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'upsun-api-token': 'test-key',
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
}

let server: ServerProcess | undefined;

afterEach(async () => {
  await server?.stop();
});

describe('production logs', () => {
  // DEBUG gives several lines at shutdown.
  const start = (level = 'DEBUG') =>
    ServerProcess.start(NO_API, { NODE_ENV: 'production', LOG_LEVEL: level });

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

  it('writes no line for a request at INFO level', async () => {
    server = await start('INFO');
    const response = await listTools(server);
    expect(await response.json()).toHaveProperty('result.tools');

    await server.stop();
    const messages = server.stdoutLines.map(line => JSON.parse(line).msg);
    const started = messages.findIndex(msg => msg.includes('Configure with http'));
    expect(started).toBeGreaterThan(-1);
    expect(messages.slice(started + 1)).toEqual(['Shutting down gracefully...']);
  });

  it('exits on SIGTERM when the reader of stdout stopped first', async () => {
    server = await start();
    server.closeStdout();
    expect(await server.stop()).toBe(0);
  });
});

describe('terminal logs', () => {
  it('print the error next to its message', async () => {
    server = await ServerProcess.start(NO_API, { NODE_ENV: 'development' });
    // The MCP handler reports an error: the body lacks the `_meta` that this revision needs.
    await listTools(server, { 'mcp-protocol-version': '2026-07-28' });
    await server.stop();

    const output = server.stdoutLines.join('\n');
    expect(output).toContain('MCP handler error:');
    expect(output).toContain('Rejected inbound request');
  });
});
