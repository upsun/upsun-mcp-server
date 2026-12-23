import { describe, it, expect, jest, beforeAll, beforeEach, afterEach } from '@jest/globals';
import {
  McpServer,
  MissingRequiredClientCapabilityError,
  UnsupportedProtocolVersionError,
} from '@modelcontextprotocol/server';
import * as Sentry from '@sentry/node';
import type { ErrorEvent } from '@sentry/node';
import request from 'supertest';
import { ResponseError } from 'upsun-sdk-node/dist/core/runtime.js';

import { GatewayServer } from '../../../src/core/gateway.js';
import { HttpTransport, isClientRejection } from '../../../src/core/transport/http.js';
import { JwtTokenVerifier, WritableMode } from '../../../src/core/authentication.js';
import { ToolWrapper } from '../../../src/core/helper.js';
import { logger } from '../../../src/core/logger.js';
import type { Logger } from '../../../src/core/logger.js';
import { createTestAuth } from '../../helpers/jwt.js';
import type { TestAuth } from '../../helpers/jwt.js';
import { REFUSED_BODIES } from '../../shared/mcp.js';

/** Adapter whose server has one tool that fails with an upstream 401. */
class StubAdapter {
  static instances: StubAdapter[] = [];
  readonly server = new McpServer({ name: 'stub', version: '1.0.0' });
  readonly client = {} as any;
  readonly useApiKey = jest.fn();
  readonly useBearerToken = jest.fn();
  readonly hasUser = false;

  constructor(public readonly mode: WritableMode) {
    StubAdapter.instances.push(this);
    this.server.registerTool(
      'fail-401',
      { description: 'Fails with an upstream 401' },
      ToolWrapper.trace('fail-401', async () => {
        throw new ResponseError(
          new globalThis.Response('{"title":"Unauthorized"}', {
            status: 401,
            headers: {
              'www-authenticate': 'Bearer error="invalid_token"',
              'content-type': 'application/problem+json',
            },
          })
        );
      })
    );
  }

  isMode(): boolean {
    return this.mode !== WritableMode.READONLY;
  }
}

// Signed in beforeAll; the cases read them lazily because describe.each runs first.
let auth: TestAuth;
let jwt: string;
let machineJwt: string;

const authCases = [
  {
    name: 'API key',
    headers: () => ({ 'upsun-api-token': 'the-key' }),
    use: 'useApiKey',
    args: () => ['the-key'],
  },
  {
    name: 'bearer',
    headers: () => ({ authorization: `Bearer ${jwt}` }),
    use: 'useBearerToken',
    args: () => [jwt, true],
  },
  {
    name: 'bearer without user',
    headers: () => ({ authorization: `Bearer ${machineJwt}` }),
    use: 'useBearerToken',
    args: () => [machineJwt, false],
  },
] as const;

const modernMeta = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
};

const toolCall = {
  legacy: {
    headers: { 'mcp-protocol-version': '2025-06-18' },
    body: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'fail-401', arguments: {} },
    },
  },
  modern: {
    headers: {
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': 'tools/call',
      'mcp-name': 'fail-401',
    },
    body: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'fail-401', arguments: {}, _meta: modernMeta },
    },
  },
};

const initialize = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '1.0.0' },
  },
};

describe('HttpTransport', () => {
  let gateway: GatewayServer<any>;
  const crashListeners = () => [
    ...process.listeners('uncaughtException'),
    ...process.listeners('unhandledRejection'),
  ];
  let listenersBefore: unknown[];

  const post = (headers: Record<string, string>, body: unknown) =>
    request(gateway.app)
      .post('/mcp')
      .set('Accept', 'application/json, text/event-stream')
      .set(headers)
      .send(body as object);

  beforeAll(async () => {
    auth = await createTestAuth();
    jwt = await auth.sign({ sub: 'user-1' });
    machineJwt = await auth.sign({ cid: 'machine', grant: 'client_credentials' });
  });

  beforeEach(() => {
    StubAdapter.instances = [];
    listenersBefore = crashListeners();
    gateway = new GatewayServer(StubAdapter as any, undefined, auth.verifier());
  });

  afterEach(() => {
    expect(crashListeners()).toEqual(listenersBefore);
  });

  describe.each(authCases)('$name requests', ({ headers, use, args }) => {
    it('should serve a legacy initialize as a JSON response', async () => {
      const res = await post(headers(), initialize);

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/^application\/json/);
      expect(res.headers['mcp-session-id']).toBeUndefined();
      expect(res.body.result.protocolVersion).toBe('2025-06-18');
      expect(StubAdapter.instances).toHaveLength(1);
      expect(StubAdapter.instances[0][use]).toHaveBeenCalledWith(...args());
    });

    it('should serve a modern server/discover', async () => {
      const res = await post(
        { ...headers(), 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'server/discover' },
        { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: modernMeta } }
      );

      expect(res.status).toBe(200);
      expect(res.body.result.supportedVersions).toContain('2026-07-28');
      expect(StubAdapter.instances[0][use]).toHaveBeenCalledWith(...args());
    });

    it.each(['legacy', 'modern'] as const)(
      'should forward an upstream 401 from a %s tool call',
      async era => {
        const res = await post({ ...headers(), ...toolCall[era].headers }, toolCall[era].body);

        expect(res.status).toBe(401);
        expect(res.headers['www-authenticate']).toBe('Bearer error="invalid_token"');
        expect(res.headers['content-type']).toBe('application/problem+json');
        expect(res.text).toBe('{"title":"Unauthorized"}');
      }
    );
  });

  // The token is checked before any MCP server instance exists or any tool runs.
  it('should refuse a bearer token with a changed payload before it builds a server', async () => {
    const [header, , signature] = jwt.split('.');
    const payload = Buffer.from(JSON.stringify({ sub: 'other-user', exp: 4102444800 })).toString(
      'base64url'
    );

    const res = await post(
      { authorization: `Bearer ${header}.${payload}.${signature}` },
      toolCall.legacy.body
    );

    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toContain('error="invalid_token"');
    expect(res.body.error_description).toBe('Invalid token signature');
    expect(StubAdapter.instances).toHaveLength(0);
  });

  it('should keep a legacy response when server cleanup fails', async () => {
    const closeSpy = jest
      .spyOn(McpServer.prototype, 'close')
      .mockRejectedValue(new Error('cleanup failed'));
    try {
      const res = await post({ 'upsun-api-token': 'the-key' }, initialize);

      expect(closeSpy).toHaveBeenCalled();
      expect(res.status).toBe(200);
      expect(res.body.result.protocolVersion).toBe('2025-06-18');
    } finally {
      closeSpy.mockRestore();
    }
  });

  it('should use a new adapter for every request', async () => {
    const headers = { 'upsun-api-token': 'the-key', 'mcp-session-id': 'stale-sess' };
    await post(headers, initialize);
    await post(headers, initialize);

    expect(StubAdapter.instances).toHaveLength(2);
    expect(StubAdapter.instances[0].server).not.toBe(StubAdapter.instances[1].server);
  });

  const eraRequests = {
    legacy: { headers: {}, body: initialize },
    modern: {
      headers: { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'server/discover' },
      body: { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: modernMeta } },
    },
  };

  describe.each(['legacy', 'modern'] as const)('%s requests', era => {
    it.each([
      [undefined, WritableMode.READONLY],
      ['false', WritableMode.READONLY],
      ['true', WritableMode.WRITABLE],
    ])('should map enable-write %s to mode %s', async (enableWrite, mode) => {
      const headers: Record<string, string> = {
        'upsun-api-token': 'the-key',
        ...eraRequests[era].headers,
      };
      if (enableWrite !== undefined) {
        headers['enable-write'] = enableWrite;
      }

      const res = await post(headers, eraRequests[era].body);

      expect(res.status).toBe(200);
      expect(StubAdapter.instances[0].mode).toBe(mode);
    });
  });

  it.each(['get', 'delete'] as const)('should answer a legacy %s with 405', async method => {
    const res = await request(gateway.app)[method]('/mcp').set('upsun-api-token', 'the-key');

    expect(res.status).toBe(405);
    expect(res.headers['allow']).toBe('POST');
    expect(res.body.error.message).toBe('Method not allowed.');
  });

  it.each([
    ...REFUSED_BODIES,
    ['malformed JSON', '{not json', 'application/json', 400, -32700] as const,
  ])('should answer %s with a JSON-RPC error', async (_, body, contentType, status, code) => {
    const res = await request(gateway.app).post('/mcp').set('content-type', contentType).send(body);

    expect(res.status).toBe(status);
    expect(res.body).toEqual({
      jsonrpc: '2.0',
      error: { code, message: expect.any(String) },
      id: null,
    });
  });

  it.each([
    [
      'an unexpected error with no detail',
      new Error('failed in /app/server/path'),
      500,
      'Internal Server Error',
    ],
    ['a client error that has no message', { status: 400 }, 400, 'Bad Request'],
    [
      'an error with a success status',
      Object.assign(new Error('failed in /app/server/path'), { status: 200 }),
      500,
      'Internal Server Error',
    ],
    [
      'an error with a status that HTTP does not have',
      Object.assign(new Error('failed in /app/server/path'), { status: 1000 }),
      500,
      'Internal Server Error',
    ],
  ])('should answer %s with the text of its status', async (_, error, status, message) => {
    const handle = jest.spyOn(HttpTransport.prototype, 'handle').mockRejectedValue(error);
    try {
      gateway = new GatewayServer(StubAdapter as any, undefined, auth.verifier());

      const res = await post({ 'upsun-api-token': 'the-key' }, initialize);

      expect(res.status).toBe(status);
      expect(res.body.error).toEqual({ code: -32000, message });
    } finally {
      handle.mockRestore();
    }
  });

  it('should require authentication', async () => {
    const res = await post({}, initialize);

    expect(res.status).toBe(401);
    expect(StubAdapter.instances).toHaveLength(0);
  });

  it('should return 500 if the auth middleware did not run', async () => {
    const httpTransport = new HttpTransport(gateway);
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as any;

    await httpTransport.handle({ method: 'POST', headers: {}, body: {} } as any, res);

    expect(res.status).toHaveBeenCalledWith(500);
  });

  it('should throw if bearer auth did not set hasUser', () => {
    const httpTransport = new HttpTransport(gateway);
    const createServer = (httpTransport as any).createServer.bind(httpTransport);

    expect(() =>
      createServer({
        authInfo: { token: jwt, clientId: 'user-1', scopes: [], authType: 'bearer' },
        requestInfo: { headers: new Headers() },
      })
    ).toThrow('Bearer auth did not set hasUser');
    expect(StubAdapter.instances[0].useBearerToken).not.toHaveBeenCalled();
  });
});

describe('GatewayServer default verifier', () => {
  // The audience check must use the resource that the protected resource metadata publishes.
  it('checks the audience against the published protected resource', async () => {
    const fromConfig = jest.spyOn(JwtTokenVerifier, 'fromConfig');
    try {
      const { app } = new GatewayServer(StubAdapter as any);
      const res = await request(app).get('/.well-known/oauth-protected-resource/mcp');

      expect(res.status).toBe(200);
      expect(res.body.resource).toMatch(/\/mcp$/);
      expect(fromConfig).toHaveBeenCalledWith(res.body.resource);
    } finally {
      fromConfig.mockRestore();
    }
  });
});

// The MCP handler reports client rejections and server faults through one callback; only faults go to Sentry.
describe('isClientRejection', () => {
  it('matches an unsupported protocol version', () => {
    const error = new UnsupportedProtocolVersionError({
      supported: ['2026-07-28'],
      requested: '1999-01-01',
    });
    expect(isClientRejection(error)).toBe(true);
  });

  it('matches a missing client capability', () => {
    const error = new MissingRequiredClientCapabilityError({
      requiredCapabilities: { sampling: {} },
    });
    expect(isClientRejection(error)).toBe(true);
  });

  it.each([
    'Rejected inbound request (h1): bad header',
    'Rejected 2025-era request on a modern-only endpoint (c2): no session',
    'Unsupported Media Type: Content-Type must be application/json',
  ])('matches the SDK rejection "%s"', message => {
    expect(isClientRejection(new Error(message))).toBe(true);
  });

  it('does not match a server fault', () => {
    expect(isClientRejection(new Error('Authentication middleware did not run'))).toBe(false);
  });
});

/** Adapter whose bearer setup fails, so that building the MCP server throws. */
class FaultyAdapter extends StubAdapter {
  override readonly useBearerToken = jest.fn(() => {
    throw new Error('adapter fault');
  });
}

class ScopeFaultAdapter extends StubAdapter {
  constructor(mode: WritableMode) {
    super(mode);
    (this.server as any).resolveScopeChallenge = () => {
      throw new Error('scope fault');
    };
  }
}

describe('HttpTransport Sentry reports', () => {
  const events: ErrorEvent[] = [];
  let gateway: GatewayServer<any>;

  beforeAll(async () => {
    auth = await createTestAuth();
    jwt = await auth.sign({ sub: 'user-1' });
    // No default integrations: they would add process handlers to the Jest worker.
    Sentry.init({
      dsn: 'https://public@o1.ingest.sentry.io/1',
      defaultIntegrations: false,
      // A dropped event would make a client report, that Sentry sends over the network.
      sendClientReports: false,
      beforeSend: event => {
        events.push(event);
        return null;
      },
    });
  });

  afterAll(async () => {
    await Sentry.close(100);
  });

  beforeEach(() => {
    events.length = 0;
    gateway = new GatewayServer(FaultyAdapter as any, undefined, auth.verifier());
  });

  const post = (headers: Record<string, string>, body: unknown) =>
    request(gateway.app)
      .post('/mcp')
      .set('Accept', 'application/json, text/event-stream')
      .set({ authorization: `Bearer ${jwt}`, ...headers })
      .send(body as object);

  // The MCP SDK answers 500 itself and reports the fault to the createMcpHandler onerror.
  it('reports a server fault on a modern request', async () => {
    const res = await post(toolCall.modern.headers, toolCall.modern.body);

    expect(res.status).toBe(500);
    await Sentry.flush(1000);
    expect(events.map(event => event.tags?.component)).toEqual(['mcp-handler']);
  });

  // The legacy transport answers 500 itself and passes the fault to server.onerror.
  it('reports a transport fault on a legacy request', async () => {
    gateway = new GatewayServer(ScopeFaultAdapter as any, undefined, auth.verifier());
    const res = await post({}, initialize);

    expect(res.status).toBe(500);
    await Sentry.flush(1000);
    expect(events.map(event => event.exception?.values?.at(-1)?.value)).toEqual(['scope fault']);
  });

  // The legacy transport passes this client fault to server.onerror too, with a 406 response.
  it('reports no event for a client fault on a legacy request', async () => {
    gateway = new GatewayServer(StubAdapter as any, undefined, auth.verifier());
    const res = await post({ accept: 'application/json' }, initialize);

    expect(res.status).toBe(406);
    await Sentry.flush(1000);
    expect(events).toEqual([]);
  });

  it('reports and logs an unexpected error of the HTTP layer', async () => {
    const logError = jest.spyOn(Object.getPrototypeOf(logger) as Logger, 'error');
    const handle = jest
      .spyOn(HttpTransport.prototype, 'handle')
      .mockRejectedValue(new Error('http fault'));
    try {
      gateway = new GatewayServer(StubAdapter as any, undefined, auth.verifier());
      const res = await post({}, initialize);

      expect(res.status).toBe(500);
      await Sentry.flush(1000);
      expect(events.map(event => event.tags?.component)).toEqual(['http']);
      expect(logError).toHaveBeenCalledWith(
        'HTTP 500:',
        expect.objectContaining({ message: 'http fault' })
      );
    } finally {
      logError.mockRestore();
      handle.mockRestore();
    }
  });

  // The legacy path throws out of the fetch handler, to the toNodeHandler onerror.
  it('reports a server fault on a legacy request', async () => {
    const res = await post({}, initialize);

    expect(res.status).toBe(500);
    await Sentry.flush(1000);
    expect(events.map(event => event.tags?.component)).toEqual(['mcp-handler']);
  });
});
