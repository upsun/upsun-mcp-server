/**
 * @fileoverview Environment management command module for Upsun MCP server.
 *
 * This module provides MCP tools for managing Upsun environments, which are
 * isolated instances of applications within a project. Environments can be
 * activated, deactivated, paused, merged, and redeployed to support different
 * development workflows and deployment strategies.
 */

import { McpAdapter } from '../core/adapter.js';
import { ClientError } from '../core/errorReporting.js';
import { Response, Schema, ToolWrapper } from '../core/helper.js';
import { createLogger } from '../core/logger.js';
import { BASIC_AUTH_NOTE, redactBasicAuth } from '../core/redact.js';
import { deployedRoutes } from './route.js';

// Create logger for environment operations
const log = createLogger('MCP:Tool:environment-commands');

/** Top-level keys of a deployment kept in the default (non-full) reply. */
const DEPLOYMENT_KEYS = ['webapps', 'workers', 'tasks', 'services', 'routes', 'restrictRobots'];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Build the default reply of `get-environment-deployment`: the six deployment
 * keys, from a deep copy of the SDK result, with secret fields removed.
 * The SDK result itself is never mutated.
 */
function sixKeyReply(result: unknown): Record<string, unknown> {
  const copy: unknown = JSON.parse(JSON.stringify(result ?? {}));
  const source = isPlainObject(copy) ? copy : {};
  const out: Record<string, unknown> = {};
  for (const key of DEPLOYMENT_KEYS) {
    out[key] = source[key];
  }

  for (const mapKey of ['webapps', 'workers', 'tasks', 'services']) {
    const map = out[mapKey];
    if (!isPlainObject(map)) {
      continue;
    }
    for (const entry of Object.values(map)) {
      if (!isPlainObject(entry)) {
        continue;
      }
      delete entry.variables;
      delete entry.access;
      if (isPlainObject(entry.endpoints)) {
        for (const endpoint of Object.values(entry.endpoints)) {
          if (isPlainObject(endpoint)) {
            delete endpoint.password;
          }
        }
      }
    }
  }

  return out;
}

/**
 * Registers environment management tools with the MCP server.
 *
 * This function adds comprehensive environment management tools including:
 * - activate-environment: Activates an inactive environment
 * - deactivate-environment: Destroys the services and data of an environment, and keeps its Git branch
 * - delete-environment: Permanently deletes an inactive environment
 * - info-environment: Retrieves environment details and status
 * - list-environment: Lists all environments in a project
 * - merge-environment: Merges environment changes to parent
 * - pause-environment: Pauses an active environment
 * - redeploy-environment: Triggers a new deployment
 * - resume-environment: Resumes a paused environment
 * - get-environment-urls: Gets all URLs for an environment
 * - get-environment-deployment: Gets the apps, workers, tasks, services and routes
 *   of the current deployment
 *
 * @param adapter - The MCP adapter instance to register tools with
 *
 * @example
 * ```typescript
 * const server = new UpsunMcpServer();
 * registerEnvironment(server);
 * ```
 */
export function registerEnvironment(adapter: McpAdapter): void {
  /**
   * Tool: activate-environment
   * Activates an inactive environment. The API refuses a paused one.
   *
   * @param project_id - The project ID containing the environment
   * @param environment_name - The name of the environment to activate
   */
  if (adapter.isMode()) {
    adapter.server.registerTool(
      'activate-environment',
      {
        annotations: { destructiveHint: false },
        description:
          'Activate an inactive environment of upsun project. This deploys it, by default with ' +
          'the data of its parent environment. For a paused environment, use resume-environment.',
        inputSchema: {
          project_id: Schema.projectId(),
          environment_name: Schema.environmentName(),
        },
      },
      ToolWrapper.trace('activate-environment', async ({ project_id, environment_name }) => {
        log.debug(`Activate Environment ${environment_name} in Project ${project_id}`);
        const result = await adapter.client.environments.activate(project_id, environment_name);

        return Response.json(result);
      })
    );
  }

  /**
   * Tool: deactivate-environment
   * Destroys all the services and data of an environment. Only its Git branch stays.
   *
   * @warning This operation is irreversible. Only the default environment is refused: any
   * other environment must be deactivated before its deletion, even one with no parent.
   *
   * @param project_id - The project ID containing the environment
   * @param environment_name - The name of the environment to deactivate
   */
  if (adapter.isMode()) {
    adapter.server.registerTool(
      'deactivate-environment',
      {
        annotations: { destructiveHint: true },
        description:
          'Deactivate an environment of upsun project. WARNING: this permanently destroys all ' +
          'its services and data. Only its Git branch stays. activate-environment does not ' +
          'restore the lost data. To stop the services and keep the data, use pause-environment. ' +
          'The default environment of the project is refused. The reply comes before the end of ' +
          'the operation: before you call delete-environment, use list-activity with type ' +
          'environment.deactivate to make sure that the activity is complete.',
        inputSchema: {
          project_id: Schema.projectId(),
          environment_name: Schema.environmentName(),
        },
      },
      ToolWrapper.trace('deactivate-environment', async ({ project_id, environment_name }) => {
        log.debug(`Deactivate Environment ${environment_name} in Project ${project_id}`);
        const environment = await adapter.client.environments.info(project_id, environment_name);
        if (environment.isMain) {
          throw new ClientError(
            `${environment_name} is the default environment of the project: this tool does not deactivate it. ` +
              'To stop its services and keep its data, use pause-environment. ' +
              'To deactivate it, use the Upsun CLI.'
          );
        }
        const result = await adapter.client.environments.deactivate(project_id, environment_name);

        return Response.json(result);
      })
    );
  }

  /**
   * Tool: delete-environment
   * Permanently deletes an inactive environment and its Git branch.
   * The API refuses an active or paused environment.
   *
   * @warning This operation is irreversible and will destroy all data,
   * configurations, and deployments associated with the environment.
   *
   * @param project_id - The project ID containing the environment
   * @param environment_name - The name of the environment to delete
   */
  if (adapter.isMode()) {
    adapter.server.registerTool(
      'delete-environment',
      {
        annotations: { destructiveHint: true },
        description:
          'Delete an inactive environment of upsun project, with its Git branch. An active or ' +
          'paused environment is refused: call deactivate-environment first, and wait for the ' +
          'end of its activity.',
        inputSchema: {
          project_id: Schema.projectId(),
          environment_name: Schema.environmentName(),
        },
      },
      ToolWrapper.trace('delete-environment', async ({ project_id, environment_name }) => {
        log.debug(`Delete Environment ${environment_name} from Project ${project_id}`);
        const result = await adapter.client.environments.delete(project_id, environment_name);

        return Response.json(result);
      })
    );
  }

  /**
   * Tool: info-environment
   * Retrieves detailed information about a specific environment.
   *
   * Returns comprehensive environment details including status, configuration,
   * deployment information, and resource usage.
   *
   * @param project_id - The project ID containing the environment
   * @param environment_name - The name of the environment to query
   */
  adapter.server.registerTool(
    'info-environment',
    {
      annotations: { readOnlyHint: true },
      description: 'Get information of environment on upsun project. ' + BASIC_AUTH_NOTE,
      inputSchema: {
        project_id: Schema.projectId(),
        environment_name: Schema.environmentName(),
      },
    },
    ToolWrapper.trace('info-environment', async ({ project_id, environment_name }) => {
      log.debug(`Get Info of Environment ${environment_name} in Project ${project_id}`);
      const result = await adapter.client.environments.info(project_id, environment_name);

      return Response.json(redactBasicAuth(result));
    })
  );

  /**
   * Tool: list-environment
   * Lists all environments within a project.
   *
   * Returns an array of environments with basic information such as
   * name, status, type, and last deployment date.
   *
   * @param project_id - The project ID to list environments from
   */
  adapter.server.registerTool(
    'list-environment',
    {
      annotations: { readOnlyHint: true },
      description: 'List all environments of upsun project. ' + BASIC_AUTH_NOTE,
      inputSchema: {
        project_id: Schema.projectId(),
      },
    },
    ToolWrapper.trace('list-environment', async ({ project_id }) => {
      log.debug(`List Environments in Project ${project_id}`);
      const result = await adapter.client.environments.list(project_id);

      return Response.json(redactBasicAuth(result));
    })
  );

  /**
   * Tool: merge-environment
   * Merges an environment's changes back to its parent environment.
   *
   * This is typically used to merge feature branch environments back
   * to the main/production environment.
   *
   * @param project_id - The project ID containing the environment
   * @param environment_name - The name of the environment to merge
   */
  if (adapter.isMode()) {
    adapter.server.registerTool(
      'merge-environment',
      {
        annotations: { destructiveHint: false },
        description: 'Merge a environment to parent environment of upsun project',
        inputSchema: {
          project_id: Schema.projectId(),
          environment_name: Schema.environmentName(),
        },
      },
      ToolWrapper.trace('merge-environment', async ({ project_id, environment_name }) => {
        log.debug(`Merge Environment ${environment_name} in Project ${project_id}`);
        const result = await adapter.client.environments.merge(project_id, environment_name);

        return Response.json(result);
      })
    );
  }

  /**
   * Tool: pause-environment
   * Pauses an active environment to save resources.
   *
   * Paused environments are not accessible but their data is preserved.
   * They can be resumed later with the resume-environment tool.
   *
   * @param project_id - The project ID containing the environment
   * @param environment_name - The name of the environment to pause
   */
  if (adapter.isMode()) {
    adapter.server.registerTool(
      'pause-environment',
      {
        annotations: { destructiveHint: false },
        description: 'Pause a environment of upsun project',
        inputSchema: {
          project_id: Schema.projectId(),
          environment_name: Schema.environmentName(),
        },
      },
      ToolWrapper.trace('pause-environment', async ({ project_id, environment_name }) => {
        log.debug(`Pause Environment ${environment_name} in Project ${project_id}`);
        const result = await adapter.client.environments.pause(project_id, environment_name);

        return Response.json(result);
      })
    );
  }

  /**
   * Tool: redeploy-environment
   * Triggers a new deployment of an environment.
   *
   * This will rebuild and redeploy all applications in the environment
   * using the latest code and configuration.
   *
   * @param project_id - The project ID containing the environment
   * @param environment_name - The name of the environment to redeploy
   */
  if (adapter.isMode()) {
    adapter.server.registerTool(
      'redeploy-environment',
      {
        annotations: { destructiveHint: false },
        description: 'Redeploy an environment of upsun project, with all its applications',
        inputSchema: {
          project_id: Schema.projectId(),
          environment_name: Schema.environmentName(),
        },
      },
      ToolWrapper.trace('redeploy-environment', async ({ project_id, environment_name }) => {
        log.debug(`Redeploy Environment ${environment_name} in Project ${project_id}`);
        const result = await adapter.client.environments.redeploy(project_id, environment_name);

        return Response.json(result);
      })
    );
  }

  /**
   * Tool: resume-environment
   * Resumes a previously paused environment.
   *
   * This will restart all services and make the environment accessible again.
   *
   * @param project_id - The project ID containing the environment
   * @param environment_name - The name of the environment to resume
   */
  if (adapter.isMode()) {
    adapter.server.registerTool(
      'resume-environment',
      {
        annotations: { destructiveHint: false },
        description: 'Resume a environment of upsun project',
        inputSchema: {
          project_id: Schema.projectId(),
          environment_name: Schema.environmentName(),
        },
      },
      ToolWrapper.trace('resume-environment', async ({ project_id, environment_name }) => {
        log.debug(`Resume Environment ${environment_name} in Project ${project_id}`);
        const result = await adapter.client.environments.resume(project_id, environment_name);

        return Response.json(result);
      })
    );
  }

  /**
   * Tool: get-environment-urls
   * Returns the type and primary flag of each route of the current deployment, keyed by route URL.
   *
   * @param project_id - The project ID containing the environment
   * @param environment_name - The name of the environment to get URLs for
   */
  adapter.server.registerTool(
    'get-environment-urls',
    {
      annotations: { readOnlyHint: true },
      description:
        'Get URLs of environment on upsun project, from its current deployment, keyed by route URL with the route type and primary flag',
      inputSchema: {
        project_id: Schema.projectId(),
        environment_name: Schema.environmentName(),
      },
    },
    ToolWrapper.trace('get-environment-urls', async ({ project_id, environment_name }) => {
      log.debug(`Get URLs of Environment ${environment_name} in Project ${project_id}`);
      const routes = await deployedRoutes(adapter, project_id, environment_name);
      const urls = Object.fromEntries(
        Object.entries(routes).map(([url, route]) => [
          url,
          { type: route.type, primary: route.primary ?? false },
        ])
      );

      return Response.json(urls);
    })
  );

  /**
   * Tool: get-environment-deployment
   * Retrieves the current deployment of an environment.
   *
   * Returns the apps (webapps), workers, tasks, services and routes, so an agent
   * can find which app, worker or service an error comes from. By default the
   * reply holds only those keys plus `restrictRobots`, without secret fields;
   * `full: true` returns the raw SDK result. Both redact the basic auth passwords.
   *
   * @param project_id - The project ID containing the environment
   * @param environment_name - The name of the environment (not its machine name)
   */
  adapter.server.registerTool(
    'get-environment-deployment',
    {
      annotations: { readOnlyHint: true },
      description:
        'Get the current deployment of an environment on upsun project (apps, workers, tasks, services, routes). ' +
        'Use the environment name (e.g. "main"), not its machine name. ' +
        BASIC_AUTH_NOTE,
      inputSchema: {
        project_id: Schema.projectId(),
        environment_name: Schema.environmentName(),
        full: Schema.full(),
      },
    },
    ToolWrapper.trace(
      'get-environment-deployment',
      async ({ project_id, environment_name, full }) => {
        log.debug(
          `Get current Deployment of Environment ${environment_name} in Project ${project_id}`
        );
        const result = await adapter.client.environments.getDeployment(
          project_id,
          environment_name,
          'current'
        );

        return Response.json(redactBasicAuth(full ? result : sixKeyReply(result)));
      }
    )
  );
}
