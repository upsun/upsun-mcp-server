/**
 * @fileoverview Project management command module for Upsun MCP server.
 *
 * This module provides Methods for managing Upsun projects, including creation,
 * deletion, information retrieval, and listing operations. Projects are the
 * top-level containers for applications and environments in the Upsun platform.
 */

import { Subscription, SubscriptionsApi } from 'upsun-sdk-node';
import { SubscriptionStatusEnum } from 'upsun-sdk-node/dist/model/index.js';
import { z } from 'zod';
import { McpAdapter } from '../core/adapter.js';
import { Response, Schema, ToolWrapper, toSdkPagination } from '../core/helper.js';
import { lean } from '../core/lean.js';
import { createLogger } from '../core/logger.js';

const log = createLogger('MCP:Tool:project-commands');

/**
 * Registers project management tools with the MCP server.
 *
 * This function adds four tools to the MCP server for project operations:
 * - create-project: Creates a new Upsun project within an organization
 * - delete-project: Permanently deletes a project and all its resources
 * - info-project: Retrieves detailed information about a specific project
 * - list-project: Lists all projects within an organization
 *
 * @param adapter - The MCP adapter instance to register tools with
 *
 * @example
 * ```typescript
 * const server = new UpsunMcpServer();
 * registerProject(server);
 * ```
 */
export function registerProject(adapter: McpAdapter): void {
  log.info('Register Project Handlers');

  /**
   * Tool: create-project
   * Creates a new Upsun project within the specified organization.
   *
   * @param organization_id - The organization ID where the project will be created
   * @param region_host - The cloud region where the project will be deployed
   * @param name - The name of the new project
   * @param default_branch - The default Git branch (optional, defaults to "main")
   */
  if (adapter.isMode()) {
    adapter.server.registerTool(
      'create-project',
      {
        annotations: { destructiveHint: false },
        description: 'Create a new upsun project',
        inputSchema: {
          organization_id: Schema.organizationId(),
          region_host: z.string().default('eu-5.platform.sh'),
          name: z.string(),
          default_branch: z.string().default('main').optional(),
        },
      },
      ToolWrapper.trace(
        'create-project',
        async ({ organization_id, name, default_branch, region_host }) => {
          log.debug(`Create Project: ${name} in Organization: ${organization_id}`);
          const subCreated = await adapter.client.projects.create(organization_id, region_host, {
            projectTitle: name,
            defaultBranch: default_branch,
          });

          const subscriptionId = subCreated.id;
          if (!subscriptionId) {
            throw new Error('Subscription ID is missing from the create response');
          }

          // The SDK only looks up subscriptions by project ID, which is unset until provisioned.
          const subApi = new SubscriptionsApi(adapter.client.apiConfig);
          const getSubscription = (): Promise<Subscription> =>
            subApi.getOrgSubscription({ organizationId: organization_id, subscriptionId });

          let prjCreated = await getSubscription();
          while (prjCreated.status !== SubscriptionStatusEnum.ACTIVE) {
            log.info('Waiting for project to be active...');
            await delay(10000);
            prjCreated = await getSubscription();
          }

          return Response.json(prjCreated);
        }
      )
    );
  }

  /**
   * Tool: delete-project
   * Permanently deletes a Upsun project and all its associated resources.
   *
   * @warning This operation is irreversible and will delete all environments,
   * applications, data, and configurations associated with the project.
   *
   * @param project_id - The unique identifier of the project to delete
   */
  if (adapter.isMode()) {
    adapter.server.registerTool(
      'delete-project',
      {
        annotations: { destructiveHint: true },
        description: 'Delete a upsun project',
        inputSchema: {
          project_id: Schema.projectId(),
        },
      },
      ToolWrapper.trace('delete-project', async ({ project_id }) => {
        log.debug(`Delete Project: ${project_id}`);
        // The API answers 204 with no body, and deletes the project in a project.delete activity.
        await adapter.client.projects.delete(project_id);

        return Response.text(`Project ${project_id} is being deleted`);
      })
    );
  }

  /**
   * Tool: info-project
   * Retrieves detailed information about a specific Upsun project.
   *
   * Returns comprehensive project details including configuration,
   * environments, applications, and metadata.
   *
   * @param project_id - The unique identifier of the project
   */
  adapter.server.registerTool(
    'info-project',
    {
      annotations: { readOnlyHint: true },
      description: 'Get information of upsun project',
      inputSchema: {
        project_id: Schema.projectId(),
        full: Schema.full(),
      },
    },
    ToolWrapper.trace('info-project', async ({ project_id, full }) => {
      log.debug(`Get Information of Project: ${project_id}`);
      const result = await adapter.client.projects.info(project_id);

      return Response.json(full ? result : lean(result));
    })
  );

  /**
   * Tool: list-project
   * Lists all projects within a specific organization.
   *
   * Returns an array of projects with basic information such as
   * project ID, name, status, and creation date.
   *
   * @param organization_id - The organization ID to list projects from
   */
  adapter.server.registerTool(
    'list-project',
    {
      annotations: { readOnlyHint: true },
      description:
        'List upsun projects in an organization. Results are paginated; pass `links.next.href` or `links.previous.href` as `page_link` to follow pages.',
      inputSchema: {
        organization_id: Schema.organizationId(),
        ...Schema.pagination(),
        full: Schema.full(),
      },
    },
    ToolWrapper.traceWithMetrics(
      'list-project',
      async ({ organization_id, page_size, page_link, full }) => {
        log.debug(`List all my projects in Organization: ${organization_id}`);
        const result = await adapter.client.projects.list(
          organization_id,
          toSdkPagination({ page_size, page_link })
        );

        return Response.json(full ? result : lean(result, { itemsKey: 'items' }));
      },
      result => ({
        'result.has_content': !!result,
      })
    )
  );
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
