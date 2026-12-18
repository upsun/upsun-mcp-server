import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals';
import { Configuration } from 'upsun-sdk-node';
import { z } from 'zod';
import { McpAdapter } from '../../src/core/adapter.js';
import { registerLog } from '../../src/command/log.js';
import { ClientError } from '../../src/core/errorReporting.js';
import { setupTestEnvironment, teardownTestEnvironment } from '../helpers/test-env.js';

jest.mock('../../src/core/logger', () => ({
  createLogger: jest.fn(() => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  })),
}));

const BASE_PATH = 'https://api.example.test';

const overviewBody = {
  data: [
    {
      timestamp: 1763370000,
      values: [{ severity: 'ERROR', count: 3 }],
      _links: { self: { href: '/slot' } },
    },
  ],
  filters: { fields: { severities: ['ERROR', 'INFO'] } },
  _total: 3,
  _links: { self: { href: '/overview' }, query: { href: '/query' } },
};

const queryBody = {
  data: [
    {
      cursor: 'c1',
      datetime: '2026-11-17T09:00:00Z',
      severity: 'ERROR',
      log_kind: 'application',
      service: 'app',
      unit: 'app.service',
      instance: 'app.0',
      host: 'web-0',
      command: 'php-fpm',
      container_id: 'c0ffee',
      container_image: 'php:8.4',
      content: 'boom',
      context: 'ctx',
      infrastructure_tags: { 'container.service': 'app' },
      metadata: { cursor: 'c1' },
      _links: { self: { href: '/entry' } },
    },
  ],
  _has_more_results: true,
  _cursor: 'next-cursor',
  _links: { self: { href: '/query' }, overview: { href: '/overview' }, next: { href: '/next' } },
};

type FetchMock = jest.Mock<(input: string, init?: RequestInit) => Promise<Response>>;

describe('Log Command Module', () => {
  const originalEnv = process.env;
  let toolCallbacks: Record<string, any>;
  let toolConfigs: Record<string, any>;
  let fetchMock: FetchMock;

  function respondWith(status: number, body: unknown, statusText = 'OK'): void {
    fetchMock.mockResolvedValue(
      new Response(typeof body === 'string' ? body : JSON.stringify(body), {
        status,
        statusText,
        headers: { 'Content-Type': 'application/json' },
      })
    );
  }

  function requestedUrl(): URL {
    return new URL(fetchMock.mock.calls[0][0]);
  }

  function parsedText(result: any): any {
    return JSON.parse(result.content[0].text);
  }

  beforeEach(() => {
    setupTestEnvironment(jest, originalEnv);
    toolCallbacks = {};
    toolConfigs = {};
    fetchMock = jest.fn() as FetchMock;

    const adapter = {
      client: {
        apiConfig: new Configuration({ basePath: BASE_PATH, fetchApi: fetchMock as any }),
      },
      server: {
        registerTool: jest.fn((name: string, config: any, callback: any) => {
          toolConfigs[name] = config;
          toolCallbacks[name] = callback;
        }),
      },
      isMode: () => true,
    } as unknown as McpAdapter;

    registerLog(adapter);
  });

  afterEach(() => {
    teardownTestEnvironment(originalEnv);
    jest.restoreAllMocks();
  });

  it('registers get-environment-log-overview and query-environment-log as read-only tools', () => {
    expect(Object.keys(toolCallbacks)).toEqual([
      'get-environment-log-overview',
      'query-environment-log',
    ]);
    expect(toolConfigs['get-environment-log-overview'].annotations).toEqual({ readOnlyHint: true });
    expect(toolConfigs['query-environment-log'].annotations).toEqual({ readOnlyHint: true });
  });

  it('tells the agent that each filter list needs its mode and that query-environment-log pages hold 100 entries', () => {
    expect(toolConfigs['get-environment-log-overview'].description).toContain(
      'Each list filter needs its `<name>_mode`'
    );
    expect(toolConfigs['query-environment-log'].description).toContain(
      'Each list filter needs its `<name>_mode`'
    );
    expect(toolConfigs['query-environment-log'].description).toContain('100 entries');
  });

  describe.each(['get-environment-log-overview', 'query-environment-log'])(
    '%s description',
    tool => {
      it('warns that a crash often has severity INFO, so an ERROR filter misses it', () => {
        expect(toolConfigs[tool].description).toContain(
          'An app crash or stack trace often has severity INFO, one line per row'
        );
        expect(toolConfigs[tool].description).toContain(
          'do not filter on ERROR alone to find crashes'
        );
      });

      it('gives the maximum window of 45 days', () => {
        expect(toolConfigs[tool].description).toContain('At most 45 days between `from` and `to`');
      });

      it('warns that the API drops filter values after the 45th with no error', () => {
        expect(toolConfigs[tool].description).toContain(
          'At most 45 values in a filter list: the API ignores the others with no error'
        );
      });
    }
  );

  // Both tools share one log_kinds schema, so one check covers them.
  it('says that no log_kinds returns all kinds and names each kind', () => {
    const description = toolConfigs['query-environment-log'].inputSchema.log_kinds.description;
    expect(description).toContain('When not set, the API returns all log kinds');
    for (const kind of ['access', 'application', 'cron', 'deployment', 'platform']) {
      expect(description).toContain(`"${kind}"`);
    }
  });

  it('tells the agent to take totals from the overview filters, not from the time series', () => {
    expect(toolConfigs['get-environment-log-overview'].description).toContain(
      'The `filters` counts are exact'
    );
    expect(toolConfigs['get-environment-log-overview'].description).toContain(
      'The time series can miss rows on a window of 14 days or more'
    );
  });

  it('tells the agent which entry fields query-environment-log removes and how to get them', () => {
    const description = toolConfigs['query-environment-log'].description;
    for (const field of [
      'cursor',
      'host',
      'container_id',
      'context',
      'infrastructure_tags',
      'metadata',
    ]) {
      expect(description).toContain(field);
    }
    expect(description).toContain('`full: true`');
  });

  describe('get-environment-log-overview', () => {
    it('maps the tool inputs to the overview route and its query parameters', async () => {
      respondWith(200, overviewBody);

      await toolCallbacks['get-environment-log-overview']({
        project_id: 'abcdefghijklm',
        environment_name: 'main',
        from: 1763366400,
        to: 1763370000,
        severities: ['ERROR', 'CRITICAL'],
        severities_mode: '1',
        container_ids: ['c-1'],
        container_ids_mode: '-1',
        log_kinds: ['deployment'],
        log_kinds_mode: '1',
      });

      const url = requestedUrl();
      expect(url.pathname).toBe(
        '/projects/abcdefghijklm/environments/main/observability/logs/overview'
      );
      expect(url.searchParams.get('from')).toBe('1763366400');
      expect(url.searchParams.get('to')).toBe('1763370000');
      expect(url.searchParams.getAll('severities[]')).toEqual(['ERROR', 'CRITICAL']);
      expect(url.searchParams.get('severities_mode')).toBe('1');
      expect(url.searchParams.getAll('container_ids[]')).toEqual(['c-1']);
      expect(url.searchParams.get('container_ids_mode')).toBe('-1');
      expect(url.searchParams.getAll('log_kinds[]')).toEqual(['deployment']);
      expect(url.searchParams.get('log_kinds_mode')).toBe('1');
      expect(url.searchParams.has('services[]')).toBe(false);
    });

    // Without a mode the API excludes the listed values, the opposite of what the caller usually means.
    it('rejects a filter list sent without its mode and calls no API', async () => {
      const call = toolCallbacks['get-environment-log-overview']({
        project_id: 'abcdefghijklm',
        environment_name: 'main',
        from: 1,
        to: 2,
        log_kinds: ['deployment'],
      });
      // A ClientError is the caller's fault: Sentry does not get it.
      await expect(call).rejects.toThrow(ClientError);
      await expect(call).rejects.toThrow('log_kinds_mode is required with log_kinds');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    // The SDK sends an empty list as `name[]=`, a filter on the empty string.
    it('rejects an empty filter list in the input schema', () => {
      const schema = z.object(toolConfigs['get-environment-log-overview'].inputSchema);
      const base = {
        project_id: 'abcdefghijklm',
        environment_name: 'main',
        from: '2026-12-15T09:27:03Z',
        to: '2026-12-16T09:27:03Z',
      };

      expect(schema.safeParse({ ...base, services: [], services_mode: '1' }).success).toBe(false);
      expect(schema.safeParse({ ...base, severities: [], severities_mode: '1' }).success).toBe(
        false
      );
      expect(schema.safeParse({ ...base, services: ['app'], services_mode: '1' }).success).toBe(
        true
      );
    });

    it('returns the API keys and strips _links from each time slot by default', async () => {
      respondWith(200, overviewBody);

      const result = await toolCallbacks['get-environment-log-overview']({
        project_id: 'abcdefghijklm',
        environment_name: 'main',
        from: 1,
        to: 2,
      });

      expect(parsedText(result)).toEqual({
        data: [{ timestamp: 1763370000, values: [{ severity: 'ERROR', count: 3 }] }],
        filters: overviewBody.filters,
        _total: 3,
        _links: overviewBody._links,
      });
    });

    it('returns the raw API body when full is true', async () => {
      respondWith(200, overviewBody);

      const result = await toolCallbacks['get-environment-log-overview']({
        project_id: 'abcdefghijklm',
        environment_name: 'main',
        from: 1,
        to: 2,
        full: true,
      });

      expect(parsedText(result)).toEqual(overviewBody);
    });
  });

  describe('time range', () => {
    const schema = (): z.ZodObject<z.ZodRawShape> =>
      z.object(toolConfigs['query-environment-log'].inputSchema);
    const args = {
      project_id: 'abcdefghijklm',
      environment_name: 'main',
      from: '2026-12-15T09:27:03Z',
      to: '2026-12-16T09:27:03Z',
    };

    it('sends from and to as the Unix seconds of the RFC 3339 date-times', async () => {
      respondWith(200, { data: [] });

      await toolCallbacks['query-environment-log'](schema().parse(args));

      const url = requestedUrl();
      expect(url.searchParams.get('from')).toBe('1797326823');
      expect(url.searchParams.get('to')).toBe('1797413223');
    });

    it('sends the same Unix seconds for a date-time with an offset other than Z', async () => {
      respondWith(200, { data: [] });

      await toolCallbacks['query-environment-log'](
        schema().parse({ ...args, to: '2026-12-16T04:27:03-05:00' })
      );

      expect(requestedUrl().searchParams.get('to')).toBe('1797413223');
    });

    // RFC 3339 allows a lowercase "t" and "z".
    it('takes a date-time with a lowercase t and z', () => {
      expect(schema().parse({ ...args, from: '2026-12-15t09:27:03z' }).from).toBe(1797326823);
    });

    // A client that checks the arguments against the published schema must not refuse a lowercase value.
    it('publishes from and to as date-time strings with no uppercase-only pattern', () => {
      const published = z.toJSONSchema(schema(), { io: 'input' }).properties ?? {};

      for (const name of ['from', 'to']) {
        expect(published[name]).toEqual({
          type: 'string',
          format: 'date-time',
          description: expect.stringContaining('RFC 3339 date-time'),
        });
      }
    });

    // The API takes whole seconds.
    it('rounds a date-time with fractional seconds down to the whole second', () => {
      expect(schema().parse({ ...args, from: '2026-12-15T09:27:03.999Z' }).from).toBe(1797326823);
    });

    it('refuses a Unix timestamp as to, with an issue on to that gives the expected format', () => {
      const result = schema().safeParse({ ...args, to: 1797413223 });

      expect(result.success).toBe(false);
      expect(result.error?.issues).toEqual([
        expect.objectContaining({
          path: ['to'],
          message:
            'Expected an RFC 3339 date-time with an offset, for example 2026-12-15T09:27:03Z.',
        }),
      ]);
    });
  });

  describe('query-environment-log', () => {
    it('maps cursor and order in addition to the shared filters', async () => {
      respondWith(200, queryBody);

      await toolCallbacks['query-environment-log']({
        project_id: 'abcdefghijklm',
        environment_name: 'staging',
        from: 10,
        to: 20,
        services: ['app'],
        services_mode: '1',
        cursor: 'prev-cursor',
        order: 'ASC',
      });

      const url = requestedUrl();
      expect(url.pathname).toBe(
        '/projects/abcdefghijklm/environments/staging/observability/logs/query'
      );
      expect(url.searchParams.getAll('services[]')).toEqual(['app']);
      expect(url.searchParams.get('services_mode')).toBe('1');
      expect(url.searchParams.get('cursor')).toBe('prev-cursor');
      expect(url.searchParams.get('order')).toBe('ASC');
    });

    it('keeps the envelope and only the agent-facing fields of each entry by default', async () => {
      respondWith(200, queryBody);

      const result = await toolCallbacks['query-environment-log']({
        project_id: 'abcdefghijklm',
        environment_name: 'main',
        from: 1,
        to: 2,
      });

      expect(parsedText(result)).toEqual({
        data: [
          {
            datetime: '2026-11-17T09:00:00Z',
            severity: 'ERROR',
            log_kind: 'application',
            service: 'app',
            unit: 'app.service',
            instance: 'app.0',
            command: 'php-fpm',
            container_image: 'php:8.4',
            content: 'boom',
          },
        ],
        _has_more_results: true,
        _cursor: 'next-cursor',
        _links: queryBody._links,
      });
    });

    // The API omits optional fields; a compact entry must not gain them.
    it('adds no key that the API entry does not have', async () => {
      respondWith(200, {
        ...queryBody,
        data: [{ cursor: 'c2', datetime: '2026-11-17T09:00:10Z', severity: 'INFO', content: 'ok' }],
      });

      const result = await toolCallbacks['query-environment-log']({
        project_id: 'abcdefghijklm',
        environment_name: 'main',
        from: 1,
        to: 2,
      });

      expect(parsedText(result).data).toEqual([
        { datetime: '2026-11-17T09:00:10Z', severity: 'INFO', content: 'ok' },
      ]);
    });

    it.each([
      ['data is missing', { _has_more_results: false }],
      ['data is null', { data: null }],
      ['an entry is not an object', { data: [null] }],
    ])('names the bad response when %s, without full', async (_case, body) => {
      respondWith(200, body);

      await expect(
        toolCallbacks['query-environment-log']({
          project_id: 'abcdefghijklm',
          environment_name: 'main',
          from: 1,
          to: 2,
        })
      ).rejects.toThrow('Unexpected log query response');
    });

    it('returns the raw API body when full is true', async () => {
      respondWith(200, queryBody);

      const result = await toolCallbacks['query-environment-log']({
        project_id: 'abcdefghijklm',
        environment_name: 'main',
        from: 1,
        to: 2,
        full: true,
      });

      expect(parsedText(result)).toEqual(queryBody);
    });

    // 499 is the API answer when the range holds too much data.
    it('lets an API error reach the caller with its status', async () => {
      respondWith(499, '{"error":"too much data"}', 'Client Closed Request');

      await expect(
        toolCallbacks['query-environment-log']({
          project_id: 'abcdefghijklm',
          environment_name: 'main',
          from: 1,
          to: 2,
        })
      ).rejects.toMatchObject({ name: 'ResponseError', message: expect.stringContaining('499') });
    });
  });
});
