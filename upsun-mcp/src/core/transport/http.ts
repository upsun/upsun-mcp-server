import { toNodeHandler } from '@modelcontextprotocol/node';
import type { NodeMcpRequestHandler } from '@modelcontextprotocol/node';
import {
  createMcpHandler,
  isLegacyRequest,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server';
import type {
  McpHandlerRequestOptions,
  McpHttpHandler,
  McpRequestContext,
  McpServer,
} from '@modelcontextprotocol/server';
import express from 'express';

import { createLogger } from '../logger.js';
import { extractMode, isApiKeyAuth } from '../authentication.js';
import type { McpAuthInfo } from '../authentication.js';
import { GatewayServer } from '../gateway.js';
import { requestContext } from '../requestContext.js';
import { reportError } from '../errorReporting.js';

const httpLog = createLogger('Web:HTTP');

/**
 * Stateless Streamable HTTP transport: every request gets a fresh MCP server,
 * and no session id is issued or accepted. Serves both 2025-era clients and
 * protocol revision 2026-07-28.
 */
export class HttpTransport {
  readonly handler: McpHttpHandler;
  private readonly nodeHandler: NodeMcpRequestHandler;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(public readonly gateway: GatewayServer<any>) {
    // JSON responses settle only after the tool completes, so an upstream 401
    // recorded by the tool can still replace them. Legacy requests are served
    // by serveLegacy(), as the SDK's own legacy leg always streams.
    this.handler = createMcpHandler(
      ctx => {
        try {
          return this.createServer(ctx);
        } catch (error) {
          reportError(error, { component: 'mcp-handler' });
          throw error;
        }
      },
      {
        legacy: 'reject',
        responseMode: 'json',
        // Not sent to Sentry: the SDK also reports here the requests that it rejects for a client fault.
        onerror: error => httpLog.error('MCP handler error:', error),
      }
    );
    this.nodeHandler = toNodeHandler(
      {
        fetch: async (request, options) => {
          const store: { upstream401?: Response } = {};
          const response = await requestContext.run(store, async () =>
            (await isLegacyRequest(request, options?.parsedBody))
              ? this.serveLegacy(request, options)
              : this.handler.fetch(request, options)
          );
          if (store.upstream401) {
            await response.body?.cancel();
            return store.upstream401;
          }
          return response;
        },
      },
      {
        // The adapter answers 500 for each error that it reports here.
        onerror: error => {
          httpLog.error('MCP request failed:', error);
          reportError(error, { component: 'mcp-handler' });
        },
      }
    );
  }

  /** Builds the MCP server for one request, authenticated as its caller. */
  private createServer({ authInfo, requestInfo }: McpRequestContext): McpServer {
    if (!authInfo) {
      throw new Error('Authentication middleware did not run');
    }
    // Fail rather than fall back to read-only and hide the write tools.
    if (!requestInfo) {
      throw new Error('MCP handler did not supply the request');
    }
    const adapter = this.gateway.makeInstanceAdapterMcpServer(extractMode(requestInfo.headers));
    if (isApiKeyAuth(authInfo)) {
      adapter.useApiKey(authInfo.token);
    } else {
      const { hasUser } = authInfo as Partial<McpAuthInfo>;
      if (typeof hasUser !== 'boolean') {
        throw new Error('Bearer auth did not set hasUser');
      }
      adapter.useBearerToken(authInfo.token, hasUser);
    }
    return adapter.server;
  }

  /** Serves a 2025-era request statelessly, with a JSON response. */
  private async serveLegacy(
    request: Request,
    options?: McpHandlerRequestOptions
  ): Promise<Response> {
    if (request.method.toUpperCase() !== 'POST') {
      return Response.json(
        { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null },
        { status: 405, headers: { Allow: 'POST' } }
      );
    }
    const server = this.createServer({
      era: 'legacy',
      authInfo: options?.authInfo,
      requestInfo: request,
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    try {
      return await transport.handleRequest(request, options);
    } finally {
      // A cleanup failure must not replace the request's outcome.
      await server.close().catch(error => httpLog.error('Error closing legacy server:', error));
    }
  }

  /**
   * Handler for all requests on the MCP endpoint.
   *
   * Authentication is handled by the gateway middleware (requireMcpAuth) which
   * populates req.auth before this handler runs.
   */
  async handle(req: express.Request, res: express.Response): Promise<void> {
    httpLog.info(`Received ${req.method} request to /mcp`);

    if (!req.auth) {
      res
        .status(500)
        .json({ error: 'server_error', message: 'Authentication middleware did not run' });
      return;
    }

    await this.nodeHandler(req, res, req.body);
  }
}
