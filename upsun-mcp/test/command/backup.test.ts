import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals';
import { Configuration } from 'upsun-sdk-node';
import { z } from 'zod';
import { McpAdapter } from '../../src/core/adapter';
import { registerBackup } from '../../src/command/backup';
import { setupTestEnvironment, teardownTestEnvironment } from '../helpers/test-env.js';

// --- GLOBAL MOCKS & CONSTANTS ---
const acceptedResponse = { code: 200, message: 'TODO', status: 'TODO' };
const backup = {
  createdAt: '',
  updatedAt: '',
  id: 'TODO',
  attributes: {},
  environment: '',
  project: '',
  status: 'TODO',
  size: 0,
  type: '',
  isLive: false,
  createdBy: '',
  expiresAt: '',
  meta: {},
  index: 0,
  commitId: '',
  safe: false,
  sizeOfVolumes: 0,
  volumes: [],
  code: '',
  resources: [],
  description: '',
  sizeUsed: 0,
  deployment: '',
  restorable: false,
  automated: false,
};

// Mock the logger module
const mockLogger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
};

jest.mock('../../src/core/logger', () => ({
  createLogger: jest.fn(() => mockLogger),
}));

const makeMockBackupTask = () =>
  ({
    create: jest.fn(async () => acceptedResponse),
    delete: jest.fn(async () => acceptedResponse),
    get: jest.fn(async (_projectId: string, _environmentId: string, _backupId: string) => backup),
    list: jest.fn(async (_projectId: string, _environmentId: string) => [backup]),
    client: {},
    bckApi: {},
  }) as any;

type FetchMock = jest.Mock<(input: string, init?: RequestInit) => Promise<Response>>;

// restore-backup calls the backups API directly, through the client's fetch.
const restoreFetch = jest.fn() as FetchMock;

const makeMockAdapter = () => {
  const backupApi = makeMockBackupTask();
  return {
    client: {
      backups: backupApi,
      apiConfig: new Configuration({
        basePath: 'https://api.example.test',
        fetchApi: restoreFetch,
      }),
    },
    server: { tool: jest.fn() },
    isMode: () => true,
  } as unknown as McpAdapter;
};

describe('Backup Command Module', () => {
  let toolCallbacks: Record<string, any> = {};
  let toolConfigs: Record<string, any> = {};
  let mockAdapter: McpAdapter;
  const originalEnv = process.env;

  beforeEach(() => {
    setupTestEnvironment(jest, originalEnv);
    jest.clearAllMocks();
    Object.values(mockLogger).forEach(fn => fn.mockClear());
    toolCallbacks = {};
    toolConfigs = {};
    mockAdapter = makeMockAdapter();
    // Setup mock server.registerTool to capture callbacks
    (mockAdapter.server.registerTool as any) = jest
      .fn()
      .mockImplementation((name: any, ...args: any[]) => {
        const callback = args[args.length - 1];
        toolCallbacks[name] = callback;
        toolConfigs[name] = args[0];
        return mockAdapter.server;
      });
  });

  // Real backup IDs are 26 characters of base32 (lower case).
  const realBackupId = 'k2wq7x4ztmhd3rnb5fyc6sjpla';

  async function callThroughInputSchema(tool: string, params: Record<string, unknown>) {
    return toolCallbacks[tool](z.object(toolConfigs[tool].inputSchema).parse(params));
  }

  afterEach(() => {
    teardownTestEnvironment(originalEnv);
    jest.restoreAllMocks();
  });

  describe('registerBackup function', () => {
    it('should register all backup tools', () => {
      registerBackup(mockAdapter);

      expect(mockAdapter.server.registerTool).toHaveBeenCalledTimes(5);

      // Verify all tools are registered
      expect(toolCallbacks['create-backup']).toBeDefined();
      expect(toolCallbacks['delete-backup']).toBeDefined();
      expect(toolCallbacks['get-backup']).toBeDefined();
      expect(toolCallbacks['list-backup']).toBeDefined();
      expect(toolCallbacks['restore-backup']).toBeDefined();
    });

    it('should register tools with correct names and descriptions', () => {
      registerBackup(mockAdapter);

      const calls = (mockAdapter.server.registerTool as unknown as jest.Mock).mock.calls;

      expect(calls[0]).toEqual([
        'create-backup',
        {
          annotations: { destructiveHint: false },
          description: 'Create a backup on upsun project',
          inputSchema: expect.any(Object),
        },
        expect.any(Function),
      ]);

      expect(calls[1]).toEqual([
        'delete-backup',
        {
          annotations: { destructiveHint: true },
          description: 'Delete a backup of upsun project',
          inputSchema: expect.any(Object),
        },
        expect.any(Function),
      ]);

      expect(calls[2]).toEqual([
        'get-backup',
        {
          annotations: { readOnlyHint: true },
          description: 'Get a backup of upsun project',
          inputSchema: expect.any(Object),
        },
        expect.any(Function),
      ]);

      expect(calls[3]).toEqual([
        'list-backup',
        {
          annotations: { readOnlyHint: true },
          description: 'List all backups of upsun project',
          inputSchema: expect.any(Object),
        },
        expect.any(Function),
      ]);

      expect(calls[4]).toEqual([
        'restore-backup',
        {
          annotations: { destructiveHint: true },
          description:
            'Restore a backup of an environment on upsun project, into the same environment or a new one',
          inputSchema: expect.any(Object),
        },
        expect.any(Function),
      ]);
    });
  });

  describe('create-backup tool', () => {
    beforeEach(() => {
      registerBackup(mockAdapter);
    });

    it('should return TODO for create backup', async () => {
      const callback = toolCallbacks['create-backup'];
      const params = {
        project_id: 'test-project-13',
        environment_name: 'main',
        is_live: true,
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [
          {
            type: 'text',
            text: JSON.stringify(acceptedResponse, null, 2),
          },
        ],
      });
    });

    it('should handle create backup with default parameters', async () => {
      const callback = toolCallbacks['create-backup'];
      const params = {
        project_id: 'test-project-13',
        environment_name: 'main',
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [
          {
            type: 'text',
            text: JSON.stringify(acceptedResponse, null, 2),
          },
        ],
      });
    });

    it('should handle create backup with is_live false', async () => {
      const callback = toolCallbacks['create-backup'];
      const params = {
        project_id: 'test-project-13',
        environment_name: 'staging',
        is_live: false,
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [
          {
            type: 'text',
            text: JSON.stringify(acceptedResponse, null, 2),
          },
        ],
      });
    });
  });

  describe('delete-backup tool', () => {
    beforeEach(() => {
      registerBackup(mockAdapter);
    });

    it('accepts a real backup ID through the input schema and deletes that backup', async () => {
      await callThroughInputSchema('delete-backup', {
        project_id: 'abcdefghijklm',
        environment_name: 'main',
        backup_id: realBackupId,
      });

      expect(mockAdapter.client.backups.delete).toHaveBeenCalledWith(
        'abcdefghijklm',
        'main',
        realBackupId
      );
    });

    it('should return TODO for delete backup', async () => {
      const callback = toolCallbacks['delete-backup'];
      const params = {
        project_id: 'test-project-13',
        environment_name: 'main',
        backup_id: 'backup-123',
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [
          {
            type: 'text',
            text: JSON.stringify(acceptedResponse, null, 2),
          },
        ],
      });
    });

    it('should handle different backup IDs', async () => {
      const callback = toolCallbacks['delete-backup'];
      const params = {
        project_id: 'test-project-13',
        environment_name: 'staging',
        backup_id: 'backup-456-auto',
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [
          {
            type: 'text',
            text: JSON.stringify(acceptedResponse, null, 2),
          },
        ],
      });
    });
  });

  describe('get-backup tool', () => {
    beforeEach(() => {
      registerBackup(mockAdapter);
    });

    it('accepts a real backup ID through the input schema and gets that backup', async () => {
      await callThroughInputSchema('get-backup', {
        project_id: 'abcdefghijklm',
        environment_name: 'main',
        backup_id: realBackupId,
      });

      expect(mockAdapter.client.backups.get).toHaveBeenCalledWith(
        'abcdefghijklm',
        'main',
        realBackupId
      );
    });

    it('should return the mocked backup object for get-backup', async () => {
      const callback = toolCallbacks['get-backup'];
      const params = {
        project_id: 'test-project-13',
        environment_name: 'main',
        backup_id: 'backup-123',
      };

      const result = await callback(params);

      // Use toMatchObject to ignore extra properties in backup
      expect(result.content[0].type).toBe('text');
      const parsed = JSON.parse(result.content[0].text);
      expect(parsed).toMatchObject({
        createdAt: '',
        updatedAt: '',
        id: 'TODO',
        attributes: {},
        environment: '',
        project: '',
        status: 'TODO',
        size: 0,
        type: '',
        isLive: false,
        createdBy: '',
        expiresAt: '',
        meta: {},
        index: 0,
        commitId: '',
        safe: false,
        sizeOfVolumes: 0,
        volumes: [],
        code: '',
        resources: [],
        description: '',
      });
    });

    it('should return the mocked backup object for get-backup with different environments', async () => {
      const callback = toolCallbacks['get-backup'];
      const params = {
        project_id: 'test-project-13',
        environment_name: 'production',
        backup_id: 'backup-daily-001',
      };

      const result = await callback(params);

      expect(result.content[0].type).toBe('text');
      const parsed = JSON.parse(result.content[0].text);
      expect(parsed).toMatchObject({
        createdAt: '',
        updatedAt: '',
        id: 'TODO',
        attributes: {},
        environment: '',
        project: '',
        status: 'TODO',
        size: 0,
        type: '',
        isLive: false,
        createdBy: '',
        expiresAt: '',
        meta: {},
        index: 0,
        commitId: '',
        safe: false,
        sizeOfVolumes: 0,
        volumes: [],
        code: '',
        resources: [],
        description: '',
      });
    });
  });

  describe('list-backup tool', () => {
    beforeEach(() => {
      registerBackup(mockAdapter);
    });

    it('should return TODO for list backups', async () => {
      const callback = toolCallbacks['list-backup'];
      const params = {
        project_id: 'test-project-13',
        environment_name: 'main',
      };

      const result = await callback(params);

      expect(result.content[0].type).toBe('text');
      const parsed = JSON.parse(result.content[0].text);
      expect(Array.isArray(parsed)).toBe(true);
      expect(parsed[0]).toMatchObject({
        createdAt: '',
        updatedAt: '',
        id: 'TODO',
        attributes: {},
        environment: '',
        project: '',
        status: 'TODO',
        size: 0,
        type: '',
        isLive: false,
        createdBy: '',
        expiresAt: '',
        meta: {},
        index: 0,
        commitId: '',
        safe: false,
        sizeOfVolumes: 0,
        volumes: [],
        code: '',
        resources: [],
        description: '',
      });
    });

    it('should handle different environments for listing', async () => {
      const callback = toolCallbacks['list-backup'];
      const params = {
        project_id: 'test-project-13',
        environment_name: 'staging',
      };

      const result = await callback(params);

      expect(result.content[0].type).toBe('text');
      const parsed = JSON.parse(result.content[0].text);
      expect(Array.isArray(parsed)).toBe(true);
      expect(parsed[0]).toMatchObject({
        createdAt: '',
        updatedAt: '',
        id: 'TODO',
        attributes: {},
        environment: '',
        project: '',
        status: 'TODO',
        size: 0,
        type: '',
        isLive: false,
        createdBy: '',
        expiresAt: '',
        meta: {},
        index: 0,
        commitId: '',
        safe: false,
        sizeOfVolumes: 0,
        volumes: [],
        code: '',
        resources: [],
        description: '',
      });
    });
  });

  describe('restore-backup tool', () => {
    beforeEach(() => {
      registerBackup(mockAdapter);
      restoreFetch.mockReset();
      restoreFetch.mockImplementation(
        async () =>
          new Response(JSON.stringify({ status: 'Accepted', code: 202 }), {
            status: 202,
            headers: { 'Content-Type': 'application/json' },
          })
      );
    });

    function restoreRequest(): { url: string; method?: string; body: unknown } {
      const [url, init] = restoreFetch.mock.calls[0];
      return { url, method: init?.method, body: JSON.parse(init?.body as string) };
    }

    it('restores into the same environment, with code and resources by default', async () => {
      const result = await callThroughInputSchema('restore-backup', {
        project_id: 'abcdefghij234',
        environment_name: 'main',
        backup_id: realBackupId,
      });

      expect(restoreRequest()).toEqual({
        url: `https://api.example.test/projects/abcdefghij234/environments/main/backups/${realBackupId}/restore`,
        method: 'POST',
        body: {
          environment_name: null,
          restore_code: true,
          restore_resources: true,
          resources: { init: 'backup' },
        },
      });
      expect(JSON.parse(result.content[0].text)).toEqual({ status: 'Accepted', code: 202 });
    });

    it('maps the options to the restore input', async () => {
      await callThroughInputSchema('restore-backup', {
        project_id: 'abcdefghij234',
        environment_name: 'main',
        backup_id: realBackupId,
        target_environment_name: 'restored',
        no_code: true,
        no_resources: true,
        resources_init: 'parent',
      });

      expect(restoreRequest().body).toEqual({
        environment_name: 'restored',
        restore_code: false,
        restore_resources: false,
        resources: { init: 'parent' },
      });
    });

    it('requires a backup ID', () => {
      expect(() =>
        z
          .object(toolConfigs['restore-backup'].inputSchema)
          .parse({ project_id: 'abcdefghij234', environment_name: 'main' })
      ).toThrow();
    });

    it('refuses an unknown resources_init', () => {
      expect(() =>
        z.object(toolConfigs['restore-backup'].inputSchema).parse({
          project_id: 'abcdefghij234',
          environment_name: 'main',
          backup_id: realBackupId,
          resources_init: 'environment',
        })
      ).toThrow();
    });

    it('throws the API error', async () => {
      restoreFetch.mockImplementation(
        async () =>
          new Response(JSON.stringify({ message: 'Not Found' }), {
            status: 404,
            statusText: 'Not Found',
            headers: { 'Content-Type': 'application/json' },
          })
      );

      await expect(
        callThroughInputSchema('restore-backup', {
          project_id: 'abcdefghij234',
          environment_name: 'main',
          backup_id: realBackupId,
        })
      ).rejects.toThrow('404');
    });
  });

  describe('parameter validation and edge cases', () => {
    beforeEach(() => {
      registerBackup(mockAdapter);
    });

    it('should handle all tools with minimal required parameters', async () => {
      const callbacks = [
        { name: 'create-backup', params: { project_id: 'proj', environment_name: 'env' } },
        {
          name: 'delete-backup',
          params: { project_id: 'proj', environment_name: 'env', backup_id: 'backup' },
        },
        {
          name: 'get-backup',
          params: { project_id: 'proj', environment_name: 'env', backup_id: 'backup' },
        },
        { name: 'list-backup', params: { project_id: 'proj', environment_name: 'env' } },
      ];

      for (const { name, params } of callbacks) {
        const callback = toolCallbacks[name];
        const result = await callback(params);
        let expected;
        if (name === 'get-backup') {
          expect(result.content[0].type).toBe('text');
          const parsed = JSON.parse(result.content[0].text);
          expect(parsed).toMatchObject({
            createdAt: '',
            updatedAt: '',
            id: 'TODO',
            attributes: {},
            environment: '',
            project: '',
            status: 'TODO',
            size: 0,
            type: '',
            isLive: false,
            createdBy: '',
            expiresAt: '',
            meta: {},
            index: 0,
            commitId: '',
            safe: false,
            sizeOfVolumes: 0,
            volumes: [],
            code: '',
            resources: [],
            description: '',
          });
        } else if (name === 'list-backup') {
          expect(result.content[0].type).toBe('text');
          const parsed = JSON.parse(result.content[0].text);
          expect(Array.isArray(parsed)).toBe(true);
          expect(parsed[0]).toMatchObject({
            createdAt: '',
            updatedAt: '',
            id: 'TODO',
            attributes: {},
            environment: '',
            project: '',
            status: 'TODO',
            size: 0,
            type: '',
            isLive: false,
            createdBy: '',
            expiresAt: '',
            meta: {},
            index: 0,
            commitId: '',
            safe: false,
            sizeOfVolumes: 0,
            volumes: [],
            code: '',
            resources: [],
            description: '',
          });
        } else {
          expect(result).toEqual({
            content: [
              {
                type: 'text',
                text: JSON.stringify(acceptedResponse, null, 2),
              },
            ],
          });
        }
      }
    });

    it('should handle special characters in parameters', async () => {
      const callback = toolCallbacks['create-backup'];
      const params = {
        project_id: 'test-project-with-dashes',
        environment_name: 'env_with_underscores',
        is_live: true,
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [
          {
            type: 'text',
            text: JSON.stringify(acceptedResponse, null, 2),
          },
        ],
      });
    });
  });
});
