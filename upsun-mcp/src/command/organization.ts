/**
 * @fileoverview Organization management command module for Upsun MCP server.
 *
 * This module provides MCP tools for managing Upsun organizations, which are
 * top-level entities that contain projects and manage billing, user access,
 * and resource allocation.
 */

import { McpAdapter } from '../core/adapter.js';
import { Assert, Response, Schema, ToolWrapper, toSdkPagination } from '../core/helper.js';
import { ClientError } from '../core/errorReporting.js';
import { createLogger } from '../core/logger.js';

// Create logger for organization operations
const log = createLogger('MCP:Tool:organization-commands');

/**
 * Registers organization management tools with the MCP server.
 *
 * This function adds four tools for organization operations:
 * - create-organization: Creates a new organization
 * - delete-organization: Permanently deletes an organization
 * - info-organization: Retrieves detailed information about an organization
 * - list-organization: Lists all organizations the user has access to
 *
 * @param adapter - The MCP adapter instance to register tools with
 *
 * @example
 * ```typescript
 * const server = new UpsunMcpServer();
 * registerOrganization(server);
 * ```
 */
export function registerOrganization(adapter: McpAdapter): void {
  /**
   * Tool: create-organization
   * Creates a new organization in Upsun.
   *
   * Organizations are top-level groupings for projects and users, with
   * their own billing settings and access controls.
   *
   * @param organization_name - The name for the new organization
   */
  if (adapter.isMode()) {
    adapter.server.registerTool(
      'create-organization',
      {
        annotations: { destructiveHint: false },
        description: 'Create a Organization on upsun',
        inputSchema: {
          organization_name: Schema.organizationName(),
        },
      },
      ToolWrapper.trace('create-organization', async ({ organization_name }) => {
        Assert.notEmpty({ organization_name });
        log.debug(`Create Organization: ${organization_name}`);
        const result = await adapter.client.organizations.create(organization_name);

        return Response.json(result);
      })
    );
  }

  /**
   * Tool: delete-organization
   * Permanently deletes an organization and all its projects.
   *
   * @warning This operation is irreversible and will delete all projects,
   * environments, applications, and data associated with the organization.
   * It cannot be undone.
   *
   * @param organization_id - The unique identifier of the organization to delete
   */
  if (adapter.isMode()) {
    adapter.server.registerTool(
      'delete-organization',
      {
        annotations: { destructiveHint: true },
        description: 'Delete a Organization on upsun',
        inputSchema: {
          organization_id: Schema.organizationId(),
        },
      },
      ToolWrapper.trace('delete-organization', async ({ organization_id }) => {
        Assert.pathSegments({ organization_id });
        log.debug(`Delete Organization: ${organization_id}`);
        // The API answers 204 with no body.
        await adapter.client.organizations.delete(organization_id);

        return Response.text(`Organization ${organization_id} deleted`);
      })
    );
  }

  /**
   * Tool: info-organization
   * Retrieves detailed information about a specific organization.
   *
   * Returns comprehensive organization details including members, projects,
   * billing information, and configuration settings.
   *
   * @param organization_id - The unique identifier of the organization
   */
  adapter.server.registerTool(
    'info-organization',
    {
      annotations: { readOnlyHint: true },
      description: 'Get information of organization on upsun',
      inputSchema: {
        organization_id: Schema.organizationId(),
      },
    },
    ToolWrapper.trace('info-organization', async ({ organization_id }) => {
      Assert.pathSegments({ organization_id });
      log.debug(`Get Information of Organization: ${organization_id}`);
      const result = await adapter.client.organizations.info(organization_id);

      return Response.json(result);
    })
  );

  /**
   * Tool: list-organization
   * Lists all organizations the current user is a member of.
   *
   * Returns an array of organizations with basic information such as
   * organization ID, name, owner, and number of projects.
   *
   * This tool doesn't require any parameters as it uses the authenticated
   * user's context to determine which organizations to list.
   */
  adapter.server.registerTool(
    'list-organization',
    {
      annotations: { readOnlyHint: true },
      description:
        'List all my organizations on upsun. Results are paginated; pass `links.next.href` or `links.previous.href` as `page_link` to follow pages.',
      inputSchema: {
        ...Schema.pagination(),
      },
    },
    ToolWrapper.trace('list-organization', async ({ page_size, page_link }) => {
      log.debug(`List all my organizations`);
      if (!adapter.hasUser) {
        throw new ClientError(
          'list-organization needs a user token. This is a client_credentials token, which has no user.'
        );
      }
      const result = await adapter.client.organizations.listCurrentUserOrgs(
        toSdkPagination({ page_size, page_link })
      );

      return Response.json(result);
    })
  );
}
