import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals';
import { McpAdapter } from '../../src/core/adapter.js';
import { registerSshKey } from '../../src/command/ssh.js';
import { setupTestEnvironment, teardownTestEnvironment } from '../helpers/test-env.js';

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

// Mock the Upsun client (add methods here if needed)
const mockClient: any = {};

// Mock the adapter (single global declaration)
const mockAdapter: McpAdapter = {
  client: mockClient,
  server: {
    tool: jest.fn(),
  },
  isMode: () => true,
} as any;

describe('SSH Key Command Module', () => {
  let toolCallbacks: Record<string, any> = {};
  let sshMock: { add: jest.Mock; delete: jest.Mock; get: jest.Mock };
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

    // Add the complete mock for ssh with explicit typing to avoid TS warning
    // Use jest.Mock<any, any> to avoid 'never' type error
    // Explicitly type as any to avoid TS 'never' assignment errors
    // Declare sshMock with jest.fn() only
    sshMock = {
      add: jest.fn() as jest.Mock,
      delete: jest.fn() as jest.Mock,
      get: jest.fn() as jest.Mock,
    };
    (sshMock.add as any).mockResolvedValue('sshkey-added');
    (sshMock.delete as any).mockResolvedValue(undefined);
    (sshMock.get as any).mockResolvedValue({ id: 'sshkey-1', type: 'rsa' });
    (mockAdapter as any).client.ssh = sshMock;
  });

  afterEach(() => {
    teardownTestEnvironment(originalEnv);
    jest.restoreAllMocks();
  });

  describe('registerSshKey function', () => {
    it('should register all SSH key tools', () => {
      registerSshKey(mockAdapter);

      expect(mockAdapter.server.registerTool).toHaveBeenCalledTimes(2);

      // Verify all tools are registered
      expect(toolCallbacks['add-sshkey']).toBeDefined();
      expect(toolCallbacks['delete-sshkey']).toBeDefined();
    });

    it('should register tools with correct names and descriptions', () => {
      registerSshKey(mockAdapter);

      const calls = (mockAdapter.server.registerTool as unknown as jest.Mock).mock.calls;

      expect(calls[0]).toEqual([
        'add-sshkey',
        {
          annotations: { destructiveHint: false },
          description: 'Add a SSH key on upsun account',
          inputSchema: expect.any(Object),
        },
        expect.any(Function),
      ]);

      expect(calls[1]).toEqual([
        'delete-sshkey',
        {
          annotations: { destructiveHint: true },
          description: 'Delete a SSH key of upsun account',
          inputSchema: expect.any(Object),
        },
        expect.any(Function),
      ]);
    });
  });

  describe('add-sshkey tool', () => {
    beforeEach(() => {
      registerSshKey(mockAdapter);
    });

    it('should register and return the added SSH key with RSA key', async () => {
      const callback = toolCallbacks['add-sshkey'];
      const params = {
        user_id: 'user-123',
        ssh_key: 'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQC7vbqajDhA... user@example.com',
        label: 'laptop-key-1',
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [{ type: 'text', text: JSON.stringify('sshkey-added', null, 2) }],
      });
      expect(sshMock.add).toHaveBeenCalledTimes(1);
      expect(sshMock.add).toHaveBeenCalledWith(
        'user-123',
        'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQC7vbqajDhA... user@example.com',
        'laptop-key-1'
      );
    });

    it('should add the SSH key without a label', async () => {
      const callback = toolCallbacks['add-sshkey'];
      const params = {
        user_id: 'user-123',
        ssh_key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGbPhiQgg... user@example.com',
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [{ type: 'text', text: JSON.stringify('sshkey-added', null, 2) }],
      });
      expect(sshMock.add).toHaveBeenCalledTimes(1);
      expect(sshMock.add).toHaveBeenCalledWith(
        'user-123',
        'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGbPhiQgg... user@example.com',
        undefined
      );
    });

    it('should register and return the added SSH key with ED25519 key', async () => {
      const callback = toolCallbacks['add-sshkey'];
      const params = {
        user_id: 'user-456',
        ssh_key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGbPhiQgg... user@work.com',
        label: 'work-laptop',
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [{ type: 'text', text: JSON.stringify('sshkey-added', null, 2) }],
      });
      expect(sshMock.add).toHaveBeenCalledWith(params.user_id, params.ssh_key, params.label);
    });

    it('should handle different key types and formats', async () => {
      const callback = toolCallbacks['add-sshkey'];
      const testCases = [
        {
          user_id: 'user-789',
          ssh_key: 'ssh-dss AAAAB3NzaC1kc3MAAACBAO8... legacy@key.com',
          label: 'legacy-key',
        },
        {
          user_id: 'user-abc',
          ssh_key: 'ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNo... ec@key.com',
          label: 'ec-key',
        },
      ];

      for (const params of testCases) {
        const result = await callback(params);
        expect(result).toEqual({
          content: [{ type: 'text', text: JSON.stringify('sshkey-added', null, 2) }],
        });
        expect(sshMock.add).toHaveBeenCalledWith(params.user_id, params.ssh_key, params.label);
      }
    });

    it('should handle keys with special characters in identifiers', async () => {
      const callback = toolCallbacks['add-sshkey'];
      const params = {
        user_id: 'user-special-123',
        ssh_key: 'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQC7vbqa... test@host',
        label: 'deploy-key-production-2024',
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [{ type: 'text', text: JSON.stringify('sshkey-added', null, 2) }],
      });
      expect(sshMock.add).toHaveBeenCalledWith(params.user_id, params.ssh_key, params.label);
    });

    it('should handle corporate user IDs', async () => {
      const callback = toolCallbacks['add-sshkey'];
      const params = {
        user_id: 'corp-user-enterprise-456',
        ssh_key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGbPhiQgg... corp@company.com',
        label: 'corporate-access-key',
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [{ type: 'text', text: JSON.stringify('sshkey-added', null, 2) }],
      });
      expect(sshMock.add).toHaveBeenCalledWith(params.user_id, params.ssh_key, params.label);
    });
  });

  describe('delete-sshkey tool', () => {
    beforeEach(() => {
      registerSshKey(mockAdapter);
    });

    it('should delete the SSH key and return a confirmation text', async () => {
      const callback = toolCallbacks['delete-sshkey'];
      const params = {
        user_id: 'user-123',
        key_id: '4821',
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [{ type: 'text', text: `SSH key ${params.key_id} deleted` }],
      });
      expect(sshMock.delete).toHaveBeenCalledWith(params.user_id, params.key_id);
    });

    it('should delete keys of different users', async () => {
      const callback = toolCallbacks['delete-sshkey'];
      const testCases = [
        { user_id: 'user-456', key_id: '1001' },
        { user_id: 'user-789', key_id: '1002' },
        { user_id: 'user-abc', key_id: '1003' },
      ];

      for (const params of testCases) {
        const result = await callback(params);
        expect(result).toEqual({
          content: [{ type: 'text', text: `SSH key ${params.key_id} deleted` }],
        });
        expect(sshMock.delete).toHaveBeenCalledWith(params.user_id, params.key_id);
      }
    });

    it('should handle deletion of production keys', async () => {
      const callback = toolCallbacks['delete-sshkey'];
      const params = {
        user_id: 'production-user',
        key_id: '987654',
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [{ type: 'text', text: `SSH key ${params.key_id} deleted` }],
      });
      expect(sshMock.delete).toHaveBeenCalledWith(params.user_id, params.key_id);
    });

    it('should pass a large key ID through as a string', async () => {
      const callback = toolCallbacks['delete-sshkey'];
      const params = {
        user_id: 'admin-user',
        key_id: '2147483647',
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [{ type: 'text', text: `SSH key ${params.key_id} deleted` }],
      });
      expect(sshMock.delete).toHaveBeenCalledWith(params.user_id, params.key_id);
    });
  });

  describe('parameter validation and edge cases', () => {
    beforeEach(() => {
      registerSshKey(mockAdapter);
    });

    it('should handle all tools with minimal required parameters', async () => {
      const callbacks = [
        {
          name: 'add-sshkey',
          params: {
            user_id: 'u',
            ssh_key: 'ssh-rsa AAAA... test@test.com',
          },
        },
        {
          name: 'delete-sshkey',
          params: {
            user_id: 'u',
            key_id: 'k',
          },
        },
      ];

      for (const { name, params } of callbacks) {
        const callback = toolCallbacks[name];
        const result = await callback(params);
        const expected =
          name === 'add-sshkey' ? JSON.stringify('sshkey-added', null, 2) : 'SSH key k deleted';
        expect(result).toEqual({
          content: [{ type: 'text', text: expected }],
        });
      }

      expect(sshMock.add).toHaveBeenCalledWith('u', 'ssh-rsa AAAA... test@test.com', undefined);
      expect(sshMock.delete).toHaveBeenCalledWith('u', 'k');
    });

    it('should handle very long SSH keys', async () => {
      const callback = toolCallbacks['add-sshkey'];
      const longKey = 'ssh-rsa ' + 'A'.repeat(2048) + ' very-long-key@example.com';
      const params = {
        user_id: 'user-long-key',
        ssh_key: longKey,
        label: 'ultra-secure-key',
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [{ type: 'text', text: JSON.stringify('sshkey-added', null, 2) }],
      });
      expect(sshMock.add).toHaveBeenCalledWith(params.user_id, params.ssh_key, params.label);
    });

    it('should handle numeric user IDs', async () => {
      const callback = toolCallbacks['delete-sshkey'];
      const params = {
        user_id: '123456789',
        key_id: '12345',
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [{ type: 'text', text: 'SSH key 12345 deleted' }],
      });
      // The key ID must stay a string, with no numeric conversion
      expect(sshMock.delete).toHaveBeenCalledWith('123456789', '12345');
      expect(sshMock.delete).not.toHaveBeenCalledWith('123456789', 12345);
    });

    it('should handle UUID-style user IDs', async () => {
      const callback = toolCallbacks['delete-sshkey'];
      const params = {
        user_id: '550e8400-e29b-41d4-a716-446655440000',
        key_id: '67890',
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [{ type: 'text', text: `SSH key ${params.key_id} deleted` }],
      });
      expect(sshMock.delete).toHaveBeenCalledWith(params.user_id, params.key_id);
    });

    it('should handle special characters in key content', async () => {
      const callback = toolCallbacks['add-sshkey'];
      const params = {
        user_id: 'special-user',
        ssh_key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGbPhiQgg+/=special user@host.domain.co.uk',
        label: 'special-chars-key-2024',
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [{ type: 'text', text: JSON.stringify('sshkey-added', null, 2) }],
      });
      expect(sshMock.add).toHaveBeenCalledWith(params.user_id, params.ssh_key, params.label);
    });

    it('should handle international characters in identifiers', async () => {
      const callback = toolCallbacks['add-sshkey'];
      const params = {
        user_id: 'usuario-español-123',
        ssh_key: 'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQC7vbqa... usuario@empresa.es',
        label: 'clave-acceso-producción',
      };

      const result = await callback(params);

      expect(result).toEqual({
        content: [{ type: 'text', text: JSON.stringify('sshkey-added', null, 2) }],
      });
      expect(sshMock.add).toHaveBeenCalledWith(params.user_id, params.ssh_key, params.label);
    });
  });
});
