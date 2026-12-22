import {
  describe,
  expect,
  it,
  jest,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from '@jest/globals';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { Configuration } from 'upsun-sdk-node';
import type { McpAdapter } from '../../src/core/adapter.js';
import { ClientError } from '../../src/core/errorReporting.js';
import { TEST_TLS_CERT, TEST_TLS_KEY } from '../helpers/tls.js';
import { BASE_PATH, parsedText } from '../helpers/tool-registry.js';

const logCalls: unknown[][] = [];
const record =
  (level: string) =>
  (...args: unknown[]): void => {
    logCalls.push([level, ...args]);
  };
const mockLogger = {
  debug: jest.fn(record('debug')),
  info: jest.fn(record('info')),
  warn: jest.fn(record('warn')),
  error: jest.fn(record('error')),
};
jest.unstable_mockModule('../../src/core/logger.js', () => ({
  createLogger: jest.fn(() => mockLogger),
}));
const spanAttributes: [string, unknown][] = [];
jest.unstable_mockModule('../../src/core/telemetry.js', () => ({
  withSpan: (_tracer: string, _name: string, fn: () => unknown) => fn(),
  withSpanAsync: (_tracer: string, _name: string, fn: () => unknown) => fn(),
  addSpanAttribute: (key: string, value: unknown) => spanAttributes.push([key, value]),
  addSpanEvent: () => {},
}));

process.env.SKIP_DOTENV_LOAD = 'true';
const { registerBlackfireProfile, buildBlackfireQuery, timing } =
  await import('../../src/command/blackfireProfile.js');
const { blackfireConfig } = await import('../../src/core/config.js');
const { targetDeps } = await import('../../src/core/targetAddress.js');

const P = 'abcdefghij234';
const ENV = 'main';
const HOST = 'app.example.test';
const INTEGRATION_ID = 'bfintegration1';
const SERVER_UUID = 'c0ffee00-1111-4222-8333-444455556666';
const SERVER_TOKEN = 'secret-server-token-0123456789abcdef';
const SIG_UUID = '0b8e7d2c-5f4a-4c3b-9a1e-6d2f8c7b4a10';
const GRAPH_URL = `https://app.blackfire.test/envs/env1/profiles/${SIG_UUID}/graph`;
const BLACKFIRE_HOST = 'blackfire.test';
const SIGNATURE_PATH =
  '/agent-api/v1/signatures?qty=1&intention=cli-server&no_signature_forwarding=0&expires=120';

const signature = {
  uuid: SIG_UUID,
  signature: 'c2lnbmF0dXJl',
  query_string: `expires=1793000120&userId=u1&agentIds=a1&collabToken=t1&profileSlot=${SIG_UUID}`,
  options: { aggreg_samples: 1, timespan_threshold_ratio: 0.1 },
  // Signature links are not read: `profile` is a JSON API URL.
  _links: { profile: { href: `https://blackfire.test/api/v1/profiles/${SIG_UUID}` } },
  expires: 1793000120,
};

const sendJson = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** A reply that never comes: it fails when the request signal aborts. */
const hangUntilAborted = (init?: RequestInit): Promise<Response> =>
  new Promise((_, reject) =>
    init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason))
  );

const finished = (): Response =>
  json({ profile: { status_name: 'finished', _links: { graph_url: { href: GRAPH_URL } } } });

interface TargetRequest {
  method?: string;
  url?: string;
  headers: IncomingMessage['headers'];
  body: string;
}

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

const profiled: Handler = (_req, res) => {
  res.writeHead(200, { 'X-Blackfire-Response': 'continue=false&first_sample=true' });
  res.end('page body');
};

/** The caller or the app can fix these errors, so they do not go to Sentry. */
async function rejectsWithClientError(
  call: Promise<unknown>,
  expected: string | Error
): Promise<void> {
  const error = await call.catch(e => e as Error);
  expect(error).toBeInstanceOf(ClientError);
  if (expected instanceof Error) {
    expect((error as Error).message).toBe(expected.message);
  } else {
    expect((error as Error).message).toContain(expected);
  }
}

describe('Blackfire profile Command Module', () => {
  let target: Server;
  let port: number;
  let handler: Handler;
  let targetRequests: TargetRequest[];
  let blackfire: Server;
  let blackfirePort: number;
  let signatureHandler: Handler;
  let signatureRequests: TargetRequest[];
  let callbacks: Record<
    string,
    (input: Record<string, unknown>, ctx?: { mcpReq: { signal: AbortSignal } }) => Promise<any>
  >;
  let configs: Record<string, any>;
  let sdkFetch: jest.Mock<(input: string, init?: RequestInit) => Promise<Response>>;
  let profileReplies: ((init?: RequestInit) => Response | Promise<Response>)[];
  let integrationsList: unknown;
  let integration: unknown;
  let routes: Record<string, unknown>;
  let sleep: jest.Mock<(ms: number) => Promise<void>>;
  /** The fake clock of `timing.now`: each fake sleep moves it on. */
  let clock: number;
  const originalLookup = targetDeps.lookup;
  const originalSleep = timing.sleep;
  const originalNow = timing.now;
  const originalTimeout = timing.callTimeoutMs;

  beforeAll(async () => {
    target = createServer((req, res) => {
      let body = '';
      req.on('data', chunk => (body += chunk));
      req.on('end', () => {
        targetRequests.push({ method: req.method, url: req.url, headers: req.headers, body });
        handler(req, res);
      });
    });
    await new Promise<void>(resolve => target.listen(0, '127.0.0.1', resolve));
    port = (target.address() as AddressInfo).port;
    blackfire = createServer((req, res) => {
      signatureRequests.push({ method: req.method, url: req.url, headers: req.headers, body: '' });
      signatureHandler(req, res);
    });
    await new Promise<void>(resolve => blackfire.listen(0, '127.0.0.1', resolve));
    blackfirePort = (blackfire.address() as AddressInfo).port;
  });

  afterAll(async () => {
    for (const server of [target, blackfire]) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  });

  function register(mode = true): void {
    callbacks = {};
    configs = {};
    const apiConfig = new Configuration({ basePath: BASE_PATH, fetchApi: sdkFetch as any });
    const adapter = {
      client: {
        apiConfig,
        environments: { getDeployment: jest.fn(async () => ({ routes })) },
      },
      server: {
        registerTool: jest.fn((name: string, config: any, callback: any) => {
          configs[name] = config;
          callbacks[name] = callback;
        }),
      },
      isMode: () => mode,
    } as unknown as McpAdapter;
    registerBlackfireProfile(adapter);
  }

  beforeEach(() => {
    logCalls.length = 0;
    spanAttributes.length = 0;
    targetRequests = [];
    handler = profiled;
    (blackfireConfig as any).allowInsecureTargets = true;
    (blackfireConfig as any).baseUrl = `http://${BLACKFIRE_HOST}:${blackfirePort}`;
    signatureRequests = [];
    signatureHandler = (_req, res) => sendJson(res, 201, { signatures: [signature] });
    routes = {
      [`http://${HOST}:${port}/`]: { type: 'upstream', primary: true },
      'not a url': { type: 'redirect' },
    };
    integrationsList = [
      { id: 'github1', type: 'github' },
      { id: INTEGRATION_ID, type: 'blackfire' },
    ];
    integration = {
      id: INTEGRATION_ID,
      type: 'blackfire',
      environments_credentials: {
        [ENV]: { server_uuid: SERVER_UUID, server_token: SERVER_TOKEN },
      },
    };
    profileReplies = [finished];

    sdkFetch = jest.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      if (path === `/projects/${P}/integrations`) {
        return json(integrationsList);
      }
      if (path === `/projects/${P}/integrations/${INTEGRATION_ID}`) {
        return json(integration);
      }
      if (
        path === `/projects/${P}/environments/${ENV}/observability/profiles/${SIG_UUID}/profile`
      ) {
        const reply = profileReplies.length > 1 ? profileReplies.shift()! : profileReplies[0];
        return reply(init);
      }
      return json({ message: 'Not Found' }, 404);
    });
    targetDeps.lookup = jest.fn(async () => [{ address: '127.0.0.1', family: 4 }]);
    clock = 0;
    timing.now = () => clock;
    sleep = jest.fn(async (ms: number) => {
      clock += ms;
    });
    timing.sleep = sleep;
    timing.callTimeoutMs = originalTimeout;

    register();
  });

  afterEach(() => {
    targetDeps.lookup = originalLookup;
    timing.now = originalNow;
    timing.sleep = originalSleep;
    timing.callTimeoutMs = originalTimeout;
    jest.restoreAllMocks();
  });

  const origin = (): string => `http://${HOST}:${port}`;
  const url = (path = '/page?x=1'): string => `${origin()}${path}`;
  const call = (tool: string, args: Record<string, unknown> = {}, signal?: AbortSignal) =>
    callbacks[tool](
      { project_id: P, environment_name: ENV, url: url(), method: 'GET', ...args },
      signal && { mcpReq: { signal } }
    );
  const safe = (args: Record<string, unknown> = {}, signal?: AbortSignal) =>
    call('create-blackfire-profile', args, signal);
  const unsafe = (args: Record<string, unknown> = {}, signal?: AbortSignal) =>
    call('create-blackfire-profile-unsafe', { method: 'POST', ...args }, signal);

  describe('registration', () => {
    it('registers both tools in write mode, with their annotations and no full argument', () => {
      expect(Object.keys(callbacks)).toEqual([
        'create-blackfire-profile',
        'create-blackfire-profile-unsafe',
      ]);
      expect(configs['create-blackfire-profile'].annotations).toEqual({ readOnlyHint: true });
      expect(configs['create-blackfire-profile-unsafe'].annotations).toEqual({
        readOnlyHint: false,
      });
      for (const config of Object.values(configs)) {
        expect(config.inputSchema.full).toBeUndefined();
        expect(config.description).toContain('PHP apps: every HTTP request can be profiled');
        expect(config.description).toContain(
          'only Django, Flask, FastAPI, Pyramid and Odoo apps are instrumented automatically'
        );
        expect(config.description).toContain('plain WSGI or Starlette apps are not');
        expect(config.description).toContain('daily profile quota of the environment owner');
      }
      expect(configs['create-blackfire-profile-unsafe'].inputSchema.body).toBeDefined();
      expect(configs['create-blackfire-profile-unsafe'].inputSchema.content_type).toBeDefined();
    });

    it('registers only the safe tool in read-only mode', () => {
      register(false);
      expect(Object.keys(callbacks)).toEqual(['create-blackfire-profile']);
    });
  });

  describe('buildBlackfireQuery', () => {
    it('adds the signature, the options with a 2-decimal ratio, and the title as metadata', () => {
      expect(buildBlackfireQuery(signature, 'Home page & co')).toBe(
        `${signature.query_string}&signature=c2lnbmF0dXJl&aggreg_samples=1` +
          '&timespan_threshold_ratio=0.10&profile_title=' +
          '%7B%22blackfire-metadata%22%3A%7B%22title%22%3A%22Home%20page%20%26%20co%22%7D%7D'
      );
    });

    // Blackfire reads a raw title that parses as metadata JSON as metadata, not as a title.
    it('keeps a title that looks like metadata JSON a plain title', () => {
      const title = '{"blackfire-metadata":{"key-page-id":"x"}}';
      const query = buildBlackfireQuery({ ...signature, options: undefined }, title);
      const sent = new URLSearchParams(query).get('profile_title');
      expect(JSON.parse(sent!)).toEqual({ 'blackfire-metadata': { title } });
    });

    it('works without options nor title', () => {
      expect(buildBlackfireQuery({ ...signature, options: undefined })).toBe(
        `${signature.query_string}&signature=c2lnbmF0dXJl`
      );
    });
  });

  describe('success', () => {
    it('profiles a host that a wildcard route serves', async () => {
      routes = { [`http://*.example.test:${port}/`]: { type: 'upstream' } };
      expect(parsedText(await safe())).toMatchObject({ status: 'finished' });
      expect(targetRequests).toHaveLength(1);
    });

    // Without Node's fallback to the other family, a first IPv6 answer that cannot connect fails.
    it('falls back to the next checked address when the first one refuses the connection', async () => {
      targetDeps.lookup = jest.fn(async () => [
        { address: '::1', family: 6 },
        { address: '127.0.0.1', family: 4 },
      ]);
      expect(parsedText(await safe())).toMatchObject({ status: 'finished' });
      expect(targetRequests).toHaveLength(1);
    });

    it('profiles a GET request on the checked address and returns the finished profile', async () => {
      const result = parsedText(await safe({ title: 'Home page' }));

      expect(result).toEqual({
        uuid: SIG_UUID,
        status: 'finished',
        http_status: 200,
        blackfire_url: GRAPH_URL,
        next: {
          tool: 'get-environment-profile',
          arguments: { project_id: P, environment_name: ENV, uuid: SIG_UUID, view: 'graph' },
        },
      });

      // The host is not in the real DNS: the request reached the stubbed, checked address.
      expect(targetDeps.lookup).toHaveBeenCalledWith(HOST);
      expect(targetRequests).toHaveLength(1);
      const [request] = targetRequests;
      expect(request.method).toBe('GET');
      expect(request.url).toBe('/page?x=1');
      expect(request.headers.host).toBe(`${HOST}:${port}`);
      expect(request.headers['x-blackfire-query']).toBe(
        buildBlackfireQuery(signature, 'Home page')
      );
      expect(request.headers.cookie).toMatch(/^__blackfire=NO_CACHE\d+$/);
      expect(request.headers['cache-control']).toBe('max-age=0');
      expect(request.headers['if-modified-since']).toBe('');
      expect(request.headers['if-none-match']).toBe('');
      expect(request.headers['content-length']).toBeUndefined();

      // The Blackfire host is not in the real DNS either: the signature request is pinned too.
      expect(targetDeps.lookup).toHaveBeenCalledWith(BLACKFIRE_HOST);
      expect(signatureRequests).toHaveLength(1);
      const [signatureRequest] = signatureRequests;
      expect(signatureRequest.method).toBe('POST');
      expect(signatureRequest.url).toBe(SIGNATURE_PATH);
      expect(signatureRequest.headers.host).toBe(`${BLACKFIRE_HOST}:${blackfirePort}`);
      expect(signatureRequest.headers.authorization).toBe(
        `Basic ${Buffer.from(`${SERVER_UUID}:${SERVER_TOKEN}`).toString('base64')}`
      );
    });

    it('accepts a method in any case, HEAD, and extra headers', async () => {
      const result = parsedText(
        await safe({ method: 'head', headers: { 'Accept-Language': 'fr' } })
      );
      expect(result.status).toBe('finished');
      expect(targetRequests[0].method).toBe('HEAD');
      expect(targetRequests[0].headers['accept-language']).toBe('fr');
    });

    it('returns the HTTP status of a profiled error page', async () => {
      handler = (_req, res) => {
        res.writeHead(500, { 'X-Blackfire-Response': 'continue=false' });
        res.end();
      };
      expect(parsedText(await safe()).http_status).toBe(500);
    });

    it('cuts a body that never ends at the time limit', async () => {
      timing.callTimeoutMs = 100;
      let closed!: Promise<void>;
      handler = (_req, res) => {
        closed = new Promise(resolve => res.on('close', () => resolve()));
        res.writeHead(200, { 'X-Blackfire-Response': 'continue=false' });
        res.write('first chunk');
        // Never ends.
      };
      expect(parsedText(await safe()).http_status).toBe(200);
      await closed;
    });

    it('sends the body, Content-Type and Content-Length of the unsafe tool', async () => {
      const result = parsedText(
        await unsafe({
          method: 'put',
          body: '{"name":"é"}',
          content_type: 'application/json',
          headers: { 'content-type': 'text/plain' },
        })
      );
      expect(result.status).toBe('finished');
      const [request] = targetRequests;
      expect(request.method).toBe('PUT');
      expect(request.body).toBe('{"name":"é"}');
      expect(request.headers['content-type']).toBe('application/json');
      expect(request.headers['content-length']).toBe(String(Buffer.byteLength('{"name":"é"}')));
    });

    it('sends an empty body with Content-Length 0 when the unsafe tool has no body', async () => {
      await unsafe({ method: 'DELETE', headers: { 'Content-Type': 'text/plain' } });
      expect(targetRequests[0].method).toBe('DELETE');
      expect(targetRequests[0].headers['content-length']).toBe('0');
      expect(targetRequests[0].headers['content-type']).toBe('text/plain');
    });

    it('reads an _embedded integrations list and the base_url of the integration', async () => {
      integrationsList = {
        _embedded: { integrations: [{ id: INTEGRATION_ID, type: 'blackfire' }] },
      };
      integration = {
        ...(integration as object),
        base_url: `http://eu.blackfire.test:${blackfirePort}/`,
      };
      await safe();
      expect(signatureRequests).toHaveLength(1);
      expect(signatureRequests[0].url).toBe(SIGNATURE_PATH);
      expect(signatureRequests[0].headers.host).toBe(`eu.blackfire.test:${blackfirePort}`);
    });

    it('a signature reply of exactly 64 KiB is read', async () => {
      const body = JSON.stringify({ signatures: [signature] });
      signatureHandler = (_req, res) => {
        res.writeHead(201);
        res.end(body + ' '.repeat(64 * 1024 - Buffer.byteLength(body)));
      };
      expect(parsedText(await safe()).status).toBe('finished');
    });

    // Production accepts https only: the TLS server name must stay the URL host, not the IP.
    it('profiles over https, with the URL host as TLS server name for both requests', async () => {
      const serverNames: Record<string, string | false> = {};
      const listen = async (name: string, onRequest: Handler): Promise<https.Server> => {
        const server = https.createServer({ key: TEST_TLS_KEY, cert: TEST_TLS_CERT }, onRequest);
        server.on('secureConnection', socket => (serverNames[name] = socket.servername));
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        return server;
      };
      const portOf = (server: https.Server): number => (server.address() as AddressInfo).port;
      const secureTarget = await listen('target', profiled);
      const secureBlackfire = await listen('blackfire', (_req, res) =>
        sendJson(res, 201, { signatures: [signature] })
      );
      const request = https.request;
      // Trusts the test certificate; every other option is the one of the code under test.
      jest
        .spyOn(https, 'request')
        .mockImplementation(((options: https.RequestOptions, callback: never) =>
          request({ ...options, ca: TEST_TLS_CERT }, callback)) as never);
      try {
        const targetUrl = `https://${HOST}:${portOf(secureTarget)}/page`;
        routes = { [`https://${HOST}:${portOf(secureTarget)}/`]: {} };
        integration = {
          ...(integration as object),
          base_url: `https://${BLACKFIRE_HOST}:${portOf(secureBlackfire)}`,
        };
        const result = parsedText(await safe({ url: targetUrl }));
        expect(result.status).toBe('finished');
        expect(result.http_status).toBe(200);
        expect(serverNames).toEqual({ target: HOST, blackfire: BLACKFIRE_HOST });
      } finally {
        for (const server of [secureTarget, secureBlackfire]) {
          server.closeAllConnections();
          await new Promise(resolve => server.close(resolve));
        }
      }
    });

    it('never returns nor logs the credentials', async () => {
      const result = await safe();
      const output = JSON.stringify(result) + JSON.stringify(logCalls);
      expect(logCalls.length).toBeGreaterThan(0);
      expect(output).not.toContain(SERVER_TOKEN);
      expect(output).not.toContain(SERVER_UUID);
    });

    // The url and the body are the caller's data: a login form or a token in the query string.
    it('records neither the url nor the body in the trace span', async () => {
      const secretUrl = url('/login?token=caller-token');
      await unsafe({ url: secretUrl, body: 'password=caller-password' });
      expect(spanAttributes).toContainEqual(['tool.name', 'create-blackfire-profile-unsafe']);
      const recorded = JSON.stringify(spanAttributes);
      expect(recorded).not.toContain('caller-token');
      expect(recorded).not.toContain('caller-password');
    });
  });

  describe('poll', () => {
    it('retries on 404, empty and in_progress, then returns finished', async () => {
      profileReplies = [
        () => json({ message: 'Not Found' }, 404),
        () => json({ profile: { status_name: 'empty' } }),
        () => json({ profile: { status_name: 'in_progress' } }),
        finished,
      ];
      expect(parsedText(await safe()).status).toBe('finished');
      expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([500, 1000, 1500, 2000]);
    });

    it('returns no blackfire_url when the finished profile has no graph link', async () => {
      profileReplies = [() => json({ profile: { status_name: 'finished', _links: {} } })];
      const result = parsedText(await safe());
      expect(result.status).toBe('finished');
      expect(result).not.toHaveProperty('blackfire_url');
    });

    // The waits 0.5 s, 1 s ... 6 s add up to 39 s; a wait of 6.5 s more passes 45 s.
    it('returns pending with the uuid when the next wait passes the time limit of the call', async () => {
      profileReplies = [() => json({ profile: { status_name: 'in_progress' } })];
      const result = parsedText(await safe());
      expect(result.status).toBe('pending');
      expect(result.uuid).toBe(SIG_UUID);
      // The graph URL comes from a finished profile only.
      expect(result).not.toHaveProperty('blackfire_url');
      expect(sleep).toHaveBeenCalledTimes(12);
      expect(sleep.mock.calls.at(-1)).toEqual([6000]);
      expect(clock).toBe(39_000);
    });

    it('counts the time of the profiled request in the time limit of the call', async () => {
      profileReplies = [() => json({ profile: { status_name: 'in_progress' } })];
      handler = (req, res) => {
        clock += 44_000;
        profiled(req, res);
      };
      expect(parsedText(await safe()).status).toBe('pending');
      expect(sleep.mock.calls).toEqual([[500]]);
    });

    it('returns pending when a poll request does not answer before the time limit', async () => {
      timing.callTimeoutMs = 600;
      profileReplies = [init => hangUntilAborted(init)];
      expect(parsedText(await safe()).status).toBe('pending');
      expect(sleep.mock.calls).toEqual([[500]]);
    });

    it('stops a poll request when the client cancels the call', async () => {
      const controller = new AbortController();
      profileReplies = [
        init => {
          const reply = hangUntilAborted(init);
          controller.abort();
          return reply;
        },
      ];
      await expect(safe({}, controller.signal)).rejects.toThrow('The call was cancelled.');
    });

    it('stops at the next poll when the client cancels the call', async () => {
      const controller = new AbortController();
      profileReplies = [
        () => {
          controller.abort();
          return json({ profile: { status_name: 'in_progress' } });
        },
      ];
      await expect(safe({}, controller.signal)).rejects.toThrow('The call was cancelled.');
      const polls = sdkFetch.mock.calls.filter(([u]) => u.includes('/observability/'));
      expect(polls).toHaveLength(1);
    });

    it('stops on a status other than finished, empty or in_progress', async () => {
      profileReplies = [() => json({ profile: { status_name: 'failure' } })];
      await expect(safe()).rejects.toThrow(
        `Blackfire could not process the profile ${SIG_UUID}: failure.`
      );
    });

    it('stops on a reply without profile', async () => {
      profileReplies = [() => json({ uuid: SIG_UUID })];
      await expect(safe()).rejects.toThrow(
        `Blackfire could not process the profile ${SIG_UUID}: undefined.`
      );
    });

    it('stops on an HTTP error other than 404', async () => {
      profileReplies = [() => json({ message: 'boom' }, 500)];
      const error = await safe().catch(e => e as Error);
      expect(error.message).toBe(`Could not read the profile ${SIG_UUID} (HTTP 500).`);
      expect(error).not.toBeInstanceOf(ClientError);
    });

    it('stops on an API 4xx with an error that does not go to Sentry', async () => {
      profileReplies = [() => json({ message: 'denied' }, 403)];
      await rejectsWithClientError(
        safe(),
        new Error(`Could not read the profile ${SIG_UUID} (HTTP 403).`)
      );
    });

    it('names the uuid of the profile in a network error', async () => {
      profileReplies = [
        () => {
          throw new TypeError('fetch failed');
        },
      ];
      await expect(safe()).rejects.toThrow(new RegExp(`^Could not read the profile ${SIG_UUID}: `));
    });

    it('names the uuid of the profile when its reply is not JSON', async () => {
      profileReplies = [() => new Response('not json', { status: 200 })];
      await expect(safe()).rejects.toThrow(new RegExp(`^Could not read the profile ${SIG_UUID}: `));
    });

    it('waits with the real sleep', async () => {
      jest.useFakeTimers();
      try {
        const done = originalSleep(500);
        jest.advanceTimersByTime(500);
        await expect(done).resolves.toBeUndefined();
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('input errors, before any credential read', () => {
    afterEach(() => {
      expect(sdkFetch).not.toHaveBeenCalled();
      expect(signatureRequests).toHaveLength(0);
      expect(targetRequests).toHaveLength(0);
    });

    it('the safe tool refuses POST', async () => {
      await rejectsWithClientError(
        safe({ method: 'post' }),
        'create-blackfire-profile accepts GET and HEAD only. Use create-blackfire-profile-unsafe for POST, PUT, PATCH and DELETE.'
      );
    });

    it('the unsafe tool refuses GET', async () => {
      await rejectsWithClientError(
        unsafe({ method: 'GET' }),
        'create-blackfire-profile-unsafe accepts POST, PUT, PATCH and DELETE only. Use create-blackfire-profile for GET and HEAD.'
      );
    });

    it.each([
      'Host',
      'cookie',
      'Cache-Control',
      'If-None-Match',
      'if-modified-since',
      'Content-Length',
      'X-Blackfire-Query',
      'x-blackfire-anything',
      'X-HTTP-Method-Override',
      'X-HTTP-Method',
      'X-Method-Override',
      'Transfer-Encoding',
      'TE',
      'Trailer',
      'Connection',
      'Keep-Alive',
      'Upgrade',
      'Proxy-Connection',
      'Expect',
    ])('refuses the header %s', async name => {
      await rejectsWithClientError(
        safe({ headers: { [name]: 'v' } }),
        `The header ${name} is not allowed.`
      );
    });

    it.each([
      ['a name with a space', 'X Name', 'v'],
      ['a value with CR LF', 'X-Name', 'a\r\nX-Injected: 1'],
    ])('refuses a header with %s', async (_case, name, value) => {
      await rejectsWithClientError(
        safe({ headers: { [name]: value } }),
        `The header ${name} has an invalid name or value.`
      );
    });

    it('refuses a content_type with CR LF', async () => {
      await rejectsWithClientError(
        unsafe({ content_type: 'text/plain\r\nX-Injected: 1' }),
        'The header Content-Type has an invalid name or value.'
      );
    });

    it('refuses http when insecure targets are not allowed', async () => {
      (blackfireConfig as any).allowInsecureTargets = false;
      await expect(safe()).rejects.toThrow('The url must use https.');
    });

    it('refuses another scheme', async () => {
      await rejectsWithClientError(safe({ url: `ftp://${HOST}/` }), 'The url must use https.');
    });

    it('refuses a host that is not a route', async () => {
      await rejectsWithClientError(
        safe({ url: `http://other.example.test:${port}/` }),
        `other.example.test:${port} is not a route of environment main. Call list-route to get the routes.`
      );
    });

    it('refuses a malformed url with a clear message', async () => {
      await rejectsWithClientError(
        safe({ url: 'not a url' }),
        'The url is not a valid absolute URL.'
      );
    });

    // A wildcard stands for exactly one label, as in a TLS wildcard certificate.
    it.each([
      ['two labels under the wildcard', 'a.b.example.test'],
      ['the bare domain of the wildcard', 'example.test'],
    ])('refuses %s', async (_, host) => {
      routes = { [`http://*.example.test:${port}/`]: { type: 'upstream' } };
      await expect(safe({ url: `http://${host}:${port}/` })).rejects.toThrow(
        `${host}:${port} is not a route of environment main.`
      );
    });

    it('refuses another port of a route host, with the default port of the scheme', async () => {
      await expect(safe({ url: `https://${HOST}/` })).rejects.toThrow(
        `${HOST}:443 is not a route of environment main. Call list-route to get the routes.`
      );
    });

    it('refuses a host that resolves to a private address', async () => {
      (blackfireConfig as any).allowInsecureTargets = false;
      routes = { [`https://${HOST}/`]: {} };
      targetDeps.lookup = jest.fn(async () => [
        { address: '203.0.113.10', family: 4 },
        { address: '::ffff:169.254.169.254', family: 6 },
      ]);
      await rejectsWithClientError(
        safe({ url: `https://${HOST}/` }),
        `${HOST} resolves to a private address. Only public routes can be profiled.`
      );
    });

    it('gives the DNS error code of a host that does not resolve', async () => {
      targetDeps.lookup = jest.fn(async () => {
        throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
      });
      await rejectsWithClientError(safe(), `${origin()} could not be reached: ENOTFOUND.`);
    });

    it('gives a host with no address record as a client error', async () => {
      targetDeps.lookup = jest.fn(async () => {
        throw Object.assign(new Error('queryA ENODATA'), { code: 'ENODATA' });
      });
      await rejectsWithClientError(safe(), `${origin()} could not be reached: ENODATA.`);
    });

    // The query string can hold a token: the error, which goes to the trace span, leaves it out.
    it('names only the origin of the url in an error', async () => {
      targetDeps.lookup = jest.fn(async () => {
        throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
      });
      const error = await safe({ url: url('/login?token=caller-token') }).catch(e => e as Error);
      expect(error.message).toBe(`${origin()} could not be reached: ENOTFOUND.`);
    });

    // A bug in the lookup is a server fault: Sentry gets it.
    it('passes another DNS error on', async () => {
      targetDeps.lookup = jest.fn(async () => {
        throw new Error('resolver broken');
      });
      const error = await safe().catch(e => e as Error);
      expect(error.message).toBe('resolver broken');
      expect(error).not.toBeInstanceOf(ClientError);
    });

    // The server's own resolver failed: Sentry gets it.
    it('gives a resolver timeout as a server error', async () => {
      targetDeps.lookup = jest.fn(async () => {
        throw Object.assign(new Error('getaddrinfo EAI_AGAIN'), { code: 'EAI_AGAIN' });
      });
      const error = await safe().catch(e => e as Error);
      expect(error.message).toBe(`${origin()} could not be reached: EAI_AGAIN.`);
      expect(error).not.toBeInstanceOf(ClientError);
    });
  });

  describe('credential and signature errors', () => {
    afterEach(() => {
      expect(targetRequests).toHaveLength(0);
    });

    it('a project without Blackfire integration', async () => {
      integrationsList = [{ id: 'github1', type: 'github' }];
      await rejectsWithClientError(safe(), `Project ${P} has no Blackfire integration.`);
    });

    it('an integrations reply that is not a list', async () => {
      integrationsList = { count: 0 };
      await expect(safe()).rejects.toThrow(`Project ${P} has no Blackfire integration.`);
    });

    it('no credentials for the environment', async () => {
      integration = { id: INTEGRATION_ID, environments_credentials: { staging: {} } };
      await rejectsWithClientError(
        safe(),
        'Blackfire has no credentials for environment main, or you cannot read them.'
      );
    });

    it('no environments_credentials at all', async () => {
      integration = { id: INTEGRATION_ID };
      await expect(safe()).rejects.toThrow('Blackfire has no credentials for environment main');
    });

    it('a signature reply other than 201, without its body', async () => {
      signatureHandler = (_req, res) => sendJson(res, 403, { error: SERVER_TOKEN });
      const error = (await safe().catch(e => e)) as Error;
      expect(error.message).toBe('Blackfire refused the signature request (HTTP 403).');
      // Blackfire's reply, not the caller's input: Sentry gets it.
      expect(error).not.toBeInstanceOf(ClientError);
      expect(error.message).not.toContain(SERVER_TOKEN);
    });

    it('a 201 signature reply without signature', async () => {
      signatureHandler = (_req, res) => sendJson(res, 201, { signatures: [] });
      await expect(safe()).rejects.toThrow('Blackfire refused the signature request (HTTP 201).');
    });

    it('a 201 signature reply that is not JSON', async () => {
      signatureHandler = (_req, res) => {
        res.writeHead(201);
        res.end('<html>');
      };
      await expect(safe()).rejects.toThrow('Blackfire refused the signature request (HTTP 201).');
    });

    it('a redirect of the signature endpoint is not followed', async () => {
      signatureHandler = (_req, res) => {
        res.writeHead(302, { Location: `http://${BLACKFIRE_HOST}:${blackfirePort}/elsewhere` });
        res.end();
      };
      await expect(safe()).rejects.toThrow('Blackfire refused the signature request (HTTP 302).');
      expect(signatureRequests).toHaveLength(1);
    });

    it('the time limit of the signature request', async () => {
      timing.callTimeoutMs = 50;
      signatureHandler = () => {
        // Never answers.
      };
      await expect(safe()).rejects.toThrow(
        'Blackfire did not answer before the time limit of 45 s.'
      );
    });

    it('a signature connection closed before the reply', async () => {
      signatureHandler = (_req, res) => res.destroy();
      await expect(safe()).rejects.toThrow('Blackfire could not be reached: ECONNRESET.');
    });

    // The headers arrive, then the connection drops: Node gives no request error here.
    it('a signature reply cut after its headers', async () => {
      signatureHandler = (_req, res) => {
        res.writeHead(201, { 'Content-Length': '100' });
        res.write('{"signatures"', () => setTimeout(() => res.destroy(), 20));
      };
      await expect(safe()).rejects.toThrow(
        'Blackfire could not be reached: the reply stopped early.'
      );
    });

    it('a signature reply larger than 64 KiB', async () => {
      signatureHandler = (_req, res) => {
        res.writeHead(201);
        res.end('x'.repeat(64 * 1024 + 1));
      };
      await expect(safe()).rejects.toThrow('Blackfire sent a reply larger than 64 KiB.');
    });

    it('a connection error of the signature request', async () => {
      const closed = createServer();
      await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve));
      const closedPort = (closed.address() as AddressInfo).port;
      await new Promise(resolve => closed.close(resolve));
      integration = {
        ...(integration as object),
        base_url: `http://${BLACKFIRE_HOST}:${closedPort}`,
      };
      await expect(safe()).rejects.toThrow('Blackfire could not be reached: ECONNREFUSED.');
    });

    it('a base URL that is not a URL', async () => {
      integration = { ...(integration as object), base_url: 'not a url' };
      await rejectsWithClientError(safe(), 'The Blackfire base URL is not valid.');
      expect(signatureRequests).toHaveLength(0);
    });

    it('a base URL that does not resolve', async () => {
      targetDeps.lookup = jest.fn(async (host: string) => {
        if (host === BLACKFIRE_HOST) {
          throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
        }
        return [{ address: '127.0.0.1', family: 4 }];
      });
      await expect(safe()).rejects.toThrow('Blackfire could not be reached: ENOTFOUND.');
    });

    // A bug in the lookup is a server fault: Sentry gets it.
    it('passes on a base URL lookup error with no code', async () => {
      targetDeps.lookup = jest.fn(async (host: string) => {
        if (host === BLACKFIRE_HOST) {
          throw new Error('resolver broken');
        }
        return [{ address: '127.0.0.1', family: 4 }];
      });
      const error = await safe().catch(e => e as Error);
      expect(error.message).toBe('resolver broken');
      expect(error).not.toBeInstanceOf(ClientError);
    });

    describe('when insecure targets are not allowed', () => {
      beforeEach(() => {
        (blackfireConfig as any).allowInsecureTargets = false;
        routes = { [`https://${HOST}/`]: {} };
        targetDeps.lookup = jest.fn(async (host: string) =>
          host === 'internal.example.test'
            ? [{ address: '10.0.0.5', family: 4 }]
            : [{ address: '203.0.113.10', family: 4 }]
        );
      });

      afterEach(() => {
        expect(signatureRequests).toHaveLength(0);
      });

      // A project admin sets base_url: an http one would send the credentials in clear text.
      it('refuses an http base URL', async () => {
        integration = { ...(integration as object), base_url: 'http://blackfire.example.test' };
        await rejectsWithClientError(
          safe({ url: `https://${HOST}/` }),
          'The Blackfire base URL must use https.'
        );
      });

      // A project admin sets base_url: it must not reach the private network of the server.
      it('refuses a base URL that resolves to a private address', async () => {
        integration = { ...(integration as object), base_url: 'https://internal.example.test' };
        await rejectsWithClientError(
          safe({ url: `https://${HOST}/` }),
          'The Blackfire base URL internal.example.test resolves to a private address.'
        );
      });
    });
  });

  describe('cancellation and time limit, before the profiled request', () => {
    it('sends nothing when the client cancelled the call before it started', async () => {
      const controller = new AbortController();
      controller.abort();
      await rejectsWithClientError(safe({}, controller.signal), 'The call was cancelled.');
      expect(signatureRequests).toHaveLength(0);
      expect(targetRequests).toHaveLength(0);
    });

    it('does not send the request when the client cancels during the signature request', async () => {
      const controller = new AbortController();
      signatureHandler = (_req, res) => {
        controller.abort();
        sendJson(res, 201, { signatures: [signature] });
      };
      await expect(unsafe({ method: 'DELETE' }, controller.signal)).rejects.toThrow(
        'The call was cancelled.'
      );
      expect(targetRequests).toHaveLength(0);
    });

    it('stops waiting for a signature reply when the client cancels', async () => {
      const controller = new AbortController();
      signatureHandler = () => {
        controller.abort();
        // Never answers.
      };
      await rejectsWithClientError(safe({}, controller.signal), 'The call was cancelled.');
      expect(targetRequests).toHaveLength(0);
    });

    it('does not send the request when the signature used the whole time limit', async () => {
      signatureHandler = (_req, res) => {
        clock += 45_000;
        sendJson(res, 201, { signatures: [signature] });
      };
      await expect(safe()).rejects.toThrow(
        new Error(`The call reached its time limit of 45 s before the request to ${origin()}.`)
      );
      expect(targetRequests).toHaveLength(0);
    });
  });

  describe('target errors', () => {
    it('X-Blackfire-Error', async () => {
      handler = (_req, res) => {
        res.writeHead(200, { 'X-Blackfire-Error': '101 Invalid signature' });
        res.end();
      };
      await rejectsWithClientError(
        safe(),
        'Blackfire did not profile the request: 101 Invalid signature'
      );
    });

    // The probe error wins over its response header, as in the Blackfire browser extension.
    it('X-Blackfire-Error with X-Blackfire-Response', async () => {
      handler = (_req, res) => {
        res.writeHead(200, {
          'X-Blackfire-Error': '101 Invalid signature',
          'X-Blackfire-Response': 'continue=false',
        });
        res.end();
      };
      await expect(safe()).rejects.toThrow(
        'Blackfire did not profile the request: 101 Invalid signature'
      );
    });

    it('a 304 reply from a cache', async () => {
      handler = (_req, res) => {
        res.writeHead(304);
        res.end();
      };
      await rejectsWithClientError(
        safe(),
        `${origin()} answered 304 Not Modified: a cache served the request, so it was not profiled.`
      );
    });

    // An empty location would resolve to the url itself and name its path.
    it.each([[undefined], [''], ['   ']])(
      'a redirect with the Location header %j',
      async location => {
        handler = (_req, res) => {
          res.writeHead(302, location === undefined ? {} : { Location: location });
          res.end();
        };
        await rejectsWithClientError(
          safe({ url: url('/reset/secret-path') }),
          new Error(`${origin()} answered with a redirect (HTTP 302) without a Location header.`)
        );
      }
    );

    it('a redirect is not followed', async () => {
      handler = (_req, res) => {
        res.writeHead(302, { Location: `http://${HOST}:${port}/login?token=app-token#top` });
        res.end();
      };
      await rejectsWithClientError(
        safe(),
        new Error(
          `${origin()} answered with a redirect to ${origin()}/login. Profile the final URL.`
        )
      );
      expect(targetRequests).toHaveLength(1);
    });

    // The url path stays out of errors: a location of only a query must not repeat it.
    it.each(['?token=app-token', '#top'])(
      'a redirect to %s does not name the path of the url',
      async location => {
        handler = (_req, res) => {
          res.writeHead(302, { Location: location });
          res.end();
        };
        await rejectsWithClientError(
          safe({ url: url('/reset/secret-path') }),
          new Error(
            `${origin()} answered with a redirect to the same path with another query or ` +
              'fragment. Profile the final URL.'
          )
        );
      }
    );

    it('a redirect to an invalid location', async () => {
      handler = (_req, res) => {
        res.writeHead(302, { Location: 'http://[' });
        res.end();
      };
      await rejectsWithClientError(
        safe(),
        `${origin()} answered with a redirect to an invalid location. Profile the final URL.`
      );
    });

    it('no Blackfire header', async () => {
      handler = (_req, res) => {
        res.writeHead(200);
        res.end('ok');
      };
      await rejectsWithClientError(
        safe(),
        'The request was not profiled: the app sent no Blackfire header. Check that the Blackfire probe is installed and that the framework is instrumented.'
      );
    });

    it('the time limit', async () => {
      timing.callTimeoutMs = 50;
      handler = () => {
        // Never answers.
      };
      await expect(safe()).rejects.toThrow(
        `${origin()} did not answer before the time limit of 45 s. The request can have reached ` +
          `the app. Read its profile ${SIG_UUID} with get-environment-profile before you send the ` +
          'request again.'
      );
      expect(sdkFetch.mock.calls.some(([u]) => u.includes('/observability/'))).toBe(false);
    });

    it('a connection error', async () => {
      const closed = createServer();
      await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve));
      const closedPort = (closed.address() as AddressInfo).port;
      await new Promise(resolve => closed.close(resolve));
      routes = { [`http://${HOST}:${closedPort}/`]: {} };
      await expect(safe({ url: `http://${HOST}:${closedPort}/` })).rejects.toThrow(
        new Error(`http://${HOST}:${closedPort} could not be reached: ECONNREFUSED.`)
      );
    });

    // The app can have run the write: the error gives the uuid, to check before a retry.
    it('names the uuid when the connection closes before the reply to a write', async () => {
      handler = req => req.socket.destroy();
      await expect(unsafe({ method: 'DELETE' })).rejects.toThrow(
        `${origin()} could not be reached: ECONNRESET. The request can have reached the app. ` +
          `Read its profile ${SIG_UUID} with get-environment-profile`
      );
      expect(targetRequests).toHaveLength(1);
    });

    it('names the uuid when the client cancels while the request waits for its reply', async () => {
      const controller = new AbortController();
      handler = () => {
        controller.abort();
        // Never answers.
      };
      await expect(safe({}, controller.signal)).rejects.toThrow(
        `The call was cancelled. The request can have reached the app. Read its profile ${SIG_UUID}`
      );
    });

    it('a TLS error', async () => {
      routes = { [`https://${HOST}:${port}/`]: {} };
      const target = `https://${HOST}:${port}`;
      await expect(safe({ url: `${target}/` })).rejects.toThrow(
        new RegExp(`^${target.replace(/[.]/g, '\\.')} could not be reached: [A-Z_]+\\.$`)
      );
    });
  });
});
