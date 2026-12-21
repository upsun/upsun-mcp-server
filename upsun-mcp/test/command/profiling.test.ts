import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals';
import { z } from 'zod';
import { registerProfiling } from '../../src/command/profiling.js';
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
const PROFILE_UUID = '3f8a2c1d-0b4e-4f5a-9c6d-7e8f9a0b1c2d';
const GRAPH_URL = `https://blackfire.io/profiles/${PROFILE_UUID}/graph`;

const profilesBody = {
  page: 1,
  pages: 3,
  total: 25,
  profiles: [
    {
      uuid: PROFILE_UUID,
      agent: { env_uuid: 'e1b2c3d4-0000-4000-8000-000000000001' },
      _links: { graph_url: { href: GRAPH_URL, type: 'text/html' } },
    },
  ],
  _links: { self: { href: '/profiles' } },
};

const recommendationsBody = {
  recommendations: [
    { title: 'Enable OPcache', profile_uuid: PROFILE_UUID, _links: { profile: { href: '/p' } } },
  ],
  _links: { self: { href: '/recommendations' } },
};

describe('Profiling Command Module', () => {
  const originalEnv = process.env;
  let tools: ToolRegistry;

  beforeEach(() => {
    setupTestEnvironment(jest, originalEnv);
    tools = registerTools(registerProfiling);
  });

  afterEach(() => {
    teardownTestEnvironment(originalEnv);
    jest.restoreAllMocks();
  });

  it('registers the 3 tools as read-only tools', () => {
    expect(Object.keys(tools.callbacks)).toEqual([
      'list-environment-profiles',
      'get-environment-profile-recommendations',
      'get-environment-profile',
    ]);
    for (const config of Object.values(tools.configs)) {
      expect(config.annotations).toEqual({ readOnlyHint: true });
    }
  });

  describe('list-environment-profiles', () => {
    it('adds blackfire_url to each profile and strips its _links', async () => {
      tools.respondWith(profilesBody);

      const result = parsedText(await tools.callbacks['list-environment-profiles'](env));

      expect(result).toEqual({
        page: 1,
        pages: 3,
        total: 25,
        profiles: [
          {
            uuid: PROFILE_UUID,
            agent: { env_uuid: 'e1b2c3d4-0000-4000-8000-000000000001' },
            blackfire_url: GRAPH_URL,
          },
        ],
        _links: profilesBody._links,
      });
    });

    it('adds blackfire_url and keeps _links when full is true', async () => {
      tools.respondWith(profilesBody);

      const result = parsedText(
        await tools.callbacks['list-environment-profiles']({ ...env, full: true })
      );

      expect(result.profiles[0]).toEqual({ ...profilesBody.profiles[0], blackfire_url: GRAPH_URL });
    });

    it('sends the dates as ISO strings and the select filters with and without a mode', async () => {
      tools.respondWith(profilesBody);

      await tools.callbacks['list-environment-profiles']({
        ...env,
        transaction: 'App\\Controller::index',
        page: 2,
        start_date: '2026-12-01T00:00:00Z',
        end_date: '2026-12-02T12:30:00Z',
        owner: ['alice'],
        owner_mode: '-1',
        languages: ['php'],
      });

      const url = tools.requestedUrl();
      expect(url.pathname).toBe('/projects/abcdefghijklm/environments/main/observability/profiles');
      expect(url.searchParams.get('transaction')).toBe('App\\Controller::index');
      expect(url.searchParams.get('page')).toBe('2');
      expect(url.searchParams.get('start_date')).toBe('2026-12-01T00:00:00.000Z');
      expect(url.searchParams.get('end_date')).toBe('2026-12-02T12:30:00.000Z');
      expect(url.searchParams.getAll('owner[values]')).toEqual(['alice']);
      expect(url.searchParams.get('owner[mode]')).toBe('-1');
      expect(url.searchParams.getAll('languages[values]')).toEqual(['php']);
      expect(url.searchParams.has('languages[mode]')).toBe(false);
    });

    it('sends each paging, sort and profile filter under its query parameter', async () => {
      tools.respondWith(profilesBody);

      // Distinct values, so that two swapped arguments of one type fail the test.
      await tools.callbacks['list-environment-profiles']({
        ...env,
        items_per_page: 3,
        url: '/checkout',
        is_auto: true,
        is_public: 'false',
        sort_by: 'wt',
        sort_order: 'asc',
        status_code: 64,
      });

      const params = Object.fromEntries(tools.requestedUrl().searchParams);
      expect(params).toEqual({
        items_per_page: '3',
        url: '/checkout',
        is_auto: 'true',
        is_public: 'false',
        sort_by: 'wt',
        sort_order: 'asc',
        status_code: '64',
      });
    });

    it.each([
      [1, true],
      [100, true],
      [0, false],
      [101, false],
    ])('accepts items_per_page %d only within the 1 to 100 range of the spec', (n, accepted) => {
      const result = tools.configs['list-environment-profiles'].inputSchema.safeParse({
        ...env,
        items_per_page: n,
      });

      expect(result.success).toBe(accepted);
    });

    it.each([
      ['a date without a time', '2026-12-01'],
      ['a date-time without an offset', '2026-12-01T00:00:00'],
      ['a Unix timestamp', 1795996800],
    ])(
      'refuses %s as start_date, with an issue on start_date that gives the format',
      (_, start_date) => {
        const result = tools.configs['list-environment-profiles'].inputSchema.safeParse({
          ...env,
          start_date,
        });

        expect(result.success).toBe(false);
        expect(result.error.issues).toEqual([
          expect.objectContaining({
            path: ['start_date'],
            message:
              'Expected an RFC 3339 date-time with an offset, for example 2026-12-15T09:27:03Z.',
          }),
        ]);
      }
    );

    // A client that checks the arguments against the published schema must not refuse a lowercase value.
    it('publishes start_date and end_date as date-time strings with no uppercase-only pattern', () => {
      const published =
        z.toJSONSchema(tools.configs['list-environment-profiles'].inputSchema, { io: 'input' })
          .properties ?? {};

      for (const name of ['start_date', 'end_date']) {
        expect(published[name]).toEqual({
          type: 'string',
          format: 'date-time',
          description: expect.stringContaining('RFC 3339 date-time'),
        });
      }
    });

    // RFC 3339 allows a lowercase "t" and "z".
    it('sends a date-time with a lowercase t and z as the same instant', async () => {
      tools.respondWith(profilesBody);
      const input = tools.configs['list-environment-profiles'].inputSchema.parse({
        ...env,
        end_date: '2026-12-02t12:30:00z',
      });

      await tools.callbacks['list-environment-profiles'](input);

      expect(tools.requestedUrl().searchParams.get('end_date')).toBe('2026-12-02T12:30:00.000Z');
    });

    it('accepts a date-time with a UTC offset and sends it in UTC', async () => {
      tools.respondWith(profilesBody);
      const input = tools.configs['list-environment-profiles'].inputSchema.parse({
        ...env,
        start_date: '2026-12-01T09:00:00+01:00',
      });

      await tools.callbacks['list-environment-profiles'](input);

      expect(tools.requestedUrl().searchParams.get('start_date')).toBe('2026-12-01T08:00:00.000Z');
    });
  });

  describe('get-environment-profile-recommendations', () => {
    it('keeps profile_uuid on each recommendation and strips its _links', async () => {
      tools.respondWith(recommendationsBody);

      const result = parsedText(
        await tools.callbacks['get-environment-profile-recommendations']({
          ...env,
          transaction: 'App\\Controller::index',
        })
      );

      expect(tools.requestedUrl().pathname).toBe(
        '/projects/abcdefghijklm/environments/main/observability/profiles/recommendations'
      );
      expect(result.recommendations).toEqual([
        { title: 'Enable OPcache', profile_uuid: PROFILE_UUID },
      ]);
    });

    it('sends from and to as the Unix seconds of the RFC 3339 date-times', async () => {
      tools.respondWith(recommendationsBody);
      const input = tools.configs['get-environment-profile-recommendations'].inputSchema.parse({
        ...env,
        from: '2026-12-15T09:27:03Z',
        to: '2026-12-16T14:57:03+05:30',
      });

      await tools.callbacks['get-environment-profile-recommendations'](input);

      const url = tools.requestedUrl();
      expect(url.searchParams.get('from')).toBe('1797326823');
      expect(url.searchParams.get('to')).toBe('1797413223');
    });

    it('refuses a date-time without an offset as to, with an issue on to', () => {
      const result = tools.configs['get-environment-profile-recommendations'].inputSchema.safeParse(
        { ...env, to: '2026-12-16T09:27:03' }
      );

      expect(result.success).toBe(false);
      expect(result.error.issues.map((issue: { path: unknown[] }) => issue.path)).toEqual([['to']]);
    });
  });

  describe('get-environment-profile', () => {
    it.each(['profile', 'graph', 'timeline', 'subprofiles'])(
      'calls the %s view of the profile',
      async view => {
        tools.respondWith({ uuid: PROFILE_UUID, _links: { self: { href: '/p' } } });

        const result = parsedText(
          await tools.callbacks['get-environment-profile']({ ...env, uuid: PROFILE_UUID, view })
        );

        expect(tools.requestedUrl().pathname).toBe(
          `/projects/abcdefghijklm/environments/main/observability/profiles/${PROFILE_UUID}/${view}`
        );
        expect(result).toEqual({ uuid: PROFILE_UUID });
      }
    );
  });
});
