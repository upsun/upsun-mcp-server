/**
 * @fileoverview Log command module for Upsun MCP server.
 *
 * This module provides MCP tools that read the logs of an environment through
 * the Observability API: a severity overview and a paginated log query.
 */

import {
  LogsApi,
  LogsOverviewRequest,
  LogsQueryLogKindsEnum,
  LogsQueryOrderEnum,
  LogsQuerySeveritiesEnum,
  LogsQuerySeveritiesModeEnum,
} from 'upsun-sdk-node';
import { z } from 'zod';
import { McpAdapter } from '../core/adapter.js';
import { Response, Schema, ToolWrapper } from '../core/helper.js';
import { lean } from '../core/lean.js';
import { createLogger } from '../core/logger.js';

const log = createLogger('MCP:Tool:log-commands');

const FILTER_HELP =
  'Each list filter needs its `<name>_mode`: "1" includes only the listed values, "-1" excludes them.';

const LOG_FACTS =
  ' An app crash or stack trace often has severity INFO, one line per row:' +
  ' do not filter on ERROR alone to find crashes.' +
  ' At most 45 days between `from` and `to`.' +
  ' At most 45 values in a filter list: the API ignores the others with no error.';

// Remove when OBS-2737 ships.
const TIME_SERIES_GAP =
  ' The `filters` counts are exact. The time series can miss rows on a window of 14 days' +
  ' or more: use the `filters` counts for totals.';

function filterMode(name: string): z.ZodOptional<z.ZodEnum<typeof LogsQuerySeveritiesModeEnum>> {
  return z
    .enum(LogsQuerySeveritiesModeEnum)
    .optional()
    .describe(
      `Required with the ${name} list: "1" includes only the listed ${name}, "-1" excludes them.`
    );
}

function stringFilter(description: string): z.ZodOptional<z.ZodArray<z.ZodString>> {
  return z.array(z.string()).min(1).optional().describe(description);
}

const logFilterShape = {
  project_id: Schema.projectId(),
  environment_name: Schema.environmentName(),
  from: z.number().int().describe('Start of the time range, as a Unix timestamp in seconds.'),
  to: z.number().int().describe('End of the time range, as a Unix timestamp in seconds.'),
  severities: z.array(z.enum(LogsQuerySeveritiesEnum)).min(1).optional(),
  severities_mode: filterMode('severities'),
  services: stringFilter('Service names.'),
  services_mode: filterMode('services'),
  instances: stringFilter('Instance names.'),
  instances_mode: filterMode('instances'),
  hosts: stringFilter('Host names.'),
  hosts_mode: filterMode('hosts'),
  commands: stringFilter('Command names.'),
  commands_mode: filterMode('commands'),
  units: stringFilter('Unit names.'),
  units_mode: filterMode('units'),
  container_ids: stringFilter('Container IDs.'),
  container_ids_mode: filterMode('container IDs'),
  container_images: stringFilter('Container images.'),
  container_images_mode: filterMode('container images'),
  log_kinds: z
    .array(z.enum(LogsQueryLogKindsEnum))
    .min(1)
    .optional()
    .describe(
      'Log kinds. When not set, the API returns all log kinds: ' +
        '"access" (the router and web server requests), "application" (what the app writes), ' +
        '"cron", "deployment" (build and deploy), "platform" (the container and system ' +
        'services, for example restarts and out-of-memory kills).'
    ),
  log_kinds_mode: filterMode('log kinds'),
  full: Schema.full(),
};

type LogFilterInput = z.infer<z.ZodObject<typeof logFilterShape>>;

const LIST_FILTERS = [
  'severities',
  'services',
  'instances',
  'hosts',
  'commands',
  'units',
  'container_ids',
  'container_images',
  'log_kinds',
] as const;

function toSdkRequest(input: LogFilterInput): LogsOverviewRequest {
  // The API excludes the listed values when the mode is absent, which is the opposite of what a caller usually means.
  for (const name of LIST_FILTERS) {
    if (input[name] !== undefined && input[`${name}_mode`] === undefined) {
      throw new Error(
        `${name}_mode is required with ${name}: "1" includes only the listed values, "-1" excludes them.`
      );
    }
  }

  return {
    projectId: input.project_id,
    environmentId: input.environment_name,
    from: input.from,
    to: input.to,
    severities: input.severities,
    severitiesMode: input.severities_mode,
    services: input.services,
    servicesMode: input.services_mode,
    instances: input.instances,
    instancesMode: input.instances_mode,
    hosts: input.hosts,
    hostsMode: input.hosts_mode,
    commands: input.commands,
    commandsMode: input.commands_mode,
    units: input.units,
    unitsMode: input.units_mode,
    containerIds: input.container_ids,
    containerIdsMode: input.container_ids_mode,
    containerImages: input.container_images,
    containerImagesMode: input.container_images_mode,
    logKinds: input.log_kinds,
    logKindsMode: input.log_kinds_mode,
  };
}

const LOG_ROW_FIELDS = [
  'datetime',
  'severity',
  'log_kind',
  'service',
  'unit',
  'instance',
  'command',
  'container_image',
  'content',
] as const;

type LogRow = Record<string, unknown>;

function isLogRow(value: unknown): value is LogRow {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function compactRow(row: LogRow): LogRow {
  const out: LogRow = {};
  for (const field of LOG_ROW_FIELDS) {
    if (field in row) {
      out[field] = row[field];
    }
  }
  return out;
}

function compactBody(body: unknown): unknown {
  if (!isLogRow(body) || !Array.isArray(body.data) || !body.data.every(isLogRow)) {
    throw new Error(
      'Unexpected log query response: `data` is not a list of entries. Set `full: true` to see the raw response.'
    );
  }
  return { ...body, data: body.data.map(compactRow) };
}

/**
 * Registers the log tools with the MCP server:
 * - get-environment-log-overview: severity counts per time slot of an environment
 * - query-environment-log: log entries of an environment, 100 per page
 *
 * @param adapter - The MCP adapter instance to register tools with
 */
export function registerLog(adapter: McpAdapter): void {
  log.info('Register Log Handlers');

  adapter.server.registerTool(
    'get-environment-log-overview',
    {
      annotations: { readOnlyHint: true },
      description:
        'Get the log severity counts per time slot of an environment, and the values that each filter accepts. ' +
        FILTER_HELP +
        LOG_FACTS +
        TIME_SERIES_GAP,
      inputSchema: logFilterShape,
    },
    ToolWrapper.trace('get-environment-log-overview', async input => {
      log.debug(
        `Get Log Overview of Environment ${input.environment_name} in Project ${input.project_id}`
      );
      // The Raw response keeps the API keys; the plain method renames them.
      const response = await new LogsApi(adapter.client.apiConfig).logsOverviewRaw(
        toSdkRequest(input)
      );
      const result = await response.raw.json();

      return Response.json(input.full ? result : lean(result, { itemsKey: 'data' }));
    })
  );

  adapter.server.registerTool(
    'query-environment-log',
    {
      annotations: { readOnlyHint: true },
      description:
        'Get the log entries of an environment. Each page has 100 entries. ' +
        'When `_has_more_results` is true, pass `_cursor` as `cursor` to get the next page. ' +
        `Each entry has only ${LOG_ROW_FIELDS.join(', ')}. ` +
        'Set `full: true` to get all the fields of each entry, such as cursor, host, container_id, context, infrastructure_tags and metadata. ' +
        FILTER_HELP +
        LOG_FACTS,
      inputSchema: {
        ...logFilterShape,
        cursor: z
          .string()
          .optional()
          .describe('Cursor of the next page: the `_cursor` value of the previous response.'),
        order: z
          .enum(LogsQueryOrderEnum)
          .optional()
          .describe('"DESC" (newest first) or "ASC". Default: "DESC".'),
      },
    },
    ToolWrapper.trace('query-environment-log', async input => {
      log.debug(
        `Query Logs of Environment ${input.environment_name} in Project ${input.project_id}`
      );
      const response = await new LogsApi(adapter.client.apiConfig).logsQueryRaw({
        ...toSdkRequest(input),
        cursor: input.cursor,
        order: input.order,
      });
      const result = await response.raw.json();

      return Response.json(input.full ? result : compactBody(result));
    })
  );
}
