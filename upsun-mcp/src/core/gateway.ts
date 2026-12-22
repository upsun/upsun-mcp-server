import { STATUS_CODES } from 'node:http';
import * as core from 'express-serve-static-core';
import express from 'express';
import { ProtocolErrorCode } from '@modelcontextprotocol/server';

import { McpAdapter } from './adapter.js';
import {
  setupOAuth2Direct,
  createProtectedResourceMetadata,
  getOAuth2Config,
  JwtTokenVerifier,
  requireMcpAuth,
  WritableMode,
} from './authentication.js';
import { oauth2Config } from './config.js';
import { createLogger, flushLogs } from './logger.js';
import { HttpTransport } from './transport/http.js';
import { addSpanEvent } from './telemetry.js';
import { flushSentry, httpStatus, reportError } from './errorReporting.js';

/** HTTP path for MCP streamable transport endpoint */
const HTTP_MCP_PATH = '/mcp';

// Create specialized loggers but use 'log' as variable name for consistency
const coreLog = createLogger('Core');

/**
 * Answers an error of the HTTP layer as JSON-RPC. Express's own handler sends an HTML page with the stack trace.
 * Express finds an error handler by its four parameters.
 */
function handleHttpError(
  error: unknown,
  _req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  reportError(error, { component: 'http' });
  if (res.headersSent) {
    next(error);
    return;
  }
  const status = httpStatus(error) ?? 500;
  const { type, stack } = (error ?? {}) as { type?: unknown; stack?: unknown };
  if (status < 500) {
    // Do not log the message or the error: they can hold the request body, with secrets.
    coreLog.warn(`HTTP ${status}: ${type ?? 'client error'}`);
  } else {
    coreLog.error(`HTTP ${status}: ${stack ?? error}`);
  }
  const message =
    status < 500 && error instanceof Error && error.message
      ? error.message
      : (STATUS_CODES[status] ?? 'Unknown error');
  // body-parser sets this type when the body is not valid JSON.
  const code = type === 'entity.parse.failed' ? ProtocolErrorCode.ParseError : -32000;
  res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });
}

/**
 * HTTP gateway server for MCP communication.
 *
 * Serves the Model Context Protocol (MCP) over stateless Streamable HTTP:
 * each POST is handled by a fresh MCP server instance, with no sessions.
 *
 * @template A - The type of McpAdapter implementation
 */
export class GatewayServer<A extends McpAdapter> {
  readonly httpTransport = new HttpTransport(this);

  /**
   * Creates a new GatewayServer instance.
   *
   * Initializes the Express application and sets up routes for handling MCP requests
   * via the Streamable HTTP transport.
   *
   * @param mcpAdapterServerFactory - Factory function to create MCP adapter instances
   * @param app - Optional Express application instance (creates new one if not provided)
   * @param verifier - Optional bearer token verifier (defaults to the configured JWKS, issuer and resource)
   *
   * @example
   * ```typescript
   * const server = new GatewayServer(MyMcpAdapter);
   * server.listen(3000);
   * ```
   */
  constructor(
    private readonly mcpAdapterServerFactory: new (mode: WritableMode) => A,
    public readonly app: core.Express = express(),
    verifier: JwtTokenVerifier = JwtTokenVerifier.fromConfig(
      createProtectedResourceMetadata(getOAuth2Config(), HTTP_MCP_PATH).resource
    )
  ) {
    coreLog.info('Initializing gateway server instance...');
    this.app.use(express.json());

    // Load OAuth2 metadata (including path-suffixed well-known routes).
    setupOAuth2Direct(this.app, undefined, HTTP_MCP_PATH);

    // Build auth middleware using the SDK's requireBearerAuth for bearer
    // tokens and a fallback for API keys.
    const resourceMetadataUrl = new URL(
      '/.well-known/oauth-protected-resource',
      oauth2Config.resourceUrl
    ).href;
    const authMiddleware = requireMcpAuth(verifier, resourceMetadataUrl);

    this.setupStreamableTransport(authMiddleware);
    this.app.get('/health', (_req, res) => {
      res.status(200).json({ status: 'healthy' });
    });
    this.app.use(handleHttpError);
    coreLog.info('Gateway server instance initialized!');
  }

  /**
   * Creates a new instance of the MCP adapter implementation.
   *
   * A fresh instance is created for each request, so no state is shared
   * between requests.
   *
   * @returns A new MCP adapter instance
   * @private
   */
  public makeInstanceAdapterMcpServer(mode: WritableMode = WritableMode.READONLY): McpAdapter {
    coreLog.debug('Creating new MCP adapter instance...');
    addSpanEvent('mcp-adapter.creating', { mode });
    const adapter = new this.mcpAdapterServerFactory(mode);
    addSpanEvent('mcp-adapter.created', { mode });
    return adapter;
  }

  /**
   * Sets up the stateless Streamable HTTP transport on the MCP endpoint. The
   * SDK handler answers every method, e.g. 405 for legacy GET and DELETE.
   *
   * @private
   */
  private setupStreamableTransport(authMiddleware: express.RequestHandler): void {
    coreLog.debug('Setting up Streamable HTTP transport...');

    this.app.all(HTTP_MCP_PATH, authMiddleware, this.httpTransport.handle.bind(this.httpTransport));
  }

  /**
   * Starts the HTTP server and begins listening for connections.
   *
   * Binds the server to all available network interfaces (0.0.0.0) and displays
   * the endpoint.
   *
   * @param port - Port number to listen on (default: 3000)
   *
   * @example
   * ```typescript
   * const server = new GatewayServer(MyMcpAdapter);
   * server.listen(8080); // Listen on port 8080
   * ```
   */
  public listen(port: number = 3000): void {
    coreLog.debug('Starting Server listen process...');

    const server = this.app.listen(port, '0.0.0.0', () => {
      coreLog.info(`MCP server listening on port ${port}`);
      coreLog.info(`  - Configure with http://localhost:${port}${HTTP_MCP_PATH}`);
    });

    // Registering these overrides Node's default crash, so exit explicitly rather
    // than keep serving on corrupted state. Upsun's supervisor restarts the process.
    // Sentry's own handlers run first and queue the event; flush it before the exit.
    let crashing = false;
    const crash = async (): Promise<void> => {
      if (crashing) return;
      crashing = true;
      // Accept no new connection while the flush runs.
      server.close();
      try {
        await flushSentry(2000);
      } finally {
        await flushLogs();
        process.exit(1);
      }
    };

    process.on('uncaughtException', error => {
      coreLog.error('Uncaught Exception:', error);
      return crash();
    });

    process.on('unhandledRejection', (reason, promise) => {
      coreLog.error('Unhandled Rejection at:', promise, 'reason:', reason);
      return crash();
    });
  }
}
