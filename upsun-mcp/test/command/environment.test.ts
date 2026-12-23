import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals';
import { McpAdapter } from '../../src/core/adapter.js';
import { ClientError } from '../../src/core/errorReporting.js';
import { registerEnvironment } from '../../src/command/environment.js';
import { setupTestEnvironment, teardownTestEnvironment } from '../helpers/test-env.js';
import { REDACTED } from '../../src/core/redact.js';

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

// Explicit mock added for isMode on mockAdapter (single global declaration)
const mockEnvironmentsApi = {
  activate: jest.fn(),
  deactivate: jest.fn(),
  delete: jest.fn(),
  info: jest.fn(),
  list: jest.fn(),
  merge: jest.fn(),
  pause: jest.fn(),
  redeploy: jest.fn(),
  resume: jest.fn(),
  url: jest.fn(),
  urls: jest.fn(),
  getDeployment: jest.fn(),
};

const mockClient: { environments: any } = {
  environments: mockEnvironmentsApi,
};
const mockAdapter: McpAdapter = {
  client: mockClient,
  server: {
    tool: jest.fn(),
  },
  isMode: () => true,
} as any;

// Mock data for testing
const mockEnvironment = {
  id: 'env-main',
  name: 'main',
  type: 'production',
  status: 'active',
  parent: null,
  machineName: 'main-abc123',
  project: 'test-project-13',
  createdAt: new Date('2025-05-28T00:00:00Z'),
  updatedAt: new Date('2025-05-28T12:00:00Z'),
};

const mockEnvironmentList = [
  mockEnvironment,
  {
    id: 'env-staging',
    name: 'staging',
    type: 'development',
    status: 'active',
    parent: 'main',
    machineName: 'staging-def456',
    project: 'test-project-13',
    createdAt: new Date('2025-05-27T00:00:00Z'),
    updatedAt: new Date('2025-05-28T10:00:00Z'),
  },
];

const mockOperationResult = {
  success: true,
  message: 'Operation completed successfully',
  activity_id: 'activity-123',
};

const mockUrls = ['https://main-abc123.upsun.app', 'https://www.example.com'];

const mockDeployment = {
  id: 'current',
  fingerprint: 'abc123',
  webapps: {
    app: {
      name: 'app',
      type: 'nodejs:22',
      variables: { env: { SECRET: 'app-secret' } },
      access: { ssh: 'contributor' },
      hooks: { build: 'npm ci', deploy: 'npm run migrate', postDeploy: null },
      web: { commands: { start: 'node index.js' } },
      endpoints: { http: { host: 'app.internal', port: 8080, password: 'app-password' } },
    },
  },
  workers: {
    'app--queue': {
      name: 'app--queue',
      variables: { env: { WORKER_SECRET: 'worker-secret' } },
      access: { ssh: 'admin' },
      endpoints: { queue: { host: 'queue.internal', password: 'worker-password' } },
    },
  },
  tasks: {
    migrate: {
      name: 'migrate',
      type: 'nodejs:22',
      variables: { env: { TASK_SECRET: 'task-secret' } },
      access: { ssh: 'contributor' },
    },
  },
  services: {
    postgresql: {
      type: 'postgresql:16',
      variables: { SERVICE_SECRET: 'service-secret' },
      access: { ssh: 'viewer' },
      endpoints: {
        postgresql: { host: 'postgresql.internal', port: 5432, password: 'db-password' },
      },
    },
  },
  routes: {
    'https://main-abc123.upsun.app/': {
      type: 'upstream',
      upstream: 'app:http',
      primary: true,
    },
    'https://www.main-abc123.upsun.app/': {
      type: 'redirect',
      to: 'https://main-abc123.upsun.app/',
    },
  },
  restrictRobots: true,
};

// ...existing code...

// ...existing code...

// As the API sends it: environment passwords in clear text, route passwords as crypt hashes.
const withBasicAuth = <T extends object>(value: T): T & { httpAccess: object } => ({
  ...value,
  httpAccess: { isEnabled: true, addresses: [], basicAuth: { alice: 'alice-clear-pw' } },
});

describe('Environment Command Module', () => {
  let toolCallbacks: Record<string, any> = {};
  const originalEnv = process.env;

  beforeEach(() => {
    setupTestEnvironment(jest, originalEnv);
    jest.clearAllMocks();
    toolCallbacks = {};

    // Reset logger mocks
    mockLogger.debug.mockClear();
    mockLogger.info.mockClear();
    mockLogger.warn.mockClear();
    mockLogger.error.mockClear();

    // Setup mock server.registerTool to capture callbacks
    (mockAdapter.server.registerTool as any) = jest
      .fn()
      .mockImplementation((name: any, ...args: any[]) => {
        const callback = args[args.length - 1];
        toolCallbacks[name] = callback;
        return mockAdapter.server;
      });

    // Setup default mock responses
    mockClient.environments.activate.mockResolvedValue(mockOperationResult);
    mockClient.environments.deactivate.mockResolvedValue(mockOperationResult);
    mockClient.environments.delete.mockResolvedValue(mockOperationResult);
    mockClient.environments.info.mockResolvedValue(mockEnvironment);
    mockClient.environments.list.mockResolvedValue(mockEnvironmentList);
    mockClient.environments.merge.mockResolvedValue(mockOperationResult);
    mockClient.environments.pause.mockResolvedValue(mockOperationResult);
    mockClient.environments.redeploy.mockResolvedValue(mockOperationResult);
    mockClient.environments.resume.mockResolvedValue(mockOperationResult);
    mockClient.environments.url.mockResolvedValue(mockUrls);
    mockClient.environments.urls.mockResolvedValue(mockUrls);
    mockClient.environments.getDeployment.mockResolvedValue(mockDeployment);
  });

  afterEach(() => {
    teardownTestEnvironment(originalEnv);
    jest.restoreAllMocks();
  });

  describe('registerEnvironment function', () => {
    it('should register all environment tools', () => {
      registerEnvironment(mockAdapter);

      expect(mockAdapter.server.registerTool).toHaveBeenCalledTimes(11);

      // Verify all tools are registered
      expect(toolCallbacks['activate-environment']).toBeDefined();
      expect(toolCallbacks['deactivate-environment']).toBeDefined();
      expect(toolCallbacks['delete-environment']).toBeDefined();
      expect(toolCallbacks['info-environment']).toBeDefined();
      expect(toolCallbacks['list-environment']).toBeDefined();
      expect(toolCallbacks['merge-environment']).toBeDefined();
      expect(toolCallbacks['pause-environment']).toBeDefined();
      expect(toolCallbacks['redeploy-environment']).toBeDefined();
      expect(toolCallbacks['resume-environment']).toBeDefined();
      expect(toolCallbacks['get-environment-urls']).toBeDefined();
      expect(toolCallbacks['get-environment-deployment']).toBeDefined();
    });

    it('should register tools with correct names and descriptions', () => {
      registerEnvironment(mockAdapter);

      const calls = (mockAdapter.server.registerTool as unknown as jest.Mock).mock.calls;

      expect(calls[0][0]).toBe('activate-environment');
      expect(calls[1][0]).toBe('deactivate-environment');
      expect(calls[2][0]).toBe('delete-environment');
      expect(calls[3][0]).toBe('info-environment');
      expect(calls[4][0]).toBe('list-environment');
      expect(calls[5][0]).toBe('merge-environment');
      expect(calls[6][0]).toBe('pause-environment');
      expect(calls[7][0]).toBe('redeploy-environment');
      expect(calls[8][0]).toBe('resume-environment');
      expect(calls[9][0]).toBe('get-environment-urls');
      expect(calls[10][0]).toBe('get-environment-deployment');
    });
  });

  describe('activate-environment tool', () => {
    beforeEach(() => {
      registerEnvironment(mockAdapter);
    });

    it('should activate an environment successfully', async () => {
      const callback = toolCallbacks['activate-environment'];
      const params = {
        project_id: 'test-project-13',
        environment_name: 'staging',
      };

      const result = await callback(params);

      expect(mockClient.environments.activate).toHaveBeenCalledWith('test-project-13', 'staging');
      expect(result).toEqual({
        content: [
          {
            type: 'text',
            text: JSON.stringify(mockOperationResult, null, 2),
          },
        ],
      });
    });

    it('should handle activate environment errors', async () => {
      const callback = toolCallbacks['activate-environment'];
      const errorMessage = 'Environment cannot be activated';
      mockClient.environments.activate.mockRejectedValue(new Error(errorMessage));

      const params = {
        project_id: 'test-project-13',
        environment_name: 'invalid-env',
      };

      await expect(callback(params)).rejects.toThrow(errorMessage);
    });
  });

  describe('deactivate-environment tool', () => {
    const params = { project_id: 'test-project-13', environment_name: 'feature' };

    beforeEach(() => {
      registerEnvironment(mockAdapter);
      mockClient.environments.info.mockResolvedValue({
        ...mockEnvironment,
        name: 'feature',
        isMain: false,
      });
    });

    it('is marked as destructive', () => {
      const calls = (mockAdapter.server.registerTool as unknown as jest.Mock).mock.calls;
      const [, config] = calls.find(([name]) => name === 'deactivate-environment') as any[];

      expect(config.annotations).toEqual({ destructiveHint: true });
    });

    it('deactivates an environment that is not the default one', async () => {
      const result = await toolCallbacks['deactivate-environment'](params);

      expect(mockClient.environments.deactivate).toHaveBeenCalledWith('test-project-13', 'feature');
      expect(JSON.parse(result.content[0].text)).toEqual(mockOperationResult);
    });

    it('refuses the default environment as a caller error, and does not deactivate it', async () => {
      mockClient.environments.info.mockResolvedValue({ ...mockEnvironment, isMain: true });

      const call = toolCallbacks['deactivate-environment']({ ...params, environment_name: 'main' });

      await expect(call).rejects.toThrow(ClientError);
      await expect(call).rejects.toThrow('main is the default environment of the project');
      expect(mockClient.environments.deactivate).not.toHaveBeenCalled();
    });

    // Without the environment, the tool cannot know if it is the default one.
    it('does not deactivate when the environment cannot be read', async () => {
      mockClient.environments.info.mockRejectedValue(new Error('Environment not found'));

      await expect(toolCallbacks['deactivate-environment'](params)).rejects.toThrow(
        'Environment not found'
      );
      expect(mockClient.environments.deactivate).not.toHaveBeenCalled();
    });

    it('returns the error of the API', async () => {
      mockClient.environments.deactivate.mockRejectedValue(new Error('Forbidden'));

      await expect(toolCallbacks['deactivate-environment'](params)).rejects.toThrow('Forbidden');
    });
  });

  describe('delete-environment tool', () => {
    beforeEach(() => {
      registerEnvironment(mockAdapter);
    });

    it('should delete an environment successfully', async () => {
      const callback = toolCallbacks['delete-environment'];
      const params = {
        project_id: 'test-project-13',
        environment_name: 'staging',
      };

      const result = await callback(params);

      expect(mockClient.environments.delete).toHaveBeenCalledWith('test-project-13', 'staging');
      expect(result).toEqual({
        content: [
          {
            type: 'text',
            text: JSON.stringify(mockOperationResult, null, 2),
          },
        ],
      });
    });

    it('should handle delete environment errors', async () => {
      const callback = toolCallbacks['delete-environment'];
      const errorMessage = 'Cannot delete production environment';
      mockClient.environments.delete.mockRejectedValue(new Error(errorMessage));

      const params = {
        project_id: 'test-project-13',
        environment_name: 'main',
      };

      await expect(callback(params)).rejects.toThrow(errorMessage);
    });
  });

  describe('info-environment tool', () => {
    beforeEach(() => {
      registerEnvironment(mockAdapter);
    });

    it('should return the environment of the SDK', async () => {
      const callback = toolCallbacks['info-environment'];
      const params = {
        project_id: 'test-project-13',
        environment_name: 'main',
      };

      const result = await callback(params);

      expect(mockClient.environments.info).toHaveBeenCalledWith('test-project-13', 'main');
      expect(result).toEqual({
        content: [
          {
            type: 'text',
            text: JSON.stringify(mockEnvironment, null, 2),
          },
        ],
      });
    });

    it('should redact the basic auth passwords and keep the user names', async () => {
      mockClient.environments.info.mockResolvedValue(withBasicAuth(mockEnvironment));

      const result = await toolCallbacks['info-environment']({
        project_id: 'test-project-13',
        environment_name: 'main',
      });

      expect(result.content[0].text).not.toContain('alice-clear-pw');
      expect(JSON.parse(result.content[0].text).httpAccess.basicAuth).toEqual({
        alice: REDACTED,
      });
    });

    it('should handle environment info errors', async () => {
      const callback = toolCallbacks['info-environment'];
      const errorMessage = 'Environment not found';
      mockClient.environments.info.mockRejectedValue(new Error(errorMessage));

      const params = {
        project_id: 'test-project-13',
        environment_name: 'non-existent',
      };

      await expect(callback(params)).rejects.toThrow(errorMessage);
    });
  });

  describe('list-environment tool', () => {
    beforeEach(() => {
      registerEnvironment(mockAdapter);
    });

    it('should return the environments of the SDK', async () => {
      const callback = toolCallbacks['list-environment'];
      const params = {
        project_id: 'test-project-13',
      };

      const result = await callback(params);

      expect(mockClient.environments.list).toHaveBeenCalledWith('test-project-13');
      expect(result).toEqual({
        content: [
          {
            type: 'text',
            text: JSON.stringify(mockEnvironmentList, null, 2),
          },
        ],
      });
    });

    it('should redact the basic auth passwords of each environment', async () => {
      mockClient.environments.list.mockResolvedValue([
        { ...mockEnvironment, httpAccess: { basicAuth: { alice: 'alice-clear-pw' } } },
      ]);

      const result = await toolCallbacks['list-environment']({
        project_id: 'test-project-13',
      });

      expect(result.content[0].text).not.toContain('alice-clear-pw');
      expect(JSON.parse(result.content[0].text)[0].httpAccess.basicAuth).toEqual({
        alice: REDACTED,
      });
    });

    it('should handle empty environment list', async () => {
      const callback = toolCallbacks['list-environment'];
      mockClient.environments.list.mockResolvedValue([]);

      const params = {
        project_id: 'test-project-13',
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [
          {
            type: 'text',
            text: JSON.stringify([], null, 2),
          },
        ],
      });
    });
  });

  describe('merge-environment tool', () => {
    beforeEach(() => {
      registerEnvironment(mockAdapter);
    });

    it('should merge an environment successfully', async () => {
      const callback = toolCallbacks['merge-environment'];
      const params = {
        project_id: 'test-project-13',
        environment_name: 'feature-branch',
      };

      const result = await callback(params);

      expect(mockClient.environments.merge).toHaveBeenCalledWith(
        'test-project-13',
        'feature-branch'
      );
      expect(result).toEqual({
        content: [
          {
            type: 'text',
            text: JSON.stringify(mockOperationResult, null, 2),
          },
        ],
      });
    });

    it('should handle merge environment errors', async () => {
      const callback = toolCallbacks['merge-environment'];
      const errorMessage = 'Cannot merge to production environment';
      mockClient.environments.merge.mockRejectedValue(new Error(errorMessage));

      const params = {
        project_id: 'test-project-13',
        environment_name: 'main',
      };

      await expect(callback(params)).rejects.toThrow(errorMessage);
    });
  });

  describe('pause-environment tool', () => {
    beforeEach(() => {
      registerEnvironment(mockAdapter);
    });

    it('should pause an environment successfully', async () => {
      const callback = toolCallbacks['pause-environment'];
      const params = {
        project_id: 'test-project-13',
        environment_name: 'staging',
      };

      const result = await callback(params);

      expect(mockClient.environments.pause).toHaveBeenCalledWith('test-project-13', 'staging');
      expect(result).toEqual({
        content: [
          {
            type: 'text',
            text: JSON.stringify(mockOperationResult, null, 2),
          },
        ],
      });
    });

    it('should handle pause environment errors', async () => {
      const callback = toolCallbacks['pause-environment'];
      const errorMessage = 'Cannot pause production environment';
      mockClient.environments.pause.mockRejectedValue(new Error(errorMessage));

      const params = {
        project_id: 'test-project-13',
        environment_name: 'main',
      };

      await expect(callback(params)).rejects.toThrow(errorMessage);
    });
  });

  describe('redeploy-environment tool', () => {
    beforeEach(() => {
      registerEnvironment(mockAdapter);
    });

    it('should redeploy an environment successfully', async () => {
      const callback = toolCallbacks['redeploy-environment'];
      const params = {
        project_id: 'test-project-13',
        environment_name: 'main',
      };

      const result = await callback(params);

      expect(mockClient.environments.redeploy).toHaveBeenCalledWith('test-project-13', 'main');
      expect(result).toEqual({
        content: [
          {
            type: 'text',
            text: JSON.stringify(mockOperationResult, null, 2),
          },
        ],
      });
    });

    it('should handle redeploy environment errors', async () => {
      const callback = toolCallbacks['redeploy-environment'];
      const errorMessage = 'Deployment already in progress';
      mockClient.environments.redeploy.mockRejectedValue(new Error(errorMessage));

      const params = {
        project_id: 'test-project-13',
        environment_name: 'main',
      };

      await expect(callback(params)).rejects.toThrow(errorMessage);
    });
  });

  describe('resume-environment tool', () => {
    beforeEach(() => {
      registerEnvironment(mockAdapter);
    });

    it('should resume an environment successfully', async () => {
      const callback = toolCallbacks['resume-environment'];
      const params = {
        project_id: 'test-project-13',
        environment_name: 'staging',
      };

      const result = await callback(params);

      expect(mockClient.environments.resume).toHaveBeenCalledWith('test-project-13', 'staging');
      expect(result).toEqual({
        content: [
          {
            type: 'text',
            text: JSON.stringify(mockOperationResult, null, 2),
          },
        ],
      });
    });

    it('should handle resume environment errors', async () => {
      const callback = toolCallbacks['resume-environment'];
      const errorMessage = 'Environment is already active';
      mockClient.environments.resume.mockRejectedValue(new Error(errorMessage));

      const params = {
        project_id: 'test-project-13',
        environment_name: 'main',
      };

      await expect(callback(params)).rejects.toThrow(errorMessage);
    });
  });

  describe('get-environment-urls tool', () => {
    beforeEach(() => {
      registerEnvironment(mockAdapter);
    });

    it('should get the type and primary flag of each route of the current deployment, keyed by URL', async () => {
      const callback = toolCallbacks['get-environment-urls'];
      const params = {
        project_id: 'test-project-13',
        environment_name: 'main',
      };

      const result = await callback(params);

      expect(mockClient.environments.getDeployment).toHaveBeenCalledWith(
        'test-project-13',
        'main',
        'current'
      );
      expect(JSON.parse(result.content[0].text)).toEqual({
        'https://main-abc123.upsun.app/': { type: 'upstream', primary: true },
        'https://www.main-abc123.upsun.app/': { type: 'redirect', primary: false },
      });
    });

    it('should handle get URLs errors', async () => {
      const callback = toolCallbacks['get-environment-urls'];
      const errorMessage = 'Environment URLs not available';
      mockClient.environments.getDeployment.mockRejectedValue(new Error(errorMessage));

      const params = {
        project_id: 'test-project-13',
        environment_name: 'inactive-env',
      };

      await expect(callback(params)).rejects.toThrow(errorMessage);
    });
  });

  describe('get-environment-deployment tool', () => {
    beforeEach(() => {
      registerEnvironment(mockAdapter);
    });

    it('should return the six keys without secret fields by default', async () => {
      const callback = toolCallbacks['get-environment-deployment'];
      const before = structuredClone(mockDeployment);

      const result = await callback({ project_id: 'test-project', environment_name: 'main' });
      const reply = JSON.parse(result.content[0].text);

      expect(Object.keys(reply).sort()).toEqual(
        ['restrictRobots', 'routes', 'services', 'tasks', 'webapps', 'workers'].sort()
      );
      expect(reply.webapps.app.variables).toBeUndefined();
      expect(reply.webapps.app.access).toBeUndefined();
      expect(reply.workers['app--queue'].variables).toBeUndefined();
      expect(reply.workers['app--queue'].access).toBeUndefined();
      expect(reply.services.postgresql.variables).toBeUndefined();
      expect(reply.services.postgresql.access).toBeUndefined();
      expect(reply.services.postgresql.endpoints.postgresql.password).toBeUndefined();
      expect(reply.services.postgresql.endpoints.postgresql.host).toBe('postgresql.internal');
      expect(reply.webapps.app.endpoints.http.password).toBeUndefined();
      expect(reply.webapps.app.endpoints.http.host).toBe('app.internal');
      expect(reply.workers['app--queue'].endpoints.queue.password).toBeUndefined();
      expect(reply.workers['app--queue'].endpoints.queue.host).toBe('queue.internal');
      expect(reply.routes).toEqual(mockDeployment.routes);
      expect(reply.tasks).toEqual({ migrate: { name: 'migrate', type: 'nodejs:22' } });
      expect(reply.restrictRobots).toBe(true);
      expect(result.content[0].text).not.toContain('secret');
      expect(result.content[0].text).not.toContain('password');

      // The SDK result is not mutated.
      expect(mockDeployment).toEqual(before);
    });

    it('should keep hooks and web.commands by default', async () => {
      const callback = toolCallbacks['get-environment-deployment'];

      const result = await callback({
        project_id: 'test-project',
        environment_name: 'main',
        full: false,
      });
      const reply = JSON.parse(result.content[0].text);

      expect(reply.webapps.app.hooks).toEqual(mockDeployment.webapps.app.hooks);
      expect(reply.webapps.app.web.commands).toEqual({ start: 'node index.js' });
    });

    it('should return the full raw payload with full:true', async () => {
      const callback = toolCallbacks['get-environment-deployment'];

      const result = await callback({
        project_id: 'test-project',
        environment_name: 'main',
        full: true,
      });

      expect(result).toEqual({
        content: [
          {
            type: 'text',
            text: JSON.stringify(mockDeployment, null, 2),
          },
        ],
      });
      const reply = JSON.parse(result.content[0].text);
      expect(reply.services.postgresql.endpoints.postgresql.password).toBe('db-password');
      expect(reply.webapps.app.variables).toEqual(mockDeployment.webapps.app.variables);
    });

    it.each([false, true])(
      'should redact the basic auth passwords of the deployment and its routes (full: %s)',
      async full => {
        mockClient.environments.getDeployment.mockResolvedValue({
          ...withBasicAuth(mockDeployment),
          routes: {
            'https://example.com/': {
              type: 'upstream',
              httpAccess: { basicAuth: { alice: '$6$salt$alice-route-hash' } },
            },
          },
        });

        const result = await toolCallbacks['get-environment-deployment']({
          project_id: 'test-project',
          environment_name: 'main',
          full,
        });
        const reply = JSON.parse(result.content[0].text);

        expect(result.content[0].text).not.toMatch(/alice-clear-pw|alice-route-hash/);
        expect(reply.routes['https://example.com/'].httpAccess.basicAuth).toEqual({
          alice: REDACTED,
        });
        if (full) {
          expect(reply.httpAccess.basicAuth).toEqual({ alice: REDACTED });
        }
      }
    );

    it("should request the 'current' deployment", async () => {
      const callback = toolCallbacks['get-environment-deployment'];

      await callback({ project_id: 'test-project', environment_name: 'main' });

      expect(mockClient.environments.getDeployment).toHaveBeenCalledWith(
        'test-project',
        'main',
        'current'
      );
    });

    it('should not crash on missing maps or malformed entries', async () => {
      const callback = toolCallbacks['get-environment-deployment'];
      mockClient.environments.getDeployment.mockResolvedValue({
        webapps: { app: null },
        services: { db: { type: 'mariadb' }, cache: { endpoints: { redis: null } } },
        routes: { 'https://a/': { type: 'upstream' }, 'https://b/': null },
      });

      const result = await callback({ project_id: 'test-project', environment_name: 'main' });
      const reply = JSON.parse(result.content[0].text);

      expect(Object.keys(reply).sort()).toEqual(['routes', 'services', 'webapps']);
      expect(reply.webapps.app).toBeNull();
      expect(reply.services.db).toEqual({ type: 'mariadb' });
      expect(reply.routes['https://a/']).toEqual({ type: 'upstream' });
    });

    it('should handle a null deployment', async () => {
      const callback = toolCallbacks['get-environment-deployment'];
      mockClient.environments.getDeployment.mockResolvedValue(null);

      const result = await callback({ project_id: 'test-project', environment_name: 'main' });

      expect(JSON.parse(result.content[0].text)).toEqual({});
    });

    it('should handle get deployment errors', async () => {
      const callback = toolCallbacks['get-environment-deployment'];
      const errorMessage = 'Deployment not found';
      mockClient.environments.getDeployment.mockRejectedValue(new Error(errorMessage));

      await expect(
        callback({ project_id: 'test-project', environment_name: 'non-existent' })
      ).rejects.toThrow(errorMessage);
    });
  });

  describe('edge cases and error handling', () => {
    beforeEach(() => {
      registerEnvironment(mockAdapter);
    });

    it('should handle null responses from client', async () => {
      const callback = toolCallbacks['info-environment'];
      mockClient.environments.info.mockResolvedValue(null);

      const params = {
        project_id: 'test-project-13',
        environment_name: 'main',
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [
          {
            type: 'text',
            text: JSON.stringify(null, null, 2),
          },
        ],
      });
    });

    it('should handle network timeouts', async () => {
      const callback = toolCallbacks['activate-environment'];
      mockClient.environments.activate.mockRejectedValue(new Error('Network timeout'));

      const params = {
        project_id: 'test-project-13',
        environment_name: 'staging',
      };

      await expect(callback(params)).rejects.toThrow('Network timeout');
    });
  });
});
