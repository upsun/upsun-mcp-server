import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals';
import {
  ContinuousProfilingApi,
  ContinuousProfilingTask,
  GetApplicationMerge200ResponseFromJSON,
} from 'upsun-sdk-node';
import {
  registerContinuousProfiling,
  summarizeFlamebearer,
} from '../../src/command/continuousProfiling.js';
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
const appArgs = { ...env, app: 'app', profile_type: 'cpu' };

const frame = (name: string, filename: string | null, line: number | null): string =>
  JSON.stringify({ filename, name, line });

/** A merged profile in the API JSON shape, with the "single" flamebearer format. */
function mergeBody(names: string[], levels: number[][], numTicks: number): object {
  return {
    version: 1,
    flamebearer: { names, levels, numTicks, maxSelf: 0 },
    metadata: {
      format: 'single',
      spyName: 'phpspy',
      sampleRate: 100,
      units: 'nanoseconds',
      name: 'cpu',
    },
    _profile_type: 'cpu',
    _sample_unit: 'nanoseconds',
  };
}

const summarize = (body: object, limit: number): ReturnType<typeof summarizeFlamebearer> =>
  summarizeFlamebearer(GetApplicationMerge200ResponseFromJSON(body), limit);

/*
 * root (self 5)
 * ├── A:10 (total 60, self 10)
 * │   ├── B:5 (total 30, self 10)
 * │   │   └── A:12 (total 20, self 20)   recursion: A is an ancestor
 * │   └── A:20 (total 20, self 20)       recursion: A is the parent
 * ├── Garbage Collection (total 20, self 20)   not JSON
 * └── B:5 (total 15, self 15)
 */
const treeBody = mergeBody(
  [
    frame('total', null, null),
    frame('A', 'a.php', 10),
    frame('A', 'a.php', 12),
    frame('B', 'b.php', 5),
    'Garbage Collection',
    frame('A', 'a.php', 20),
  ],
  [
    [0, 100, 5, 0],
    [0, 60, 10, 1, 0, 20, 20, 4, 0, 15, 15, 3],
    [0, 30, 10, 3, 0, 20, 20, 5],
    [0, 20, 20, 2],
  ],
  100
);

describe('summarizeFlamebearer', () => {
  it('groups the lines of each function, skips the root frame and sorts by self', () => {
    expect(summarize(treeBody, 20)).toEqual({
      units: 'nanoseconds',
      total: 100,
      coverage: 1,
      functions: [
        {
          name: 'A',
          filename: 'a.php',
          self: 50,
          // Only the top node of A counts: its recursive calls are already in its total.
          total: 60,
          lines: [
            { line: 12, self: 20 },
            { line: 20, self: 20 },
            { line: 10, self: 10 },
          ],
        },
        // B under A and B under root have no B ancestor, so both totals count.
        { name: 'B', filename: 'b.php', self: 25, total: 45, lines: [{ line: 5, self: 25 }] },
        // A name that is not JSON has no filename and no lines.
        { name: 'Garbage Collection', self: 20, total: 20 },
      ],
    });
  });

  it('keeps the limit and gives the share of self that the returned functions hold', () => {
    const summary = summarize(treeBody, 2);

    expect(summary.functions.map(fn => fn.name)).toEqual(['A', 'B']);
    // (50 + 25) / 95, without the self of the root frame.
    expect(summary.coverage).toBe(0.79);
  });

  it('sorts equal self by total, then by name', () => {
    // Root → Z (10/10), Y (20/10) → W (10/10)
    const body = mergeBody(
      [
        frame('total', null, null),
        frame('Z', 'z.php', 1),
        frame('Y', 'y.php', 1),
        frame('W', 'w.php', 1),
      ],
      [
        [0, 30, 0, 0],
        [0, 10, 10, 1, 0, 20, 10, 2],
        [10, 10, 10, 3],
      ],
      30
    );

    expect(summarize(body, 20).functions.map(fn => fn.name)).toEqual(['Y', 'W', 'Z']);
  });

  it('keeps only the 3 lines with the highest self, and no line with self 0', () => {
    const names = [frame('total', null, null), ...[1, 2, 3, 4, 5].map(l => frame('F', 'f.php', l))];
    // Five sibling nodes of F; line 5 has self 0.
    const body = mergeBody(
      names,
      [
        [0, 15, 0, 0],
        [0, 1, 1, 1, 0, 2, 2, 2, 0, 3, 3, 3, 0, 4, 4, 4, 0, 5, 0, 5],
      ],
      15
    );

    expect(summarize(body, 20).functions[0].lines).toEqual([
      { line: 4, self: 4 },
      { line: 3, self: 3 },
      { line: 2, self: 2 },
    ]);
  });

  it('gives a coverage of 0 when no function has self', () => {
    const body = mergeBody([frame('total', null, null)], [[0, 10, 10, 0]], 10);

    expect(summarize(body, 20)).toEqual({
      units: 'nanoseconds',
      total: 10,
      coverage: 0,
      functions: [],
    });
  });
});

describe('Continuous Profiling Command Module', () => {
  const originalEnv = process.env;
  let tools: ToolRegistry;

  beforeEach(() => {
    setupTestEnvironment(jest, originalEnv);
    tools = registerTools(registerContinuousProfiling, apiConfig => ({
      continuousProfiling: new ContinuousProfilingTask(
        {} as never,
        new ContinuousProfilingApi(apiConfig)
      ),
    }));
  });

  afterEach(() => {
    teardownTestEnvironment(originalEnv);
    jest.restoreAllMocks();
  });

  it('registers the 4 tools as read-only tools', () => {
    expect(Object.keys(tools.callbacks)).toEqual([
      'list-continuous-profiling-apps',
      'get-continuous-profiling-filters',
      'get-continuous-profiling-timeline',
      'get-continuous-profiling-merge',
    ]);
    for (const config of Object.values(tools.configs)) {
      expect(config.annotations).toEqual({ readOnlyHint: true });
    }
  });

  it('says which apps need setup and where a missing app is documented', () => {
    const { description } = tools.configs['list-continuous-profiling-apps'];

    expect(description).toContain(
      'to the other continuous profiling tools. PHP, Python, Rust and Java apps send data with ' +
        'no setup; Go, Node.js and Ruby apps need the profiler library in the app. An app with ' +
        'HTTP traffic that is missing here is misconfigured or below the minimum runtime version: ' +
        'see https://developer.upsun.com/docs/observability/application-metrics/<lang>.md ' +
        '(php, python, rust, java, go, nodejs, ruby).'
    );
  });

  it('lists the apps of the environment', async () => {
    const body = { applications: { app: { profile_types: { cpu: {} } } } };
    tools.respondWith(body);

    const result = parsedText(
      await tools.callbacks['list-continuous-profiling-apps']({ ...env, from: 1, to: 2 })
    );

    const url = tools.requestedUrl();
    expect(url.pathname).toBe('/projects/abcdefghijklm/environments/main/continuous-profiling');
    expect(url.searchParams.get('from')).toBe('1');
    expect(result).toEqual(body);
  });

  it('list-continuous-profiling-apps sends from and to as the Unix seconds of the date-times', async () => {
    tools.respondWith({ applications: {} });
    const input = tools.configs['list-continuous-profiling-apps'].inputSchema.parse({
      ...env,
      from: '2026-12-15T10:27:03+01:00',
      to: '2026-12-16T09:27:03Z',
    });

    await tools.callbacks['list-continuous-profiling-apps'](input);

    const url = tools.requestedUrl();
    expect(url.searchParams.get('from')).toBe('1797326823');
    expect(url.searchParams.get('to')).toBe('1797413223');
  });

  it('list-continuous-profiling-apps refuses a Unix timestamp as from, with an issue on from', () => {
    const result = tools.configs['list-continuous-profiling-apps'].inputSchema.safeParse({
      ...env,
      from: 1797326823,
    });

    expect(result.success).toBe(false);
    expect(result.error.issues.map((issue: { path: unknown[] }) => issue.path)).toEqual([['from']]);
  });

  it.each([
    ['get-continuous-profiling-filters', '/filter'],
    ['get-continuous-profiling-timeline', ''],
  ])('%s sends the app, the profile type and the filter modes', async (tool, suffix) => {
    tools.respondWith({});
    const input = tools.configs[tool].inputSchema.parse({
      ...appArgs,
      runtime_version: ['8.4'],
      runtime_version_mode: '-1',
    });

    // The tool takes the same "1"/"-1" strings as the other tools; the SDK enum is numeric.
    expect(input.runtime_version_mode).toBe(-1);
    await tools.callbacks[tool](input);

    const url = tools.requestedUrl();
    expect(url.pathname).toBe(
      `/projects/abcdefghijklm/environments/main/continuous-profiling/app/app${suffix}`
    );
    expect(url.searchParams.get('profile_type')).toBe('cpu');
    expect(url.searchParams.getAll('runtime_version[]')).toEqual(['8.4']);
    expect(url.searchParams.get('runtime_version_mode')).toBe('-1');
  });

  describe('get-continuous-profiling-merge', () => {
    it('returns the top functions of the flamebearerv2 output by default', async () => {
      tools.respondWith(treeBody);

      const result = parsedText(
        await tools.callbacks['get-continuous-profiling-merge']({ ...appArgs, limit: 1 })
      );

      expect(tools.requestedUrl().searchParams.get('out')).toBe('flamebearerv2');
      expect(result.functions.map((fn: { name: string }) => fn.name)).toEqual(['A']);
      expect(result.coverage).toBe(0.53);
    });

    it('sends the profile type, the time range and the filter modes', async () => {
      tools.respondWith(treeBody);
      const input = tools.configs['get-continuous-profiling-merge'].inputSchema.parse({
        ...appArgs,
        profile_type: 'alloc_space',
        from: '2023-11-14T22:13:20Z',
        to: '2023-11-14T23:13:20+00:00',
        runtime_version: ['8.4'],
        runtime_version_mode: '-1',
      });

      await tools.callbacks['get-continuous-profiling-merge'](input);

      const url = tools.requestedUrl();
      expect(url.pathname).toBe(
        '/projects/abcdefghijklm/environments/main/continuous-profiling/app/app/merge'
      );
      expect(url.searchParams.get('profile_type')).toBe('alloc_space');
      expect(url.searchParams.get('from')).toBe('1700000000');
      expect(url.searchParams.get('to')).toBe('1700003600');
      expect(url.searchParams.getAll('runtime_version[]')).toEqual(['8.4']);
      expect(url.searchParams.get('runtime_version_mode')).toBe('-1');
    });

    it('returns 20 functions when limit is not given', async () => {
      const names = ['root', ...Array.from({ length: 25 }, (_, i) => frame(`F${i}`, 'f.php', i))];
      // Each function is one child of the root with a self of 1, in the "single" format.
      const children = Array.from({ length: 25 }, (_, i) => [0, 1, 1, i + 1]).flat();
      tools.respondWith(mergeBody(names, [[0, 25, 0, 0], children], 25));

      const result = parsedText(await tools.callbacks['get-continuous-profiling-merge'](appArgs));

      expect(result.functions).toHaveLength(20);
      expect(result.coverage).toBe(0.8);
    });

    it('returns the DOT text with out "dot"', async () => {
      tools.respondWith('digraph "cpu" { N1 -> N2 }');

      const result = await tools.callbacks['get-continuous-profiling-merge']({
        ...appArgs,
        out: 'dot',
      });

      expect(tools.requestedUrl().searchParams.get('out')).toBe('dot');
      expect(result.content[0].text).toBe('digraph "cpu" { N1 -> N2 }');
    });

    it('refuses out "pprof", full, and a limit outside 1 to 100', () => {
      const schema = tools.configs['get-continuous-profiling-merge'].inputSchema;

      expect(schema.safeParse({ ...appArgs, out: 'pprof' }).success).toBe(false);
      expect(schema.strict().safeParse({ ...appArgs, full: true }).success).toBe(false);
      expect(schema.safeParse({ ...appArgs, limit: 0 }).success).toBe(false);
      expect(schema.safeParse({ ...appArgs, limit: 101 }).success).toBe(false);
      expect(schema.safeParse({ ...appArgs, limit: 100 }).success).toBe(true);
    });
  });
});
