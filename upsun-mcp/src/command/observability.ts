/**
 * @fileoverview Observability command module for Upsun MCP server.
 *
 * This module provides MCP tools that read the Observability API of an environment: the
 * entrypoint, HTTP traffic, resources and Blackfire server monitoring.
 */

import {
  BlackfireMonitoringApi,
  BlackfirePhpServerCachesRequest,
  BlackfireServerGlobalApplicationsModeEnum,
  BlackfireServerGlobalContextsEnum,
  BlackfireServerGlobalContextsModeEnum,
  BlackfireServerGlobalDistributionCostEnum,
  BlackfireServerGlobalInstancesModeEnum,
  BlackfireServerGlobalKeysEnum,
  BlackfireServerGlobalRequest,
  BlackfireServerTopSpansRequest,
  BlackfireServerTopSpansSortEnum,
  BlackfireServerTransactionsBreakdownBreakdownDimensionEnum,
  BlackfireServerTransactionsBreakdownFrameworksModeEnum,
  BlackfireServerTransactionsBreakdownHostsModeEnum,
  BlackfireServerTransactionsBreakdownHttpHostsModeEnum,
  BlackfireServerTransactionsBreakdownHttpStatusCodesModeEnum,
  BlackfireServerTransactionsBreakdownLanguagesModeEnum,
  BlackfireServerTransactionsBreakdownMethodsModeEnum,
  BlackfireServerTransactionsBreakdownOssModeEnum,
  BlackfireServerTransactionsBreakdownPmuSlotsModeEnum,
  BlackfireServerTransactionsBreakdownRequest,
  BlackfireServerTransactionsBreakdownRuntimesModeEnum,
  BlackfireServerTransactionsBreakdownSortEnum,
  BlackfireServerTransactionsBreakdownTransactionsModeEnum,
  BlackfireServerTransactionsBreakdownWtSlotsModeEnum,
  EntrypointApi,
  HttpMetricsTimelineUrlsApplicationsModeEnum,
  HttpMetricsTimelineUrlsCodeSlotsEnum,
  HttpMetricsTimelineUrlsCodeSlotsModeEnum,
  HttpMetricsTimelineUrlsCodesModeEnum,
  HttpMetricsTimelineUrlsDomainsModeEnum,
  HttpMetricsTimelineUrlsMethodsEnum,
  HttpMetricsTimelineUrlsMethodsModeEnum,
  HttpMetricsTimelineUrlsRequest,
  HttpMetricsTimelineUrlsRequestDurationSlotsEnum,
  HttpMetricsTimelineUrlsRequestDurationSlotsModeEnum,
  HttpTrafficApi,
  ResourcesApi,
  ResourcesByServiceRequest,
  ResourcesOverviewRequest,
  ResourcesSummaryAggsEnum,
  ResourcesSummaryRequest,
  ResourcesSummaryServicesModeEnum,
  ResourcesSummaryTypesEnum,
} from 'upsun-sdk-node';
import { z } from 'zod';
import { McpAdapter } from '../core/adapter.js';
import { Assert, Response, Schema, ToolWrapper } from '../core/helper.js';
import { lean } from '../core/lean.js';
import { createLogger } from '../core/logger.js';
import {
  enumList,
  filterMode,
  rejectArgsOutsideVariant,
  requiredTimeRange,
  stringList,
  toSdkParams,
} from '../core/observabilityArgs.js';

const log = createLogger('MCP:Tool:observability-commands');

const environmentShape = {
  project_id: Schema.projectId(),
  environment_name: Schema.environmentName(),
};

/** Maps the `_links` keys of the entrypoint to the tool that reads them, in tool order. */
const LINK_TOOLS: { tool: string; prefix?: string; keys?: string[] }[] = [
  { tool: 'get-environment-log-overview', keys: ['logs_overview'] },
  { tool: 'query-environment-log', keys: ['logs_query'] },
  { tool: 'get-environment-http-breakdown', prefix: 'http_metrics_timeline_' },
  { tool: 'get-environment-resources', prefix: 'resources_' },
  {
    tool: 'get-environment-server-metrics',
    keys: ['blackfire_server_global', 'blackfire_php_server_caches'],
  },
  { tool: 'get-environment-transactions', keys: ['blackfire_server_transactions_breakdown'] },
  // Top spans come from the same transaction data, which has no link of its own.
  { tool: 'get-environment-top-spans', keys: ['blackfire_server_transactions_breakdown'] },
  { tool: 'list-continuous-profiling-apps', prefix: 'conprof_' },
];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The next-step fields of the entrypoint: service names and the tools that have data. */
export function entrypointNextSteps(result: unknown): {
  services: string[];
  available_tools: string[];
} {
  const links = isObject(result) && isObject(result._links) ? result._links : {};
  const services = isObject(links.resources_by_service)
    ? Object.keys(links.resources_by_service)
    : [];
  const keys = Object.keys(links);
  const available_tools = LINK_TOOLS.filter(({ prefix, keys: linkKeys }) =>
    keys.some(key => (prefix ? key.startsWith(prefix) : linkKeys?.includes(key)))
  ).map(({ tool }) => tool);
  return { services, available_tools };
}

/** `lean()` reaches only the top level, so the `_links` of each transaction are removed here. */
export function leanTransactions(result: unknown): unknown {
  const out = lean(result);
  if (isObject(out) && isObject(out.transactions)) {
    return { ...out, transactions: lean(out.transactions, { itemsKey: 'data' }) };
  }
  return out;
}

const BLACKFIRE_EMPTY_HELP =
  'Blackfire monitoring covers PHP and Python apps. ' +
  'It is on by default in production; for other environments, the organization turns it on ' +
  'at https://blackfire.io/my/organizations (Organization Monitoring Usage). ' +
  'No data while get-environment-http-breakdown shows traffic means monitoring is off or ' +
  'misconfigured: check that page, then contact https://support.blackfire.upsun.com/hc/en-us.';

const serverFilters = {
  grain: z.number().int().optional().describe('Width of a time slot, in seconds.'),
  contexts: enumList(BlackfireServerGlobalContextsEnum, 'Contexts: "web" or "cli".'),
  contexts_mode: filterMode(BlackfireServerGlobalContextsModeEnum, 'contexts'),
  applications: stringList('Application names.'),
  applications_mode: filterMode(BlackfireServerGlobalApplicationsModeEnum, 'applications'),
  instances: stringList('Instance names.'),
  instances_mode: filterMode(BlackfireServerGlobalInstancesModeEnum, 'instances'),
  distribution_cost: z
    .enum(BlackfireServerGlobalDistributionCostEnum)
    .optional()
    .describe('Cost of the distribution: "wt" (wall time) or "pmu" (peak memory).'),
};

const requestFilters = {
  wt_slots: stringList('Wall time slots.'),
  wt_slots_mode: filterMode(BlackfireServerTransactionsBreakdownWtSlotsModeEnum, 'wt_slots'),
  pmu_slots: stringList('Peak memory slots.'),
  pmu_slots_mode: filterMode(BlackfireServerTransactionsBreakdownPmuSlotsModeEnum, 'pmu_slots'),
  http_status_codes: stringList('HTTP status codes.'),
  http_status_codes_mode: filterMode(
    BlackfireServerTransactionsBreakdownHttpStatusCodesModeEnum,
    'http_status_codes'
  ),
  http_hosts: stringList('HTTP hosts.'),
  http_hosts_mode: filterMode(BlackfireServerTransactionsBreakdownHttpHostsModeEnum, 'http_hosts'),
  hosts: stringList('Host names.'),
  hosts_mode: filterMode(BlackfireServerTransactionsBreakdownHostsModeEnum, 'hosts'),
  frameworks: stringList('Frameworks.'),
  frameworks_mode: filterMode(BlackfireServerTransactionsBreakdownFrameworksModeEnum, 'frameworks'),
  languages: stringList('Languages.'),
  languages_mode: filterMode(BlackfireServerTransactionsBreakdownLanguagesModeEnum, 'languages'),
  methods: stringList('HTTP methods.'),
  methods_mode: filterMode(BlackfireServerTransactionsBreakdownMethodsModeEnum, 'methods'),
  runtimes: stringList('Runtimes.'),
  runtimes_mode: filterMode(BlackfireServerTransactionsBreakdownRuntimesModeEnum, 'runtimes'),
  oss: stringList('Operating systems.'),
  oss_mode: filterMode(BlackfireServerTransactionsBreakdownOssModeEnum, 'oss'),
};

const httpBreakdownSchema = z.object({
  ...environmentShape,
  kind: z
    .enum(['urls', 'ips', 'user_agents'])
    .describe('Group the requests by "urls", "ips" or "user_agents".'),
  ...requiredTimeRange,
  limit: z.number().int().optional().describe('Maximum number of groups.'),
  top_hits_count: z.number().int().optional().describe('Number of top hits for each group.'),
  applications: stringList('Application names.'),
  applications_mode: filterMode(HttpMetricsTimelineUrlsApplicationsModeEnum, 'applications'),
  methods: enumList(HttpMetricsTimelineUrlsMethodsEnum, 'HTTP methods.'),
  methods_mode: filterMode(HttpMetricsTimelineUrlsMethodsModeEnum, 'methods'),
  domains: stringList('Domains.'),
  domains_mode: filterMode(HttpMetricsTimelineUrlsDomainsModeEnum, 'domains'),
  code_slots: enumList(HttpMetricsTimelineUrlsCodeSlotsEnum, 'Status code classes, such as "5XX".'),
  code_slots_mode: filterMode(HttpMetricsTimelineUrlsCodeSlotsModeEnum, 'code_slots'),
  codes: stringList('HTTP status codes.'),
  codes_mode: filterMode(HttpMetricsTimelineUrlsCodesModeEnum, 'codes'),
  request_duration_slots: enumList(
    HttpMetricsTimelineUrlsRequestDurationSlotsEnum,
    'Request duration slots, in milliseconds.'
  ),
  request_duration_slots_mode: filterMode(
    HttpMetricsTimelineUrlsRequestDurationSlotsModeEnum,
    'request_duration_slots'
  ),
});

const RESOURCES_VIEW_ARGS = {
  overview: ['aggs', 'types', 'services', 'services_mode'],
  summary: ['aggs', 'types', 'services', 'services_mode'],
  service: ['service', 'aggs', 'types'],
} as const;

const resourcesSchema = z
  .object({
    ...environmentShape,
    view: z
      .enum(['overview', 'summary', 'service'])
      .describe(
        '"overview": resources of all services over time. "summary": aggregated values for each service. ' +
          '"service": resources of one service, with `service`.'
      ),
    ...requiredTimeRange,
    service: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Required with view "service": a name from `services` of get-environment-observability.'
      ),
    aggs: z
      .array(z.enum(ResourcesSummaryAggsEnum))
      .min(1)
      .default(['avg', 'max', 'p95'])
      .describe('Aggregations, such as "avg" or "p95".'),
    types: z
      .array(z.enum(ResourcesSummaryTypesEnum))
      .min(1)
      .default(['cpu', 'memory'])
      .describe('Resource types, such as "cpu" or "memory".'),
    services: stringList('Service names.'),
    services_mode: filterMode(ResourcesSummaryServicesModeEnum, 'services'),
  })
  .superRefine(rejectArgsOutsideVariant('view', RESOURCES_VIEW_ARGS))
  .superRefine((input, ctx) => {
    if (input.view === 'service' && input.service === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['service'],
        message: 'service is required with view "service".',
      });
    }
  });

const SERVER_METRICS_VIEW_ARGS = { global: ['keys'], caches: [] } as const;

const serverMetricsSchema = z
  .object({
    ...environmentShape,
    view: z
      .enum(['global', 'caches'])
      .describe('"global": request metrics over time. "caches": PHP cache metrics.'),
    ...requiredTimeRange,
    keys: enumList(
      BlackfireServerGlobalKeysEnum,
      'With view "global": the metrics to return. Default: all.'
    ),
    ...serverFilters,
  })
  .superRefine(rejectArgsOutsideVariant('view', SERVER_METRICS_VIEW_ARGS));

const transactionsSchema = z.object({
  ...environmentShape,
  ...requiredTimeRange,
  breakdown_dimension: z
    .enum(BlackfireServerTransactionsBreakdownBreakdownDimensionEnum)
    .optional()
    .describe('Dimension of the breakdown: "wt", "pmu" or "stdout".'),
  sort: z.enum(BlackfireServerTransactionsBreakdownSortEnum).optional().describe('Sort order.'),
  breakdown_limit: z.number().int().optional().describe('Maximum number of transactions.'),
  ...serverFilters,
  transactions: stringList('Transaction names.'),
  transactions_mode: filterMode(
    BlackfireServerTransactionsBreakdownTransactionsModeEnum,
    'transactions'
  ),
  ...requestFilters,
  full: Schema.full(),
});

const topSpansSchema = z.object({
  ...environmentShape,
  ...requiredTimeRange,
  transaction: z
    .string()
    .min(1)
    .optional()
    .describe('A `transaction` value from get-environment-transactions.'),
  sort: z.enum(BlackfireServerTopSpansSortEnum).optional().describe('Sort order.'),
  ...serverFilters,
  ...requestFilters,
});

/**
 * Registers the Observability tools with the MCP server:
 * - get-environment-observability: what the environment exposes, and the tools that have data
 * - get-environment-http-breakdown: HTTP traffic grouped by URL, IP or user agent
 * - get-environment-resources: CPU, memory, disk and other resources
 * - get-environment-server-metrics: Blackfire server metrics and PHP caches
 * - get-environment-transactions: the transactions with the highest cost
 * - get-environment-top-spans: the spans with the highest cost
 *
 * @param adapter - The MCP adapter instance to register tools with
 */
export function registerObservability(adapter: McpAdapter): void {
  adapter.server.registerTool(
    'get-environment-observability',
    {
      annotations: { readOnlyHint: true },
      description:
        'Get the Observability entrypoint of an environment: the data retention, `services` ' +
        '(the `service` values of get-environment-resources), and `available_tools` (the ' +
        'Observability tools that have data for this environment). Call it first. ' +
        '`available_tools` never lists the Blackfire profile tools (list-environment-profiles, ' +
        'get-environment-profile-recommendations, get-environment-profile): the entrypoint has ' +
        'no link for them.',
      inputSchema: z.object({ ...environmentShape, full: Schema.full() }),
    },
    ToolWrapper.trace('get-environment-observability', async input => {
      Assert.pathSegments({
        project_id: input.project_id,
        environment_name: input.environment_name,
      });
      log.debug(`Get Observability of Environment ${input.environment_name}`);
      const response = await new EntrypointApi(adapter.client.apiConfig).observabilityEntrypointRaw(
        {
          projectId: input.project_id,
          environmentId: input.environment_name,
        }
      );
      const result = await response.raw.json();
      const body = input.full ? result : lean(result);

      return Response.json({ ...(body as object), ...entrypointNextSteps(result) });
    })
  );

  adapter.server.registerTool(
    'get-environment-http-breakdown',
    {
      annotations: { readOnlyHint: true },
      description:
        'Get the HTTP traffic of an environment over time, grouped by URL, IP or user agent. ' +
        'The router records this traffic for every app, whatever its language: ' +
        'use it as the reference for web traffic. ' +
        'A worker serves no HTTP request, so it has no traffic here.',
      inputSchema: httpBreakdownSchema,
    },
    ToolWrapper.trace('get-environment-http-breakdown', async input => {
      Assert.pathSegments({
        project_id: input.project_id,
        environment_name: input.environment_name,
      });
      log.debug(`Get HTTP ${input.kind} breakdown of Environment ${input.environment_name}`);
      const request = {
        projectId: input.project_id,
        environmentId: input.environment_name,
        ...toSdkParams(input),
      } as HttpMetricsTimelineUrlsRequest;
      const api = new HttpTrafficApi(adapter.client.apiConfig);
      const response =
        input.kind === 'urls'
          ? await api.httpMetricsTimelineUrlsRaw(request)
          : input.kind === 'ips'
            ? await api.httpMetricsTimelineIpsRaw(request)
            : await api.httpMetricsTimelineUserAgentsRaw(request);
      const result = await response.raw.json();

      return Response.json(result);
    })
  );

  adapter.server.registerTool(
    'get-environment-resources',
    {
      annotations: { readOnlyHint: true },
      description:
        'Get the resources (CPU, memory, disk, pressure) of an environment. For view "service", ' +
        'take `service` from `services` of get-environment-observability. Without `types`, the ' +
        'tool reads cpu and memory. Without `aggs`, it reads avg, max and p95.',
      inputSchema: resourcesSchema,
    },
    ToolWrapper.trace('get-environment-resources', async input => {
      Assert.pathSegments({
        project_id: input.project_id,
        environment_name: input.environment_name,
        service: input.service,
      });
      log.debug(`Get resources (${input.view}) of Environment ${input.environment_name}`);
      const request = {
        projectId: input.project_id,
        environmentId: input.environment_name,
        ...toSdkParams(input),
      };
      const api = new ResourcesApi(adapter.client.apiConfig);
      const response =
        input.view === 'overview'
          ? await api.resourcesOverviewRaw(request as ResourcesOverviewRequest)
          : input.view === 'summary'
            ? await api.resourcesSummaryRaw(request as ResourcesSummaryRequest)
            : await api.resourcesByServiceRaw(request as ResourcesByServiceRequest);
      const result = await response.raw.json();

      return Response.json(result);
    })
  );

  adapter.server.registerTool(
    'get-environment-server-metrics',
    {
      annotations: { readOnlyHint: true },
      description:
        'Get the Blackfire server metrics of an environment: wall time, memory, load and ' +
        'requests per minute over time ("global"), or the PHP caches ("caches"). ' +
        BLACKFIRE_EMPTY_HELP,
      inputSchema: serverMetricsSchema,
    },
    ToolWrapper.trace('get-environment-server-metrics', async input => {
      Assert.pathSegments({
        project_id: input.project_id,
        environment_name: input.environment_name,
      });
      log.debug(`Get server metrics (${input.view}) of Environment ${input.environment_name}`);
      const request = {
        projectId: input.project_id,
        environmentId: input.environment_name,
        ...toSdkParams(input),
      };
      const api = new BlackfireMonitoringApi(adapter.client.apiConfig);
      const response =
        input.view === 'global'
          ? await api.blackfireServerGlobalRaw({
              ...request,
              keys: input.keys ?? Object.values(BlackfireServerGlobalKeysEnum),
            } as BlackfireServerGlobalRequest)
          : await api.blackfirePhpServerCachesRaw(request as BlackfirePhpServerCachesRequest);
      const result = await response.raw.json();

      return Response.json(result);
    })
  );

  adapter.server.registerTool(
    'get-environment-transactions',
    {
      annotations: { readOnlyHint: true },
      description:
        'Get the Blackfire transactions of an environment with their cost. Pass a `transaction` ' +
        'value to get-environment-top-spans, list-environment-profiles or ' +
        'get-environment-profile-recommendations. ' +
        BLACKFIRE_EMPTY_HELP,
      inputSchema: transactionsSchema,
    },
    ToolWrapper.trace('get-environment-transactions', async input => {
      Assert.pathSegments({
        project_id: input.project_id,
        environment_name: input.environment_name,
      });
      log.debug(`Get transactions of Environment ${input.environment_name}`);
      const response = await new BlackfireMonitoringApi(
        adapter.client.apiConfig
      ).blackfireServerTransactionsBreakdownRaw({
        projectId: input.project_id,
        environmentId: input.environment_name,
        ...toSdkParams(input),
      } as BlackfireServerTransactionsBreakdownRequest);
      const result = await response.raw.json();

      return Response.json(input.full ? result : leanTransactions(result));
    })
  );

  adapter.server.registerTool(
    'get-environment-top-spans',
    {
      annotations: { readOnlyHint: true },
      description:
        'Get the Blackfire spans with the highest cost in an environment. To see the spans of ' +
        'one transaction, take `transaction` from get-environment-transactions.',
      inputSchema: topSpansSchema,
    },
    ToolWrapper.trace('get-environment-top-spans', async input => {
      Assert.pathSegments({
        project_id: input.project_id,
        environment_name: input.environment_name,
      });
      log.debug(`Get top spans of Environment ${input.environment_name}`);
      const { transaction, ...rest } = input;
      const response = await new BlackfireMonitoringApi(
        adapter.client.apiConfig
      ).blackfireServerTopSpansRaw({
        projectId: input.project_id,
        environmentId: input.environment_name,
        ...toSdkParams(rest),
        ...(transaction === undefined ? {} : { transactions: [transaction] }),
      } as BlackfireServerTopSpansRequest);
      const result = await response.raw.json();

      return Response.json(result);
    })
  );
}
