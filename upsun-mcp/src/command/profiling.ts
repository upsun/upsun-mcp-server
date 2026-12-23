/**
 * @fileoverview Blackfire profiling command module for Upsun MCP server.
 *
 * This module provides MCP tools that read the Blackfire profiles of an environment and the
 * recommendations that point to them.
 */

import {
  BlackfireProfilesListIsPublicEnum,
  BlackfireProfilesListSortByEnum,
  BlackfireProfilesListSortOrderEnum,
  BlackfireProfilesListStatusCodeEnum,
  BlackfireProfilingApi,
  FilterSelect,
  Mode,
} from 'upsun-sdk-node';
import { z } from 'zod';
import { McpAdapter } from '../core/adapter.js';
import { Assert, Response, Schema, ToolWrapper } from '../core/helper.js';
import { lean } from '../core/lean.js';
import { createLogger } from '../core/logger.js';
import {
  dateTimeString,
  filterMode,
  optionalTimeRange,
  stringList,
} from '../core/observabilityArgs.js';

const log = createLogger('MCP:Tool:profiling-commands');

const environmentShape = {
  project_id: Schema.projectId(),
  environment_name: Schema.environmentName(),
};

const transactionArg = z
  .string()
  .min(1)
  .optional()
  .describe('A `transaction` value from get-environment-transactions.');

const SELECT_FILTERS = ['owner', 'languages', 'frameworks'] as const;

const listProfilesSchema = z.object({
  ...environmentShape,
  transaction: transactionArg,
  page: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('Page number. The response gives `page` and `pages`.'),
  items_per_page: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('Number of profiles on each page, from 1 to 100.'),
  url: z.string().optional().describe('Profiled URL.'),
  is_auto: z.boolean().optional().describe('true: only automatic profiles.'),
  is_public: z.enum(BlackfireProfilesListIsPublicEnum).optional().describe('"true" or "false".'),
  sort_by: z.enum(BlackfireProfilesListSortByEnum).optional().describe('Sort field.'),
  sort_order: z.enum(BlackfireProfilesListSortOrderEnum).optional().describe('"asc" or "desc".'),
  start_date: dateTimeString(
    'Profiles made at or after this RFC 3339 date-time, for example 2026-12-15T09:27:03Z.'
  ).optional(),
  end_date: dateTimeString(
    'Profiles made at or before this RFC 3339 date-time, for example 2026-12-15T09:27:03Z.'
  ).optional(),
  status_code: z.enum(BlackfireProfilesListStatusCodeEnum).optional().describe('Profile status.'),
  owner: stringList('Profile owners.'),
  owner_mode: filterMode(Mode, 'owner'),
  languages: stringList('Languages.'),
  languages_mode: filterMode(Mode, 'languages'),
  frameworks: stringList('Frameworks.'),
  frameworks_mode: filterMode(Mode, 'frameworks'),
  full: Schema.full(),
});

type ListProfilesInput = z.infer<typeof listProfilesSchema>;

function toFilterSelect(
  values: string[] | undefined,
  mode: Mode | undefined
): FilterSelect | undefined {
  if (values === undefined) {
    return undefined;
  }
  return mode === undefined ? { values } : { values, mode };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Adds `blackfire_url` (the `_links.graph_url.href` of each profile) to each profile, and removes
 * the `_links` of each profile when `full` is false.
 */
export function profilesWithUrl(result: unknown, full: boolean): unknown {
  if (!isObject(result) || !Array.isArray(result.profiles)) {
    return full ? result : lean(result);
  }
  const profiles = result.profiles.map(profile => {
    if (!isObject(profile)) {
      return profile;
    }
    const links = isObject(profile._links) ? profile._links : {};
    const graph = isObject(links.graph_url) ? links.graph_url : {};
    return { ...profile, blackfire_url: graph.href };
  });
  const body = { ...result, profiles };
  return full ? body : lean(body, { itemsKey: 'profiles' });
}

/**
 * Registers the Blackfire profiling tools with the MCP server:
 * - list-environment-profiles: the Blackfire profiles of an environment
 * - get-environment-profile-recommendations: recommendations, each with its profile
 * - get-environment-profile: one profile
 *
 * @param adapter - The MCP adapter instance to register tools with
 */
export function registerProfiling(adapter: McpAdapter): void {
  adapter.server.registerTool(
    'list-environment-profiles',
    {
      annotations: { readOnlyHint: true },
      description:
        'List the Blackfire profiles of an environment. Pass the `uuid` of a profile to ' +
        'get-environment-profile. `blackfire_url` opens the profile in Blackfire. When `page` is ' +
        'less than `pages`, call again with the next `page`.',
      inputSchema: listProfilesSchema,
    },
    ToolWrapper.trace('list-environment-profiles', async (input: ListProfilesInput) => {
      Assert.pathSegments({
        project_id: input.project_id,
        environment_name: input.environment_name,
      });
      log.debug(`List profiles of Environment ${input.environment_name}`);
      const filters = Object.fromEntries(
        SELECT_FILTERS.map(name => [name, toFilterSelect(input[name], input[`${name}_mode`])])
      );
      const response = await new BlackfireProfilingApi(
        adapter.client.apiConfig
      ).blackfireProfilesListRaw({
        projectId: input.project_id,
        environmentId: input.environment_name,
        transaction: input.transaction,
        page: input.page,
        itemsPerPage: input.items_per_page,
        url: input.url,
        isAuto: input.is_auto,
        isPublic: input.is_public,
        sortBy: input.sort_by,
        sortOrder: input.sort_order,
        startDate: input.start_date === undefined ? undefined : new Date(input.start_date),
        endDate: input.end_date === undefined ? undefined : new Date(input.end_date),
        statusCode: input.status_code,
        ...filters,
      });
      const result = await response.raw.json();

      return Response.json(profilesWithUrl(result, input.full ?? false));
    })
  );

  adapter.server.registerTool(
    'get-environment-profile-recommendations',
    {
      annotations: { readOnlyHint: true },
      description:
        'Get the Blackfire recommendations of an environment. Pass the `profile_uuid` of a ' +
        'recommendation as `uuid` to get-environment-profile.',
      inputSchema: z.object({
        ...environmentShape,
        ...optionalTimeRange,
        transaction: transactionArg,
        limit: z.number().int().optional().describe('Maximum number of recommendations.'),
        full: Schema.full(),
      }),
    },
    ToolWrapper.trace('get-environment-profile-recommendations', async input => {
      Assert.pathSegments({
        project_id: input.project_id,
        environment_name: input.environment_name,
      });
      log.debug(`Get profile recommendations of Environment ${input.environment_name}`);
      const response = await new BlackfireProfilingApi(
        adapter.client.apiConfig
      ).blackfireProfilesRecommendationsRaw({
        projectId: input.project_id,
        environmentId: input.environment_name,
        from: input.from,
        to: input.to,
        transaction: input.transaction,
        limit: input.limit,
      });
      const result = await response.raw.json();

      return Response.json(input.full ? result : lean(result, { itemsKey: 'recommendations' }));
    })
  );

  adapter.server.registerTool(
    'get-environment-profile',
    {
      annotations: { readOnlyHint: true },
      description:
        'Get one Blackfire profile: its summary ("profile"), its call graph ("graph"), its ' +
        'timeline ("timeline") or its subprofiles ("subprofiles").',
      inputSchema: z.object({
        ...environmentShape,
        uuid: z
          .string()
          .min(1)
          .describe(
            'A `uuid` from list-environment-profiles, or a `profile_uuid` from ' +
              'get-environment-profile-recommendations.'
          ),
        view: z.enum(['profile', 'graph', 'timeline', 'subprofiles']),
      }),
    },
    ToolWrapper.trace('get-environment-profile', async input => {
      Assert.pathSegments({
        project_id: input.project_id,
        environment_name: input.environment_name,
        uuid: input.uuid,
      });
      log.debug(`Get profile ${input.uuid} (${input.view})`);
      const request = {
        projectId: input.project_id,
        environmentId: input.environment_name,
        uuid: input.uuid,
      };
      const api = new BlackfireProfilingApi(adapter.client.apiConfig);
      const response =
        input.view === 'profile'
          ? await api.blackfireProfileProfileRaw(request)
          : input.view === 'graph'
            ? await api.blackfireProfileGraphRaw(request)
            : input.view === 'timeline'
              ? await api.blackfireProfileTimelineRaw(request)
              : await api.blackfireProfileSubprofilesRaw(request);
      const result = await response.raw.json();

      return Response.json(result);
    })
  );
}
