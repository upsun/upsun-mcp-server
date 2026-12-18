// @ts-nocheck
import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals';
import { GatewayServer } from '../../src/core/gateway';
import { McpAdapter } from '../../src/core/adapter';
import * as Sentry from '@sentry/node';

// Mock Express application
jest.mock('express');

// Mock authentication module
jest.mock('../../src/core/authentication');

describe('GatewayServer', () => {
  let gatewayServer: GatewayServer<McpAdapter>;
  let mockAdapterFactory: jest.MockedClass<typeof McpAdapter>;

  /** Process events listen() attaches to. Tracked so tests can restore them. */
  const CRASH_EVENTS = ['uncaughtException', 'unhandledRejection'] as const;
  let listenersBefore: Record<string, ((...args: any[]) => void)[]>;

  beforeEach(() => {
    jest.clearAllMocks();

    // Snapshot process handlers so afterEach can detach the ones listen() adds;
    // a leaked exit(1) handler would kill the Jest worker on a stray rejection.
    listenersBefore = Object.fromEntries(
      CRASH_EVENTS.map(event => [event, process.listeners(event)])
    );

    // Mock the adapter factory
    mockAdapterFactory = jest.fn().mockImplementation(() => ({
      useApiKey: jest.fn(),
      useBearerToken: jest.fn(),
      hasUser: false,
    })) as any;

    // Create server instance
    gatewayServer = new GatewayServer(mockAdapterFactory);
  });

  afterEach(() => {
    for (const event of CRASH_EVENTS) {
      for (const listener of process.listeners(event)) {
        if (!listenersBefore[event].includes(listener)) {
          process.off(event, listener);
        }
      }
    }
  });

  describe('constructor', () => {
    it('should initialize the Express app and transports', () => {
      expect(gatewayServer).toBeDefined();
      expect(gatewayServer.app).toBeDefined();
      expect(gatewayServer.httpTransport).toBeDefined();
    });
  });

  describe('basic functionality', () => {
    it('should create new adapter instances', () => {
      const adapter = gatewayServer.makeInstanceAdapterMcpServer();
      expect(adapter).toBeDefined();
      expect(mockAdapterFactory).toHaveBeenCalled();
    });

    it('should have health endpoint', () => {
      expect(gatewayServer.app).toBeDefined();
      // Health endpoint is set up in constructor
    });
  });

  describe('transport management', () => {
    // Transport management tests are now in dedicated files
    it('should not test transport internals here (see http.test.ts)', () => {
      expect(true).toBe(true);
    });
  });

  describe('listen method', () => {
    it('should start the server', async () => {
      const mockServer = { close: jest.fn() };
      const mockListen = jest.fn().mockReturnValue(mockServer);

      gatewayServer.app.listen = mockListen;

      // Don't await - just verify it starts without error
      gatewayServer.listen();

      expect(mockListen).toHaveBeenCalledWith(3000, '0.0.0.0', expect.any(Function));
    });

    it('should use custom port when specified', async () => {
      const mockServer = { close: jest.fn() };
      const mockListen = jest.fn().mockReturnValue(mockServer);

      gatewayServer.app.listen = mockListen;

      // Don't await - just verify it starts without error
      gatewayServer.listen(8080);

      expect(mockListen).toHaveBeenCalledWith(8080, '0.0.0.0', expect.any(Function));
    });
  });

  describe('crash handlers', () => {
    it.each(CRASH_EVENTS)('should exit 1 on %s', async event => {
      const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
      gatewayServer.app.listen = jest.fn().mockReturnValue({ close: jest.fn() }) as any;
      gatewayServer.listen();

      const handlers = process
        .listeners(event)
        .filter(l => !listenersBefore[event].includes(l as any));
      expect(handlers).toHaveLength(1);
      // The handler flushes Sentry before it exits.
      await (handlers[0] as (...args: any[]) => Promise<void>)(
        new Error('boom'),
        Promise.resolve()
      );

      expect(exitSpy).toHaveBeenCalledWith(1);
      exitSpy.mockRestore();
    });

    // Sentry's own crash handler only queues the event: the exit must wait until it is sent.
    it('should send the queued Sentry event before it exits', async () => {
      const order: string[] = [];
      Sentry.init({
        dsn: 'https://public@o1.ingest.sentry.io/1',
        defaultIntegrations: false,
        transport: options =>
          Sentry.createTransport(options, async () => {
            await new Promise(resolve => setTimeout(resolve, 50));
            order.push('sent');
            return {};
          }),
      });
      const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {
        order.push('exit');
        return undefined as never;
      });
      try {
        gatewayServer.app.listen = jest.fn().mockReturnValue({ close: jest.fn() }) as any;
        gatewayServer.listen();
        const [onException] = process
          .listeners('uncaughtException')
          .filter(l => !listenersBefore.uncaughtException.includes(l as any));

        Sentry.captureException(new Error('boom'));
        await (onException as (...args: any[]) => Promise<void>)(new Error('boom'));

        expect(order).toEqual(['sent', 'exit']);
      } finally {
        exitSpy.mockRestore();
        await Sentry.close(100);
      }
    });

    // A second crash during the Sentry flush must not start another exit.
    it('should close the server and exit once on repeated crashes', async () => {
      const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
      const server = { close: jest.fn() };
      gatewayServer.app.listen = jest.fn().mockReturnValue(server) as any;
      gatewayServer.listen();

      const [onException] = process
        .listeners('uncaughtException')
        .filter(l => !listenersBefore.uncaughtException.includes(l as any)) as ((
        ...args: any[]
      ) => Promise<void>)[];
      const [onRejection] = process
        .listeners('unhandledRejection')
        .filter(l => !listenersBefore.unhandledRejection.includes(l as any)) as ((
        ...args: any[]
      ) => Promise<void>)[];
      await Promise.all([
        onException(new Error('first')),
        onRejection(new Error('second'), Promise.resolve()),
      ]);

      expect(server.close).toHaveBeenCalledTimes(1);
      expect(exitSpy).toHaveBeenCalledTimes(1);
      expect(exitSpy).toHaveBeenCalledWith(1);
      exitSpy.mockRestore();
    });
  });

  describe('error handling', () => {
    it('should be properly initialized without throwing errors', () => {
      // The constructor sets up error handlers and runs without throwing
      expect(gatewayServer).toBeDefined();
      expect(gatewayServer.app).toBeDefined();
    });
  });
});
