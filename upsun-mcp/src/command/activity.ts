/**
 * @fileoverview Activity management command module for Upsun MCP server.
 *
 * This module provides MCP tools for managing Upsun activities, which represent
 * deployment operations, builds, and other asynchronous tasks within the platform.
 * Activities can be monitored, cancelled, and their logs can be retrieved for
 * debugging and monitoring purposes.
 */

import { BaseAPI, Configuration, HTTPQuery } from 'upsun-sdk-node';
import { z } from 'zod';
import { McpAdapter } from '../core/adapter.js';
import { createLogger } from '../core/logger.js';

// Create logger for activity operations
const log = createLogger('MCP:Tool:activity-commands');
import { Assert, Response, Schema, ToolWrapper } from '../core/helper.js';
import { lean } from '../core/lean.js';

// The log endpoint streams until the activity ends, so a running activity would block the tool.
export const ACTIVITY_LOG_TIMEOUT_MS = 10_000;

// Bounds the request until its headers; a stalled upstream fails instead of hanging. The token fetch is not bounded.
export const ACTIVITY_LOG_HEADERS_TIMEOUT_MS = 30_000;

export const ACTIVITY_LOG_INCOMPLETE_NOTE =
  `\n[Incomplete log: the log stream did not end within ${ACTIVITY_LOG_TIMEOUT_MS / 1000} s. ` +
  'The activity can still be running, or its log is too long to read in this time. ' +
  'Call this tool again after the activity ends to get the full log.]\n';

type ActivityLogRecord = { _id: number; seal?: true; data?: { message?: string } };

// BaseAPI.request does not add the bearer token: a direct request must set it.
async function authorizationHeaders(configuration: Configuration): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  if (configuration.accessToken) {
    const token = await configuration.accessToken('BearerAuth', []);
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
  }
  return headers;
}

type ActivityListFilters = {
  environmentName?: string;
  type?: string[];
  count?: number;
  startsAt?: string;
};

// SDK 0.8.0 sends no query parameter on the activity list routes.
class ActivityListApi extends BaseAPI {
  async list(projectId: string, filters: ActivityListFilters): Promise<unknown> {
    const { environmentName, type, count, startsAt } = filters;
    let path = `/projects/${encodeURIComponent(projectId)}`;
    // An agent can send "" to mean no environment; it would build `environments//activities`.
    if (environmentName) {
      path += `/environments/${encodeURIComponent(environmentName)}`;
    }
    path += '/activities';

    // The SDK sends an undefined value as "undefined" and an empty array as "type=".
    const query: HTTPQuery = {};
    if (type?.length) {
      query.type = type;
    }
    if (count !== undefined) {
      query.count = count;
    }
    if (startsAt !== undefined) {
      query.starts_at = startsAt;
    }

    const response = await this.request({
      path,
      method: 'GET',
      headers: await authorizationHeaders(this.configuration),
      query,
    });
    return response.json();
  }
}

// SDK 0.8.0 has no method for this endpoint, and activities.log() throws.
class ActivityLogApi extends BaseAPI {
  async fetchLog(projectId: string, activityId: string): Promise<globalThis.Response> {
    const headers = await authorizationHeaders(this.configuration);
    // The signal is never aborted after the headers: an abort would put the body in an error state.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ACTIVITY_LOG_HEADERS_TIMEOUT_MS);
    try {
      return await this.request(
        {
          path: `/projects/${encodeURIComponent(projectId)}/activities/${encodeURIComponent(activityId)}/log`,
          method: 'GET',
          headers,
        },
        { signal: controller.signal }
      );
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(
          `The activity log request got no response within ${ACTIVITY_LOG_HEADERS_TIMEOUT_MS / 1000} s`,
          { cause: error }
        );
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Returns the message of a JSON-lines log record, or null for the final seal record.
 */
function parseLogRecord(line: string): string | null {
  // The line holds the customer's build output: no error message or cause quotes it.
  let record: ActivityLogRecord;
  try {
    record = JSON.parse(line) as ActivityLogRecord;
  } catch {
    throw new Error('Activity log record is not JSON');
  }
  if (record.seal) {
    return null;
  }
  if (typeof record.data?.message !== 'string') {
    throw new Error('Unexpected activity log record: no data.message');
  }
  return record.data.message;
}

/**
 * Returns a copy of apiConfig whose fetch records each raw response in rawResponses.
 * A post middleware (the UpsunClient auth retry) makes the SDK return a clone of the raw
 * response; the clone shares the connection, which closes only when both bodies are cancelled.
 */
function recordingConfig(
  apiConfig: Configuration,
  rawResponses: globalThis.Response[]
): Configuration {
  const fetchApi = apiConfig.fetchApi ?? fetch;
  return new Configuration({
    basePath: apiConfig.basePath,
    accessToken: apiConfig.accessToken,
    middleware: apiConfig.middleware,
    headers: apiConfig.headers,
    credentials: apiConfig.credentials,
    fetchApi: async (url, init): Promise<globalThis.Response> => {
      const rawResponse = await fetchApi(url, init);
      rawResponses.push(rawResponse);
      return rawResponse;
    },
  });
}

/**
 * Reads the activity log stream until its seal record. When the body does not end within
 * ACTIVITY_LOG_TIMEOUT_MS after the headers, returns the messages read so far followed by
 * ACTIVITY_LOG_INCOMPLETE_NOTE.
 */
export async function readActivityLog(
  apiConfig: Configuration,
  projectId: string,
  activityId: string
): Promise<string> {
  const rawResponses: globalThis.Response[] = [];
  const response = await new ActivityLogApi(recordingConfig(apiConfig, rawResponses)).fetchLog(
    projectId,
    activityId
  );
  if (!response.body) {
    throw new Error('Activity log response has no body');
  }
  const reader = response.body.getReader();
  // Cancelling every body closes the upstream connection. An abort signal would error the body,
  // and the cancel promise would then reject with no handler.
  const release = async (): Promise<void> => {
    const unreadBodies = rawResponses
      .filter(raw => raw !== response && raw.body && !raw.body.locked)
      .map(raw => raw.body!.cancel());
    const results = await Promise.allSettled([reader.cancel(), ...unreadBodies]);
    for (const result of results) {
      if (result.status === 'rejected') {
        log.warn(`Cannot release the activity log stream: ${result.reason}`);
      }
    }
  };
  let timedOut = false;
  // The timer starts after the headers: only an open log stream gives an incomplete log.
  const timer = setTimeout(() => {
    timedOut = true;
    void release();
  }, ACTIVITY_LOG_TIMEOUT_MS);
  const messages: string[] = [];

  try {
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = done ? '' : (lines.pop() ?? '');
      for (const line of lines) {
        if (line.trim() === '') {
          continue;
        }
        const message = parseLogRecord(line);
        if (message === null) {
          return messages.join('');
        }
        messages.push(message);
      }
      if (done) {
        break;
      }
    }

    if (timedOut) {
      return messages.join('') + ACTIVITY_LOG_INCOMPLETE_NOTE;
    }
    throw new Error('Activity log stream ended without a seal record');
  } catch (error) {
    if (timedOut) {
      return messages.join('') + ACTIVITY_LOG_INCOMPLETE_NOTE;
    }
    throw error;
  } finally {
    clearTimeout(timer);
    // Releases the upstream connection on every path, also when a running activity keeps it open.
    void release();
  }
}

/**
 * Registers activity management tools with the MCP server.
 *
 * This function adds four tools for activity operations:
 * - cancel-activity: Cancels a running activity
 * - get-activity: Retrieves detailed information about an activity
 * - get-activity-log: Retrieves logs for a specific activity
 * - list-activity: Lists the activities of a project or of one environment
 *
 * @param adapter - The MCP adapter instance to register tools with
 *
 * @example
 * ```typescript
 * const server = new UpsunMcpServer();
 * registerActivity(server);
 * ```
 */
export function registerActivity(adapter: McpAdapter): void {
  /**
   * Tool: cancel-activity
   * Cancels a running or pending activity.
   *
   * This can be used to stop deployments, builds, or other operations
   * that are currently in progress. Only activities in cancellable states
   * can be successfully cancelled.
   *
   * @param project_id - The project ID containing the activity
   * @param activity_id - The unique identifier of the activity to cancel
   */
  if (adapter.isMode()) {
    adapter.server.registerTool(
      'cancel-activity',
      {
        annotations: { destructiveHint: false },
        description: 'Cancel a activity of upsun project',
        inputSchema: {
          project_id: Schema.projectId(),
          activity_id: Schema.activityId(),
        },
      },
      ToolWrapper.trace('cancel-activity', async ({ project_id, activity_id }) => {
        Assert.pathSegments({ project_id, activity_id });
        log.debug(`Cancel Activity ${activity_id} in Project ${project_id}`);
        const result = await adapter.client.activities.cancel(project_id, activity_id);
        return Response.json(result);
      })
    );
  }

  /**
   * Tool: get-activity
   * Retrieves detailed information about a specific activity.
   *
   * Returns comprehensive activity details including status, type,
   * start/end times, parameters, and results.
   *
   * @param project_id - The project ID containing the activity
   * @param activity_id - The unique identifier of the activity
   */
  adapter.server.registerTool(
    'get-activity',
    {
      annotations: { readOnlyHint: true },
      description: 'Get detail of activity on upsun project',
      inputSchema: {
        project_id: Schema.projectId(),
        activity_id: Schema.activityId(),
      },
    },
    ToolWrapper.trace('get-activity', async ({ project_id, activity_id }) => {
      Assert.pathSegments({ project_id, activity_id });
      log.debug(`Get Activity ${activity_id} in Project ${project_id}`);
      const result = await adapter.client.activities.get(project_id, activity_id);
      return Response.json(result);
    })
  );

  /**
   * Tool: list-activity
   * Lists the activities of a project, or of one of its environments.
   *
   * @param project_id - The project ID to list activities from
   * @param environment_name - Optional environment to list activities from
   * @param type - Optional activity types to keep
   * @param count - Optional number of activities to return
   * @param starts_at - Optional created_at of the last activity of the previous page
   */
  adapter.server.registerTool(
    'list-activity',
    {
      annotations: { readOnlyHint: true },
      description:
        'List the activities of an Upsun project or of one of its environments. ' +
        'Filter by type, and page with count and starts_at.',
      inputSchema: {
        project_id: Schema.projectId(),
        environment_name: Schema.environmentName()
          .optional()
          .describe('List only the activities of this environment.'),
        type: z
          .array(z.string())
          .optional()
          .describe(
            'Keep only the activities of these types, for example environment.push, ' +
              'environment.deploy, environment.redeploy or environment.cron. ' +
              'Reference: https://developer.upsun.com/docs/integrations/activity/reference'
          ),
        count: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('The number of activities to return. The API returns at most 25.'),
        starts_at: z
          .string()
          .optional()
          .describe(
            'To get the next page, give the created_at value of the last activity of the ' +
              'previous page. The response starts with that activity again.'
          ),
        full: Schema.full(),
      },
    },
    ToolWrapper.trace(
      'list-activity',
      async ({ project_id, environment_name, type, count, starts_at, full }) => {
        // An empty environment_name means no environment.
        Assert.pathSegments({ project_id, environment_name: environment_name || undefined });
        log.debug(`List Activities in Project ${project_id}`);
        const result = await new ActivityListApi(adapter.client.apiConfig).list(project_id, {
          environmentName: environment_name,
          type,
          count,
          startsAt: starts_at,
        });
        return Response.json(full ? result : lean(result));
      }
    )
  );

  /**
   * Tool: get-activity-log
   * Retrieves logs for a specific activity.
   *
   * Returns the log text from the activity log stream. For a running activity,
   * returns the part written before the timeout, followed by a note.
   *
   * @param project_id - The project ID containing the activity
   * @param activity_id - The unique identifier of the activity
   */
  adapter.server.registerTool(
    'get-activity-log',
    {
      annotations: { readOnlyHint: true },
      description:
        'Get the log of an activity, such as a deployment. Use it to find why an activity failed. ' +
        'For a running activity, the log is incomplete.',
      inputSchema: {
        project_id: Schema.projectId(),
        activity_id: Schema.activityId(),
      },
    },
    ToolWrapper.trace('get-activity-log', async ({ project_id, activity_id }) => {
      Assert.pathSegments({ project_id, activity_id });
      log.debug(`Get Logs for Activity ${activity_id} in Project ${project_id}`);
      const result = await readActivityLog(adapter.client.apiConfig, project_id, activity_id);
      return Response.text(result);
    })
  );
}
