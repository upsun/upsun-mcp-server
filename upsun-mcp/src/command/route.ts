/**
 * @fileoverview Route command module for Upsun MCP server.
 *
 * Provides MCP tools that read the routes of an environment.
 */

import { McpAdapter } from '../core/adapter.js';
import { Assert, Response, Schema, ToolWrapper } from '../core/helper.js';
import { ClientError } from '../core/errorReporting.js';
import { z } from 'zod';
import { Deployment } from 'upsun-sdk-node';
import { ResponseError } from 'upsun-sdk-node/dist/core/runtime.js';
import { createLogger } from '../core/logger.js';
import { BASIC_AUTH_NOTE, redactBasicAuth } from '../core/redact.js';

const log = createLogger('MCP:Tool:route-commands');

// The environment routes endpoint returns default routes for projects configured in
// `.upsun/config.yaml` (GIT-1834); the current deployment holds the real routes.
export async function deployedRoutes(
  adapter: McpAdapter,
  projectId: string,
  environmentName: string
): Promise<Deployment['routes']> {
  try {
    const deployment = await adapter.client.environments.getDeployment(
      projectId,
      environmentName,
      'current'
    );
    return deployment.routes;
  } catch (error) {
    // The API answers 404 with a generic message for an environment that was never deployed.
    if (error instanceof ResponseError && error.response?.status === 404) {
      throw new ClientError(
        `Environment ${environmentName} of project ${projectId} has no current deployment, or does not exist`,
        { cause: error }
      );
    }
    throw error;
  }
}

/**
 * Registers the route tools with the MCP server:
 * - get-route: one route of an environment (the primary route by default)
 * - list-route: all routes of an environment
 *
 * @param adapter - The MCP adapter instance to register tools with
 */
export function registerRoute(adapter: McpAdapter): void {
  adapter.server.registerTool(
    'get-route',
    {
      annotations: { readOnlyHint: true },
      description:
        'Get a route of the current deployment of an environment on upsun project. ' +
        'Without route_id, get the primary route. ' +
        BASIC_AUTH_NOTE,
      inputSchema: {
        project_id: Schema.projectId(),
        environment_name: Schema.environmentName(),
        route_id: z
          .string()
          .optional()
          .describe(
            'Route URL as returned by list-route, or the route id. Omit it to get the primary route.'
          ),
      },
    },
    ToolWrapper.trace('get-route', async ({ project_id, environment_name, route_id }) => {
      Assert.pathSegments({ project_id, environment_name });
      log.debug(
        `Get Route: ${route_id || 'primary'} in Environment: ${environment_name} of Project: ${project_id}`
      );
      const routes = await deployedRoutes(adapter, project_id, environment_name);

      const entries = Object.entries(routes);
      let match = entries.find(([url, route]) =>
        route_id ? url === route_id : route.primary === true
      );
      if (!match && route_id) {
        // One route definition (for example `https://{all}/`) resolves to one URL per domain, all with the same id.
        const byId = entries.filter(([, route]) => route.id === route_id);
        if (byId.length > 1) {
          throw new ClientError(
            `Route id ${route_id} matches ${byId.length} URLs: ${byId.map(([url]) => url).join(', ')}. ` +
              'Pass one of these URLs as route_id.'
          );
        }
        match = byId[0];
      }
      if (!match) {
        throw new ClientError(
          route_id
            ? `Route not found: ${route_id}. Use list-route to get the route URLs.`
            : `No primary route in Environment: ${environment_name}`
        );
      }

      const [url, route] = match;
      return Response.json(redactBasicAuth({ url, ...route }));
    })
  );

  adapter.server.registerTool(
    'list-route',
    {
      annotations: { readOnlyHint: true },
      description:
        'List the routes of the current deployment of an environment on upsun project, keyed by route URL. ' +
        BASIC_AUTH_NOTE,
      inputSchema: {
        project_id: Schema.projectId(),
        environment_name: Schema.environmentName(),
      },
    },
    ToolWrapper.trace('list-route', async ({ project_id, environment_name }) => {
      Assert.pathSegments({ project_id, environment_name });
      log.debug(`List Routes in Environment: ${environment_name} of Project: ${project_id}`);
      const routes = await deployedRoutes(adapter, project_id, environment_name);

      return Response.json(redactBasicAuth(routes));
    })
  );
}
