import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals';
import { McpAdapter } from '../../src/core/adapter.js';
import { registerProject } from '../../src/command/project.js';
import { setupTestEnvironment, teardownTestEnvironment } from '../helpers/test-env.js';
import { SubscriptionsApi } from 'upsun-sdk-node';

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
// Mock adapter and client
const mockProjectsApi = {
  create: jest.fn(),
  delete: jest.fn(),
  info: jest.fn(),
  list: jest.fn(),
};

const mockClient: any = {
  projects: mockProjectsApi,
};
const mockAdapter: McpAdapter = {
  client: mockClient,
  server: { tool: jest.fn() },
  isMode: () => true,
} as any;

const mockProject = {
  id: 'test-project-13',
  name: 'Test Project',
  status: 'active',
  created_at: '2025-05-28T00:00:00Z',
  organization_id: 'org-123',
  region: 'eu-west-1',
  default_branch: 'main',
};
const mockProjectList = [
  mockProject,
  { ...mockProject, id: 'test-project-14', name: 'Another Project' },
];
const mockCreateResult = { id: 'sub-123', status: 'active' };
const mockDeleteResult = { success: true, message: 'Project deleted successfully' };

let toolCallbacks: Record<string, any> = {};
let mockGetOrgSubscription: jest.SpiedFunction<any>;

describe('Project Command Module', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    setupTestEnvironment(jest, originalEnv);
    jest.clearAllMocks();
    toolCallbacks = {};
    // Setup mock server.registerTool to capture callbacks (3 params: name, config, callback)
    (mockAdapter.server.registerTool as any) = jest.fn(
      (name: string, _config: any, callback: any) => {
        toolCallbacks[name] = callback;
        return mockAdapter.server;
      }
    );
    // Setup default mock responses
    mockClient.projects.create.mockResolvedValue(mockCreateResult);
    mockClient.projects.delete.mockResolvedValue(mockDeleteResult);
    mockClient.projects.info.mockResolvedValue(mockProject);
    mockClient.projects.list.mockResolvedValue(mockProjectList);
    mockGetOrgSubscription = jest
      .spyOn(SubscriptionsApi.prototype, 'getOrgSubscription')
      .mockResolvedValue({ ...mockProject, status: 'active' });
  });
  afterEach(() => {
    teardownTestEnvironment(originalEnv);
    jest.restoreAllMocks();
  });

  it('registerProject registers all tools', () => {
    registerProject(mockAdapter);
    expect(mockAdapter.server.registerTool).toHaveBeenCalledTimes(4);
    expect(toolCallbacks['create-project']).toBeDefined();
    expect(toolCallbacks['delete-project']).toBeDefined();
    expect(toolCallbacks['info-project']).toBeDefined();
    expect(toolCallbacks['list-project']).toBeDefined();
  });

  describe('create-project', () => {
    beforeEach(() => {
      registerProject(mockAdapter);
    });
    it('creates a project and waits for active', async () => {
      // Simulate project not active at first
      mockClient.projects.create.mockResolvedValue({ id: 'sub-123' });
      mockGetOrgSubscription
        .mockResolvedValueOnce({ ...mockProject, status: 'pending' })
        .mockResolvedValueOnce({ ...mockProject, status: 'active' });
      // Patch setTimeout to run instantly
      const origSetTimeout = globalThis.setTimeout;
      globalThis.setTimeout = ((cb: any) => {
        cb();
        return 1 as any;
      }) as any;
      const result = await toolCallbacks['create-project']({
        organization_id: 'org-123',
        name: 'Test Project',
        region_host: 'eu-5.platform.sh',
      });
      expect(mockClient.projects.create).toHaveBeenCalledWith('org-123', 'eu-5.platform.sh', {
        projectTitle: 'Test Project',
        defaultBranch: undefined,
      });
      expect(mockGetOrgSubscription).toHaveBeenCalledTimes(2);
      expect(mockGetOrgSubscription).toHaveBeenCalledWith({
        organizationId: 'org-123',
        subscriptionId: 'sub-123',
      });
      expect(result).toHaveProperty('content');
      globalThis.setTimeout = origSetTimeout;
    });
    it('throws when the created subscription has no ID', async () => {
      mockClient.projects.create.mockResolvedValue({});
      await expect(
        toolCallbacks['create-project']({
          organization_id: 'org-123',
          name: 'Test Project',
          region_host: 'eu-5.platform.sh',
        })
      ).rejects.toThrow('Subscription ID is missing');
      expect(mockGetOrgSubscription).not.toHaveBeenCalled();
    });
    it('creates a project with custom default branch', async () => {
      const result = await toolCallbacks['create-project']({
        organization_id: 'org-123',
        name: 'Test Project',
        region_host: 'eu-5.platform.sh',
        default_branch: 'develop',
      });
      expect(mockClient.projects.create).toHaveBeenCalledWith('org-123', 'eu-5.platform.sh', {
        projectTitle: 'Test Project',
        defaultBranch: 'develop',
      });
      expect(result).toHaveProperty('content');
    });
    it('throws on project creation error', async () => {
      mockClient.projects.create.mockRejectedValueOnce(new Error('fail'));
      await expect(
        toolCallbacks['create-project']({
          organization_id: 'org-123',
          name: 'Test Project',
          region_host: 'eu-5.platform.sh',
        })
      ).rejects.toThrow('fail');
    });
  });

  describe('delete-project', () => {
    beforeEach(() => {
      registerProject(mockAdapter);
    });

    it('deletes a project successfully', async () => {
      // The API answers 204 with no body, so the SDK resolves to undefined.
      mockClient.projects.delete.mockResolvedValueOnce(undefined);
      const result = await toolCallbacks['delete-project']({ project_id: 'test-project-13' });
      expect(mockClient.projects.delete).toHaveBeenCalledWith('test-project-13');
      expect(result).toEqual({
        content: [{ type: 'text', text: 'Project test-project-13 is being deleted' }],
      });
    });

    it('handles delete errors', async () => {
      mockClient.projects.delete.mockRejectedValueOnce(new Error('Delete failed'));
      await expect(
        toolCallbacks['delete-project']({ project_id: 'test-project-13' })
      ).rejects.toThrow('Delete failed');
    });
  });

  describe('info-project', () => {
    beforeEach(() => {
      registerProject(mockAdapter);
    });

    it('gets project info successfully', async () => {
      const result = await toolCallbacks['info-project']({ project_id: 'test-project-13' });
      expect(mockClient.projects.info).toHaveBeenCalledWith('test-project-13');
      expect(result).toHaveProperty('content');
    });

    it('handles info errors', async () => {
      mockClient.projects.info.mockRejectedValueOnce(new Error('Info failed'));
      await expect(
        toolCallbacks['info-project']({ project_id: 'test-project-13' })
      ).rejects.toThrow('Info failed');
    });
  });

  describe('list-project', () => {
    beforeEach(() => {
      registerProject(mockAdapter);
    });

    it('lists projects successfully', async () => {
      const result = await toolCallbacks['list-project']({ organization_id: 'org-123' });
      expect(mockClient.projects.list).toHaveBeenCalledWith('org-123', {
        pageSize: undefined,
        pageBefore: undefined,
        pageAfter: undefined,
      });
      expect(result).toHaveProperty('content');
    });

    it('handles list errors', async () => {
      mockClient.projects.list.mockRejectedValueOnce(new Error('List failed'));
      await expect(toolCallbacks['list-project']({ organization_id: 'org-123' })).rejects.toThrow(
        'List failed'
      );
    });

    it('handles empty project list', async () => {
      mockClient.projects.list.mockResolvedValueOnce([]);
      const result = await toolCallbacks['list-project']({ organization_id: 'org-123' });
      expect(result).toHaveProperty('content');
    });

    it('forwards pagination params to the SDK', async () => {
      await toolCallbacks['list-project']({
        organization_id: 'org-123',
        page_size: 100,
      });
      expect(mockClient.projects.list).toHaveBeenCalledWith('org-123', {
        pageSize: 100,
        pageBefore: undefined,
        pageAfter: undefined,
      });
    });

    it('extracts cursor from a next-link URL', async () => {
      await toolCallbacks['list-project']({
        organization_id: 'org-123',
        page_link:
          'https://api.upsun.com/organizations/org-123/projects?pageAfter=cursor-xyz&pageSize=50',
      });
      expect(mockClient.projects.list).toHaveBeenCalledWith('org-123', {
        pageSize: 50,
        pageBefore: undefined,
        pageAfter: 'cursor-xyz',
      });
    });
  });

  describe('isMode restrictions', () => {
    it('should not register create-project when isMode is false', () => {
      const readonlyAdapter = {
        ...mockAdapter,
        isMode: () => false,
      } as any;

      const toolCalls: string[] = [];
      (readonlyAdapter.server.registerTool as jest.Mock) = jest.fn((...args: any[]) => {
        toolCalls.push(args[0] as string);
        return readonlyAdapter.server;
      });

      registerProject(readonlyAdapter);

      expect(toolCalls).not.toContain('create-project');
      expect(toolCalls).not.toContain('delete-project');
      expect(toolCalls).toContain('info-project');
      expect(toolCalls).toContain('list-project');
    });
  });
});
