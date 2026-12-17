import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals';
import { registerObservability } from '../../src/command/observability.js';
import { setupTestEnvironment, teardownTestEnvironment } from '../helpers/test-env.js';
import { parsedText, registerTools, ToolRegistry } from '../helpers/tool-registry.js';

jest.mock('../../src/core/logger', () => ({
  createLogger: jest.fn(() => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  })),
}));

const env = { project_id: 'abcdefghijklm', environment_name: 'main' };
const range = { ...env, from: 100, to: 200 };
// The tool arguments before the input schema converts them; the callbacks get `range`.
const rangeArgs = { ...env, from: '2026-12-15T09:27:03Z', to: '2026-12-16T09:27:03Z' };
const href = (path: string): object => ({ href: path });

const entrypointBody = {
  project_id: 'abcdefghijklm',
  environment_id: 'main',
  environment_type: 'production',
  vendor: 'upsun',
  retention: { logs: 7 },
  data_retention: { logs: { default_config: { period: 7 } } },
  _links: {
    self: href('/observability'),
    conprof_applications: href('/cp'),
    conprof_timeline: href('/cp/t'),
    resources_by_service: { app: href('/r/app'), database: href('/r/db') },
    resources_overview: href('/r/o'),
    logs_overview: href('/logs/overview'),
    logs_query: href('/logs'),
    http_metrics_edge_timeline: href('/edge'),
    blackfire_php_server_caches: href('/caches'),
    http_metrics_timeline_urls: href('/urls'),
  },
};

const transactionsBody = {
  transactions: {
    data: [
      { transaction: 'App\\Controller::index', impact: 0.4, _links: { top_spans: href('/s') } },
    ],
  },
  _links: { self: href('/transactions') },
};

describe('Observability Command Module', () => {
  const originalEnv = process.env;
  let tools: ToolRegistry;

  beforeEach(() => {
    setupTestEnvironment(jest, originalEnv);
    tools = registerTools(registerObservability);
  });

  afterEach(() => {
    teardownTestEnvironment(originalEnv);
    jest.restoreAllMocks();
  });

  function schemaAccepts(tool: string, input: Record<string, unknown>): boolean {
    return tools.configs[tool].inputSchema.safeParse(input).success;
  }

  it('registers the 6 tools as read-only tools', () => {
    expect(Object.keys(tools.callbacks)).toEqual([
      'get-environment-observability',
      'get-environment-http-breakdown',
      'get-environment-resources',
      'get-environment-server-metrics',
      'get-environment-transactions',
      'get-environment-top-spans',
    ]);
    for (const config of Object.values(tools.configs)) {
      expect(config.annotations).toEqual({ readOnlyHint: true });
    }
  });

  describe('get-environment-observability', () => {
    it('returns the service names and the tools that have data, and strips _links', async () => {
      tools.respondWith(entrypointBody);

      const result = parsedText(await tools.callbacks['get-environment-observability'](env));

      expect(tools.requestedUrl().pathname).toBe(
        '/projects/abcdefghijklm/environments/main/observability'
      );
      const { _links, ...data } = entrypointBody;
      expect(result).toEqual({
        ...data,
        services: ['app', 'database'],
        // In tool order, one name per tool; http_metrics_edge_* has no tool.
        available_tools: [
          'get-environment-log-overview',
          'query-environment-log',
          'get-environment-http-breakdown',
          'get-environment-resources',
          'get-environment-server-metrics',
          'list-continuous-profiling-apps',
        ],
      });
    });

    it('keeps _links and adds the next-step fields when full is true', async () => {
      tools.respondWith(entrypointBody);

      const result = parsedText(
        await tools.callbacks['get-environment-observability']({ ...env, full: true })
      );

      expect(result._links).toEqual(entrypointBody._links);
      expect(result.services).toEqual(['app', 'database']);
    });

    it('returns empty lists when the entrypoint has no links', async () => {
      tools.respondWith({ project_id: 'abcdefghijklm' });

      const result = parsedText(await tools.callbacks['get-environment-observability'](env));

      expect(result).toEqual({ project_id: 'abcdefghijklm', services: [], available_tools: [] });
    });
  });

  describe('get-environment-http-breakdown', () => {
    it('is the reference for web traffic and names the worker case', () => {
      expect(tools.configs['get-environment-http-breakdown'].description).toContain(
        'grouped by URL, IP or user agent. The router records this traffic for every app, ' +
          'whatever its language: use it as the reference for web traffic. A worker serves no ' +
          'HTTP request, so it has no traffic here.'
      );
    });

    it.each([
      ['urls', 'urls'],
      ['ips', 'ips'],
      ['user_agents', 'user-agents'],
    ])('calls the %s breakdown with the snake_case query parameters', async (kind, path) => {
      tools.respondWith({ data: [] });

      await tools.callbacks['get-environment-http-breakdown']({
        ...range,
        kind,
        top_hits_count: 5,
        code_slots: ['5XX'],
      });

      const url = tools.requestedUrl();
      expect(url.pathname).toBe(
        `/projects/abcdefghijklm/environments/main/observability/http/breakdown/${path}`
      );
      expect(url.searchParams.get('top_hits_count')).toBe('5');
      expect(url.searchParams.getAll('code_slots[]')).toEqual(['5XX']);
      // A mode is optional: the API applies its default.
      expect(url.searchParams.has('code_slots_mode')).toBe(false);
    });
  });

  describe('get-environment-resources', () => {
    // The MCP server parses the input with the schema before the call, which fills the defaults.
    async function callResources(input: Record<string, unknown>): Promise<URL> {
      tools.respondWith({});
      const parsed = tools.configs['get-environment-resources'].inputSchema.parse(input);
      await tools.callbacks['get-environment-resources'](parsed);
      return tools.requestedUrl();
    }

    it.each([
      ['overview', {}, 'resources/overview'],
      ['summary', {}, 'resources/summary'],
      ['service', { service: 'app' }, 'resources/service/app'],
    ])(
      'calls the %s view with cpu and memory, and avg, max and p95 by default',
      async (view, extra, path) => {
        const url = await callResources({ ...rangeArgs, view, ...extra });

        expect(url.pathname).toBe(
          `/projects/abcdefghijklm/environments/main/observability/${path}`
        );
        expect(url.searchParams.getAll('types[]')).toEqual(['cpu', 'memory']);
        expect(url.searchParams.getAll('aggs[]')).toEqual(['avg', 'max', 'p95']);
      }
    );

    it.each([
      ['overview', {}],
      ['summary', {}],
      ['service', { service: 'app' }],
    ])('sends the types and aggs given with the %s view', async (view, extra) => {
      const url = await callResources({
        ...rangeArgs,
        view,
        ...extra,
        types: ['disk'],
        aggs: ['p99'],
      });

      expect(url.searchParams.getAll('types[]')).toEqual(['disk']);
      expect(url.searchParams.getAll('aggs[]')).toEqual(['p99']);
    });

    it('refuses an empty list of types or aggs', () => {
      expect(
        schemaAccepts('get-environment-resources', { ...rangeArgs, view: 'summary', types: [] })
      ).toBe(false);
      expect(
        schemaAccepts('get-environment-resources', { ...rangeArgs, view: 'summary', aggs: [] })
      ).toBe(false);
    });

    it('requires service with view "service" and refuses it with the other views', () => {
      expect(schemaAccepts('get-environment-resources', { ...rangeArgs, view: 'service' })).toBe(
        false
      );
      expect(
        schemaAccepts('get-environment-resources', {
          ...rangeArgs,
          view: 'overview',
          service: 'app',
        })
      ).toBe(false);
      expect(
        schemaAccepts('get-environment-resources', {
          ...rangeArgs,
          view: 'service',
          service: 'app',
        })
      ).toBe(true);
    });

    it('refuses the arguments that the selected view does not take', () => {
      expect(
        schemaAccepts('get-environment-resources', {
          ...rangeArgs,
          view: 'service',
          service: 'app',
          services: ['db'],
        })
      ).toBe(false);
      expect(
        schemaAccepts('get-environment-resources', {
          ...rangeArgs,
          view: 'overview',
          services: ['db'],
        })
      ).toBe(true);
    });
  });

  it.each([
    ['get-environment-server-metrics', '("caches"). '],
    ['get-environment-transactions', 'get-environment-profile-recommendations. '],
  ])('%s says what empty Blackfire data means', (tool, before) => {
    expect(tools.configs[tool].description).toContain(
      before +
        'Blackfire monitoring covers PHP and Python apps. It is on by default in production; ' +
        'for other environments, the organization turns it on at ' +
        'https://blackfire.io/my/organizations (Organization Monitoring Usage). No data while ' +
        'get-environment-http-breakdown shows traffic means monitoring is off or misconfigured: ' +
        'check that page, then contact https://support.blackfire.upsun.com/hc/en-us.'
    );
  });

  describe('get-environment-server-metrics', () => {
    it('asks for all the keys when keys is not set', async () => {
      tools.respondWith({});

      await tools.callbacks['get-environment-server-metrics']({ ...range, view: 'global' });

      const url = tools.requestedUrl();
      expect(url.pathname).toBe('/projects/abcdefghijklm/environments/main/observability/server');
      expect(url.searchParams.getAll('keys[]')).toEqual([
        'wt',
        'mu',
        'pmu',
        'load',
        'stdout',
        'rpms',
      ]);
    });

    it('calls the caches view with the shared filters', async () => {
      tools.respondWith({});

      await tools.callbacks['get-environment-server-metrics']({
        ...range,
        view: 'caches',
        contexts: ['web'],
        contexts_mode: '-1',
      });

      const url = tools.requestedUrl();
      expect(url.pathname).toBe(
        '/projects/abcdefghijklm/environments/main/observability/server/caches'
      );
      expect(url.searchParams.getAll('contexts[]')).toEqual(['web']);
      expect(url.searchParams.get('contexts_mode')).toBe('-1');
    });

    it('refuses keys with view "caches"', () => {
      expect(
        schemaAccepts('get-environment-server-metrics', {
          ...rangeArgs,
          view: 'caches',
          keys: ['wt'],
        })
      ).toBe(false);
      expect(
        schemaAccepts('get-environment-server-metrics', {
          ...rangeArgs,
          view: 'global',
          keys: ['wt'],
        })
      ).toBe(true);
    });
  });

  describe('get-environment-transactions', () => {
    it('strips _links from each transaction by default', async () => {
      tools.respondWith(transactionsBody);

      const result = parsedText(
        await tools.callbacks['get-environment-transactions']({ ...range, sort: 'impact' })
      );

      expect(tools.requestedUrl().searchParams.get('sort')).toBe('impact');
      expect(result).toEqual({
        transactions: { data: [{ transaction: 'App\\Controller::index', impact: 0.4 }] },
      });
    });

    it('returns the raw API body when full is true', async () => {
      tools.respondWith(transactionsBody);

      const result = parsedText(
        await tools.callbacks['get-environment-transactions']({ ...range, full: true })
      );

      expect(result).toEqual(transactionsBody);
    });
  });

  describe('time range', () => {
    it('sends from and to as the Unix seconds of the RFC 3339 date-times', async () => {
      tools.respondWith(transactionsBody);
      const input = tools.configs['get-environment-transactions'].inputSchema.parse(rangeArgs);

      await tools.callbacks['get-environment-transactions'](input);

      const url = tools.requestedUrl();
      expect(url.searchParams.get('from')).toBe('1797326823');
      expect(url.searchParams.get('to')).toBe('1797413223');
    });

    it('sends the same Unix seconds for a date-time with an offset other than Z', async () => {
      tools.respondWith(transactionsBody);
      const input = tools.configs['get-environment-transactions'].inputSchema.parse({
        ...rangeArgs,
        from: '2026-12-15T10:27:03+01:00',
      });

      await tools.callbacks['get-environment-transactions'](input);

      expect(tools.requestedUrl().searchParams.get('from')).toBe('1797326823');
    });

    it.each([
      ['a Unix timestamp', 1797326823],
      ['a date-time without an offset', '2026-12-15T09:27:03'],
      ['a date without a time', '2026-12-15'],
    ])('refuses %s as from, with an issue on from', (_, from) => {
      const result = tools.configs['get-environment-transactions'].inputSchema.safeParse({
        ...rangeArgs,
        from,
      });

      expect(result.success).toBe(false);
      expect(result.error.issues.map((issue: { path: unknown[] }) => issue.path)).toEqual([
        ['from'],
      ]);
    });
  });

  describe('get-environment-top-spans', () => {
    it('sends transaction as a one-item transactions filter', async () => {
      tools.respondWith({});

      await tools.callbacks['get-environment-top-spans']({
        ...range,
        transaction: 'App\\Controller::index',
      });

      const url = tools.requestedUrl();
      expect(url.pathname).toBe(
        '/projects/abcdefghijklm/environments/main/observability/server/top-spans'
      );
      expect(url.searchParams.getAll('transactions[]')).toEqual(['App\\Controller::index']);
      expect(url.searchParams.has('transaction')).toBe(false);
    });
  });
});
