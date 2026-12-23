/**
 * @fileoverview Continuous profiling command module for Upsun MCP server.
 *
 * This module provides MCP tools that read the continuous profiling data of an environment, and
 * that summarize a merged profile as its top functions.
 */

import {
  ContinuousProfilingApi,
  GetApplicationMerge200Response,
  GetApplicationMergeProbeVersionModeEnum,
  GetApplicationMergeProfileTypeEnum,
  GetApplicationMergeRuntimeArchModeEnum,
  GetApplicationMergeRuntimeModeEnum,
  GetApplicationMergeRuntimeOsModeEnum,
  GetApplicationMergeRuntimeVersionModeEnum,
  GetApplicationTimelineRequest,
} from 'upsun-sdk-node';
import { z } from 'zod';
import { McpAdapter } from '../core/adapter.js';
import { Assert, Response, Schema, ToolWrapper } from '../core/helper.js';
import { createLogger } from '../core/logger.js';
import {
  filterMode,
  optionalTimeRange,
  stringList,
  toSdkParams,
} from '../core/observabilityArgs.js';

const log = createLogger('MCP:Tool:continuous-profiling-commands');

const MERGE_LIMIT_DEFAULT = 20;
const LINES_PER_FUNCTION = 3;

const environmentShape = {
  project_id: Schema.projectId(),
  environment_name: Schema.environmentName(),
};

const appShape = {
  ...environmentShape,
  app: z
    .string()
    .min(1)
    .describe(
      'A key of `applications` from list-continuous-profiling-apps. It can differ from the ' +
        'application name of the deployment.'
    ),
  profile_type: z
    .enum(GetApplicationMergeProfileTypeEnum)
    .optional()
    .describe('A key of `profile_types` of the app in list-continuous-profiling-apps.'),
  ...optionalTimeRange,
  runtime: stringList('Runtimes. Take the values from get-continuous-profiling-filters.'),
  runtime_mode: filterMode(GetApplicationMergeRuntimeModeEnum, 'runtime'),
  runtime_version: stringList('Runtime versions.'),
  runtime_version_mode: filterMode(GetApplicationMergeRuntimeVersionModeEnum, 'runtime_version'),
  runtime_arch: stringList('Runtime architectures.'),
  runtime_arch_mode: filterMode(GetApplicationMergeRuntimeArchModeEnum, 'runtime_arch'),
  runtime_os: stringList('Runtime operating systems.'),
  runtime_os_mode: filterMode(GetApplicationMergeRuntimeOsModeEnum, 'runtime_os'),
  probe_version: stringList('Probe versions.'),
  probe_version_mode: filterMode(GetApplicationMergeProbeVersionModeEnum, 'probe_version'),
};

const APP_HELP =
  'Take `app` from the `applications` keys of list-continuous-profiling-apps, and ' +
  '`profile_type` from the `profile_types` keys of that app. ' +
  'Take filter values from get-continuous-profiling-filters.';

/** One function of a merged profile: its cost, and the lines with the highest `self`. */
export interface ProfileFunction {
  name: string;
  filename?: string | null;
  self: number;
  total: number;
  lines?: { line: number; self: number }[];
}

export interface ProfileSummary {
  units: string;
  total: number;
  coverage: number;
  functions: ProfileFunction[];
}

interface Frame {
  key: string;
  name: string;
  filename?: string | null;
  line?: number;
}

/** Each name is a JSON string `{"filename","name","line"}`; any other string is the name. */
function parseFrame(raw: string): Frame {
  try {
    const frame: unknown = JSON.parse(raw);
    if (typeof frame === 'object' && frame !== null && typeof (frame as Frame).name === 'string') {
      const { name, filename, line } = frame as Frame;
      return {
        key: JSON.stringify([filename ?? null, name]),
        name,
        filename: filename ?? null,
        line: typeof line === 'number' ? line : undefined,
      };
    }
  } catch {
    // A name that is not JSON is used as it is.
  }
  return { key: JSON.stringify([raw]), name: raw };
}

interface Node {
  start: number;
  end: number;
  key: string | null;
  parent: Node | null;
}

/**
 * Summarizes a flamebearer "single" profile as its functions with the highest `self`.
 *
 * Each level holds groups of 4 numbers `[offset delta, total, self, name index]`. The offset of a
 * node is the delta plus the end of the previous node of the same level. Level 0 is the root frame,
 * which is skipped. A node adds to the `total` of its function only when no ancestor node has the
 * same function, so recursion counts once.
 */
export function summarizeFlamebearer(
  data: GetApplicationMerge200Response,
  limit: number
): ProfileSummary {
  const { names, levels, numTicks } = data.flamebearer;
  const frames = names.map(parseFrame);
  const functions = new Map<
    string,
    { frame: Frame; self: number; total: number; lines: Map<number, number> }
  >();

  let previousLevel: Node[] = [];
  levels.forEach((level, depth) => {
    const nodes: Node[] = [];
    let end = 0;
    let parentIndex = 0;
    for (let i = 0; i + 3 < level.length; i += 4) {
      const start = end + level[i];
      const total = level[i + 1];
      const self = level[i + 2];
      end = start + total;

      while (parentIndex < previousLevel.length - 1 && previousLevel[parentIndex].end <= start) {
        parentIndex++;
      }
      const parent = previousLevel[parentIndex] ?? null;

      if (depth === 0) {
        nodes.push({ start, end, key: null, parent: null });
        continue;
      }
      const frame = frames[level[i + 3]];
      nodes.push({ start, end, key: frame.key, parent });

      let fn = functions.get(frame.key);
      if (!fn) {
        fn = { frame, self: 0, total: 0, lines: new Map() };
        functions.set(frame.key, fn);
      }
      fn.self += self;
      if (frame.line !== undefined && self > 0) {
        fn.lines.set(frame.line, (fn.lines.get(frame.line) ?? 0) + self);
      }
      let ancestor: Node | null = parent;
      while (ancestor && ancestor.key !== frame.key) {
        ancestor = ancestor.parent;
      }
      if (!ancestor) {
        fn.total += total;
      }
    }
    previousLevel = nodes;
  });

  const sorted = [...functions.values()].sort(
    (a, b) =>
      b.self - a.self ||
      b.total - a.total ||
      (a.frame.name < b.frame.name ? -1 : a.frame.name > b.frame.name ? 1 : 0)
  );
  const top = sorted.slice(0, limit);
  const allSelf = sorted.reduce((sum, fn) => sum + fn.self, 0);
  const topSelf = top.reduce((sum, fn) => sum + fn.self, 0);

  return {
    units: data.metadata.units,
    total: numTicks,
    coverage: allSelf === 0 ? 0 : Math.round((topSelf / allSelf) * 100) / 100,
    functions: top.map(({ frame, self, total, lines }) => {
      const fn: ProfileFunction = { name: frame.name, self, total };
      if (frame.filename !== undefined) {
        fn.filename = frame.filename;
        fn.lines = [...lines]
          .sort(([lineA, selfA], [lineB, selfB]) => selfB - selfA || lineA - lineB)
          .slice(0, LINES_PER_FUNCTION)
          .map(([line, lineSelf]) => ({ line, self: lineSelf }));
      }
      return fn;
    }),
  };
}

/**
 * Registers the continuous profiling tools with the MCP server:
 * - list-continuous-profiling-apps: the applications that send profiling data
 * - get-continuous-profiling-filters: the filter values of an application
 * - get-continuous-profiling-timeline: the profiling timeline of an application
 * - get-continuous-profiling-merge: the top functions of the merged profile, or its DOT graph
 *
 * @param adapter - The MCP adapter instance to register tools with
 */
export function registerContinuousProfiling(adapter: McpAdapter): void {
  const appRequest = (input: Record<string, unknown>): GetApplicationTimelineRequest => {
    Assert.pathSegments({
      project_id: input.project_id,
      environment_name: input.environment_name,
      app: input.app,
    });
    return {
      projectId: input.project_id,
      envId: input.environment_name,
      ...toSdkParams(input),
    } as GetApplicationTimelineRequest;
  };

  adapter.server.registerTool(
    'list-continuous-profiling-apps',
    {
      annotations: { readOnlyHint: true },
      description:
        'List the applications that send continuous profiling data, with their profile types. ' +
        'Pass a key of `applications` as `app`, and a key of its `profile_types` as ' +
        '`profile_type`, to the other continuous profiling tools. ' +
        'PHP, Python, Rust and Java apps send data with no setup; ' +
        'Go, Node.js and Ruby apps need the profiler library in the app. ' +
        'An app with HTTP traffic that is missing here is misconfigured or below the minimum ' +
        'runtime version: see ' +
        'https://developer.upsun.com/docs/observability/application-metrics/<lang>.md ' +
        '(php, python, rust, java, go, nodejs, ruby).',
      inputSchema: z.object({ ...environmentShape, ...optionalTimeRange }),
    },
    ToolWrapper.trace('list-continuous-profiling-apps', async input => {
      Assert.pathSegments({
        project_id: input.project_id,
        environment_name: input.environment_name,
      });
      log.debug(`List continuous profiling apps of Environment ${input.environment_name}`);
      const response = await new ContinuousProfilingApi(
        adapter.client.apiConfig
      ).listApplicationsRaw({
        projectId: input.project_id,
        envId: input.environment_name,
        from: input.from,
        to: input.to,
      });
      const result = await response.raw.json();

      return Response.json(result);
    })
  );

  adapter.server.registerTool(
    'get-continuous-profiling-filters',
    {
      annotations: { readOnlyHint: true },
      description:
        'Get the filter values (runtime, versions, architecture, OS, probe version) of the ' +
        'continuous profiling data of an application. ' +
        APP_HELP,
      inputSchema: z.object(appShape),
    },
    ToolWrapper.trace('get-continuous-profiling-filters', async input => {
      log.debug(`Get continuous profiling filters of app ${input.app}`);
      const response = await new ContinuousProfilingApi(
        adapter.client.apiConfig
      ).getApplicationFilterRaw(appRequest(input));
      const result = await response.raw.json();

      return Response.json(result);
    })
  );

  adapter.server.registerTool(
    'get-continuous-profiling-timeline',
    {
      annotations: { readOnlyHint: true },
      description: 'Get the continuous profiling timeline of an application. ' + APP_HELP,
      inputSchema: z.object(appShape),
    },
    ToolWrapper.trace('get-continuous-profiling-timeline', async input => {
      log.debug(`Get continuous profiling timeline of app ${input.app}`);
      const response = await new ContinuousProfilingApi(
        adapter.client.apiConfig
      ).getApplicationTimelineRaw(appRequest(input));
      const result = await response.raw.json();

      return Response.json(result);
    })
  );

  adapter.server.registerTool(
    'get-continuous-profiling-merge',
    {
      annotations: { readOnlyHint: true },
      description:
        'Merge the continuous profiling data of an application. With out "flamebearerv2" ' +
        '(default), get the functions with the highest `self` cost, the 3 lines with the ' +
        'highest `self` of each function, and `coverage`: the share of all `self` cost that the ' +
        'returned functions hold. When `coverage` is low, call again with a higher `limit`. ' +
        'With out "dot", get the call graph as DOT text. ' +
        APP_HELP,
      inputSchema: z.object({
        ...appShape,
        out: z
          .enum(['flamebearerv2', 'dot'])
          .optional()
          .describe('"flamebearerv2" (default): the top functions. "dot": the DOT call graph.'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe(`Number of functions to return. Default: ${MERGE_LIMIT_DEFAULT}.`),
      }),
    },
    ToolWrapper.trace('get-continuous-profiling-merge', async input => {
      Assert.pathSegments({
        project_id: input.project_id,
        environment_name: input.environment_name,
        app: input.app,
      });
      log.debug(`Merge continuous profiling data of app ${input.app}`);
      const { project_id, environment_name, app, limit, ...rest } = input;
      const params = toSdkParams({ ...rest, out: rest.out ?? 'flamebearerv2' });
      const result = await adapter.client.continuousProfiling.merge(
        project_id,
        environment_name,
        app,
        params
      );

      if (result.format === 'dot') {
        return Response.text(result.data);
      }
      if (result.format === 'flamebearerv2') {
        return Response.json(summarizeFlamebearer(result.data, limit ?? MERGE_LIMIT_DEFAULT));
      }
      throw new Error(`Unexpected merge format: ${result.format}`);
    })
  );
}
