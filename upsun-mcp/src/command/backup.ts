/**
 * @fileoverview Backup management command module for Upsun MCP server.
 *
 * This module provides MCP tools for managing Upsun backups, which allow for
 * point-in-time recovery of project environments. Backups can be created,
 * deleted, restored, and managed through these tools.
 */

import { McpAdapter } from '../core/adapter.js';
import { Assert, Response, Schema, ToolWrapper } from '../core/helper.js';
import { createLogger } from '../core/logger.js';

// Create logger for backup operations
const log = createLogger('MCP:Tool:backup-commands');
import { z } from 'zod';
import { EnvironmentBackupsApi, Resources8InitEnum } from 'upsun-sdk-node';

/**
 * Registers backup management tools with the MCP server.
 *
 * This function adds five tools for backup operations:
 * - create-backup: Creates a new backup of an environment
 * - delete-backup: Deletes an existing backup
 * - get-backup: Retrieves information about a specific backup
 * - list-backup: Lists all backups for an environment
 * - restore-backup: Restores an environment from a backup
 *
 * @param adapter - The MCP adapter instance to register tools with
 *
 * @example
 * ```typescript
 * const server = new UpsunMcpServer();
 * registerBackup(server);
 * ```
 */
export function registerBackup(adapter: McpAdapter): void {
  /**
   * Tool: create-backup
   * Creates a new backup of an environment.
   *
   * The backup includes all data, code, and configuration for the environment.
   * Backups can be used for disaster recovery or environment cloning.
   *
   * @param project_id - The project ID containing the environment
   * @param environment_name - The name of the environment to backup
   * @param is_live - Whether to create a backup of the live environment (default: true)
   */
  if (adapter.isMode()) {
    adapter.server.registerTool(
      'create-backup',
      {
        annotations: { destructiveHint: false },
        description: 'Create a backup on upsun project',
        inputSchema: {
          project_id: Schema.projectId(),
          environment_name: Schema.environmentName(),
          is_live: z.boolean().default(true).optional(),
        },
      },
      ToolWrapper.trace('create-backup', async ({ project_id, environment_name, is_live }) => {
        Assert.pathSegments({ project_id, environment_name });
        log.debug(
          `Create Backup in Project ${project_id}, Environment ${environment_name}, is_live: ${is_live}`
        );
        const result = await adapter.client.backups.create(project_id, environment_name, is_live);
        return Response.json(result);
      })
    );
  }

  /**
   * Tool: delete-backup
   * Permanently deletes a backup.
   *
   * @warning This operation is irreversible and will permanently remove
   * the backup and its data.
   *
   * @param project_id - The project ID containing the environment
   * @param environment_name - The name of the environment
   * @param backup_id - The unique identifier of the backup to delete
   */
  if (adapter.isMode()) {
    adapter.server.registerTool(
      'delete-backup',
      {
        annotations: { destructiveHint: true },
        description: 'Delete a backup of upsun project',
        inputSchema: {
          project_id: Schema.projectId(),
          environment_name: Schema.environmentName(),
          backup_id: Schema.backupId(),
        },
      },
      ToolWrapper.trace('delete-backup', async ({ project_id, environment_name, backup_id }) => {
        Assert.pathSegments({ project_id, environment_name, backup_id });
        log.debug(
          `Delete Backup ${backup_id} in Project ${project_id}, Environment ${environment_name}`
        );
        const result = await adapter.client.backups.delete(project_id, environment_name, backup_id);
        return Response.json(result);
      })
    );
  }

  /**
   * Tool: get-backup
   * Retrieves detailed information about a specific backup.
   *
   * Returns comprehensive backup details including creation time,
   * size, status, and associated metadata.
   *
   * @param project_id - The project ID containing the environment
   * @param environment_name - The name of the environment
   * @param backup_id - The unique identifier of the backup
   */
  adapter.server.registerTool(
    'get-backup',
    {
      annotations: { readOnlyHint: true },
      description: 'Get a backup of upsun project',
      inputSchema: {
        project_id: Schema.projectId(),
        environment_name: Schema.environmentName(),
        backup_id: Schema.backupId(),
      },
    },
    ToolWrapper.trace('get-backup', async ({ project_id, environment_name, backup_id }) => {
      Assert.pathSegments({ project_id, environment_name, backup_id });
      log.debug(
        `Get Backup ${backup_id} in Project ${project_id}, Environment ${environment_name}`
      );
      const result = await adapter.client.backups.get(project_id, environment_name, backup_id);
      return Response.json(result);
    })
  );

  /**
   * Tool: list-backup
   * Lists all backups for a specific environment.
   *
   * Returns an array of backups with basic information such as
   * backup ID, creation time, size, and status.
   *
   * @param project_id - The project ID containing the environment
   * @param environment_name - The name of the environment
   */
  adapter.server.registerTool(
    'list-backup',
    {
      annotations: { readOnlyHint: true },
      description: 'List all backups of upsun project',
      inputSchema: {
        project_id: Schema.projectId(),
        environment_name: Schema.environmentName(),
      },
    },
    ToolWrapper.trace('list-backup', async ({ project_id, environment_name }) => {
      Assert.pathSegments({ project_id, environment_name });
      log.debug(`List Backups in Project ${project_id}, Environment ${environment_name}`);
      const result = await adapter.client.backups.list(project_id, environment_name);
      return Response.json(result);
    })
  );

  /**
   * Tool: restore-backup
   * Restores a backup of an environment, into the same environment or a new one.
   *
   * @param project_id - The project ID containing the environment
   * @param environment_name - The name of the environment that has the backup
   * @param backup_id - The ID of the backup to restore
   * @param target_environment_name - The environment to restore into (default: the same environment)
   * @param no_code - Restore only the data, not the code (default: false)
   * @param no_resources - Keep the current resources, not those of the backup (default: false)
   * @param resources_init - Resources for new services: backup, default, minimum or parent (default: backup)
   */
  if (adapter.isMode()) {
    adapter.server.registerTool(
      'restore-backup',
      {
        annotations: { destructiveHint: true },
        description:
          'Restore a backup of an environment on upsun project, into the same environment or a new one',
        inputSchema: {
          project_id: Schema.projectId(),
          environment_name: Schema.environmentName(),
          backup_id: Schema.backupId(),
          target_environment_name: Schema.environmentName()
            .optional()
            .describe('Environment to restore into. Default: the same environment.'),
          no_code: z.boolean().default(false).describe('Restore only the data, not the code.'),
          no_resources: z
            .boolean()
            .default(false)
            .describe('Keep the current resources, not those of the backup.'),
          resources_init: z
            .enum(Resources8InitEnum)
            .default('backup')
            .describe('Resources for services that the environment does not have yet.'),
        },
      },
      ToolWrapper.trace(
        'restore-backup',
        async ({
          project_id,
          environment_name,
          backup_id,
          target_environment_name,
          no_code,
          no_resources,
          resources_init,
        }) => {
          Assert.pathSegments({ project_id, environment_name, backup_id });
          log.debug(
            `Restore Backup ${backup_id} of Environment ${environment_name} to ${target_environment_name ?? environment_name} in Project ${project_id}`
          );
          // BackupsTask.restore() sends a null environment_name, and types `init` with an enum
          // that lacks "backup" and "parent".
          const result = await new EnvironmentBackupsApi(adapter.client.apiConfig).restoreBackup({
            projectId: project_id,
            environmentId: environment_name,
            backupId: backup_id,
            environmentRestoreInput: {
              // Omitted, not null: the API answers 500 to a null environment_name.
              environmentName: target_environment_name,
              restoreCode: !no_code,
              restoreResources: !no_resources,
              resources: { init: resources_init },
            },
          });
          return Response.json(result);
        }
      )
    );
  }
}
