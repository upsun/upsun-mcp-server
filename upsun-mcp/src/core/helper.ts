import { CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { withSpanAsync, addSpanAttribute, addSpanEvent } from './telemetry.js';
import { ResponseError } from 'upsun-sdk-node/dist/core/runtime.js';
import { requestContext } from './requestContext.js';
import { createLogger } from './logger.js';
import { ClientError, reportError } from './errorReporting.js';

const log = createLogger('MCP:ToolWrapper');

/**
 * List of sensitive parameter names that should be excluded from telemetry logs.
 * These parameters may contain credentials, secrets, or other sensitive data.
 */
export const SENSITIVE_PARAM_KEYWORDS = [
  'token',
  'password',
  'secret',
  'key',
  'apikey',
  'api_key',
  'auth',
  'credential',
] as const;

/**
 * Checks if a parameter name contains sensitive keywords.
 * Used to filter out sensitive data from telemetry logs.
 *
 * @param paramName - The parameter name to check
 * @returns True if the parameter name contains sensitive keywords, false otherwise
 */
export function isSensitiveParam(paramName: string): boolean {
  const lowerName = paramName.toLowerCase();
  return SENSITIVE_PARAM_KEYWORDS.some(keyword => lowerName.includes(keyword));
}

/**
 * Schema validation utilities for Upsun MCP server.
 * Provides Zod schema definitions for various Upsun platform entities.
 */
export class Schema {
  /**
   * Creates a Zod string schema for activity IDs.
   * @returns A Zod string schema for validating activity IDs
   */
  static activityId(): z.ZodString {
    return z.string();
  }

  /**
   * Creates a Zod string schema for project IDs.
   * @returns A Zod string schema for validating project IDs
   */
  static projectId(): z.ZodString {
    return z.string().describe('Find it in file .upsun/local/project.yaml if exist.');
  }

  /**
   * Creates a Zod string schema for environment names.
   * @returns A Zod string schema for validating environment names
   */
  static environmentName(): z.ZodString {
    return z.string();
  }

  /**
   * Creates a Zod string schema for organization IDs.
   * @returns A Zod string schema for validating organization IDs
   */
  static organizationId(): z.ZodString {
    return z.string();
  }

  /**
   * Creates a Zod string schema for organization names.
   * @returns A Zod string schema for validating organization names
   */
  static organizationName(): z.ZodString {
    return z.string();
  }

  /**
   * Creates a Zod string schema for backup IDs.
   * @returns A Zod string schema for validating backup IDs
   */
  static backupId(): z.ZodString {
    return z.string();
  }

  /**
   * Creates a Zod string schema for certificate IDs.
   * @returns A Zod string schema for validating certificate IDs
   */
  static certificateId(): z.ZodString {
    return z.string();
  }

  /**
   * Creates a Zod string schema for domain names.
   * @returns A Zod string schema for validating domain names
   */
  static domainName(): z.ZodString {
    return z.string();
  }

  /**
   * Creates a Zod boolean schema for the lean-output opt-out flag. Read tools
   * return a projected, token-lean payload by default; passing `full: true`
   * returns all the fields of the result.
   *
   * @returns An optional Zod boolean schema for the `full` flag.
   */
  static full(): z.ZodOptional<z.ZodBoolean> {
    return z
      .boolean()
      .optional()
      .describe(
        'Return all the available fields instead of the lean output. Defaults to false (lean).'
      );
  }

  /**
   * Returns the Zod schema fields for pagination parameters supported by the
   * Upsun API. To follow a next/previous page, pass `links.next.href` or
   * `links.previous.href` from the previous response as `page_link`.
   *
   * @returns Zod input-schema fields for link-based pagination.
   */
  static pagination(): {
    page_size: z.ZodOptional<z.ZodNumber>;
    page_link: z.ZodOptional<z.ZodString>;
  } {
    return {
      page_size: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe(
          'Number of items for the first page (1-100). Defaults to the API default (typically 50). Ignored when `page_link` is set; the page size embedded in the link is used.'
        ),
      page_link: z
        .string()
        .optional()
        .describe(
          'Opaque pagination link. Use `links.next.href` or `links.previous.href` from the previous response.'
        ),
    };
  }
}

/**
 * Pagination parameters accepted by paginatable list tools.
 */
export interface PaginationParams {
  page_size?: number;
  page_link?: string;
}

/**
 * Translates MCP-style snake_case pagination params into the camelCase filter
 * shape expected by the Upsun SDK. The `page_link` value is treated as an
 * opaque continuation link from the API response; this boundary parses only the
 * SDK fields needed to follow that link.
 */
export function toSdkPagination(params: PaginationParams): {
  pageSize?: number;
  pageBefore?: string;
  pageAfter?: string;
} {
  if (!params.page_link) {
    return {
      pageSize: params.page_size,
      pageBefore: undefined,
      pageAfter: undefined,
    };
  }

  return extractPaginationLink(params.page_link);
}

function extractPaginationLink(value: string): {
  pageSize?: number;
  pageBefore?: string;
  pageAfter?: string;
} {
  let url: URL;
  try {
    url = new URL(value, 'https://placeholder.invalid');
  } catch {
    log.warn('Failed to parse page_link as a URL; forwarding the raw value as pageAfter');
    return { pageSize: undefined, pageBefore: undefined, pageAfter: value };
  }

  const pageAfter = pageParam(url, 'after');
  const pageBefore = pageParam(url, 'before');
  const pageSize = extractPageSize(url);

  if (!pageAfter && !pageBefore) {
    // The link is parseable but carries no recognized cursor (e.g. a bare cursor string or a
    // URL that has been stripped of query params). Forward the raw value to the API as
    // pageAfter so it gets a chance to honour or reject it explicitly, instead of silently
    // re-requesting the first page.
    log.warn('page_link has no recognized cursor parameter; forwarding the raw value as pageAfter');
    return { pageSize, pageBefore: undefined, pageAfter: value };
  }

  return { pageSize, pageBefore, pageAfter };
}

// The Upsun API uses bracketed query params (`page[after]`); some SDKs emit the
// camelCase form (`pageAfter`). Accept either.
function pageParam(url: URL, name: 'after' | 'before' | 'size'): string | undefined {
  const camel = `page${name[0].toUpperCase()}${name.slice(1)}`;
  return url.searchParams.get(`page[${name}]`) ?? url.searchParams.get(camel) ?? undefined;
}

function extractPageSize(url: URL): number | undefined {
  const raw = pageParam(url, 'size');
  if (!raw) {
    return undefined;
  }
  const pageSize = Number(raw);
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    return undefined;
  }
  return pageSize;
}

/** Checks on tool input that the input schema does not make. */
export class Assert {
  /**
   * Refuses an empty string in a parameter that needs a value. The input schemas accept it,
   * because the OpenAPI spec defines no minimum length.
   *
   * @param values - The parameters to check, by name
   * @throws ClientError that names each empty parameter
   */
  static notEmpty(values: Record<string, unknown>): void {
    const empty = Object.keys(values).filter(name => values[name] === '');
    if (empty.length > 0) {
      throw new ClientError(`Parameter must not be empty: ${empty.join(', ')}.`);
    }
  }

  /**
   * Refuses an empty string, "." and ".." in a parameter that the request path holds. URL
   * encoding keeps the dots, so the request would go to a parent path: a DELETE of the domain
   * ".." becomes a DELETE of its project.
   *
   * @param values - The parameters to check, by name
   * @throws ClientError that names each refused parameter
   */
  static pathSegments(values: Record<string, unknown>): void {
    Assert.notEmpty(values);
    const dots = Object.keys(values).filter(name => values[name] === '.' || values[name] === '..');
    if (dots.length > 0) {
      throw new ClientError(`Parameter must not be "." or "..": ${dots.join(', ')}.`);
    }
  }
}

/**
 * Response formatting utilities for MCP tool results.
 * Provides standardized methods for creating CallToolResult objects.
 */
export class Response {
  /**
   * Creates a text response for MCP tool results.
   * @param text - The text content to include in the response
   * @returns A CallToolResult object containing the text content
   */
  static text(text: string): CallToolResult {
    return {
      content: [
        {
          type: 'text',
          text,
        },
      ],
    };
  }

  /**
   * Creates a JSON response for MCP tool results.
   * Serializes the provided object to formatted JSON string.
   * @param json - The object to serialize as JSON
   * @returns A CallToolResult object containing the JSON string
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  static json(json: any): CallToolResult {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(json, null, 2),
        },
      ],
    };
  }
}

// The Upsun SDK appends the response body to the message: `HTTP 504 Gateway Timeout – <body>`.
const HTML_BODY_PATTERN =
  /^(HTTP \d{3} [^–\n]*?) – \s*(?:<\?xml\b[^>]*\?>\s*)?<(?:!doctype html|html)\b[\s\S]*$/i;

/** Removes the HTML error page of a proxy from the message of an API error. */
function withoutHtmlPage(error: unknown): unknown {
  if (!(error instanceof ResponseError) || !HTML_BODY_PATTERN.test(error.message)) {
    return error;
  }
  return new ResponseError(error.response, error.message.replace(HTML_BODY_PATTERN, '$1'));
}

/**
 * If the error is a ResponseError with status 401 that refuses the access token
 * and a request context is active, store the upstream 401 (body + headers) for
 * the HTTP layer to send instead of the MCP result, and return a dummy
 * CallToolResult. Otherwise return null so the caller can throw normally.
 */
export async function forwardUpstream401<TResult>(error: unknown): Promise<TResult | null> {
  if (!(error instanceof ResponseError) || error.response?.status !== 401) {
    return null;
  }

  // Some API backends answer 401 to a valid token, with no challenge. A new token does not help.
  if (!error.response.headers.has('www-authenticate')) {
    return null;
  }

  const store = requestContext.getStore();
  if (!store || store.upstream401) {
    return null;
  }

  log.info('Forwarding upstream 401 to MCP client');

  let body: string;
  try {
    body = await error.response.text();
  } catch {
    // Body may already have been consumed or be unreadable.
    body = '';
  }

  // Copy relevant headers from the upstream response.
  const headers = new Headers();
  for (const name of ['www-authenticate', 'content-type']) {
    const value = error.response.headers.get(name);
    if (value) {
      headers.set(name, value);
    }
  }
  store.upstream401 = new globalThis.Response(body, { status: 401, headers });

  // Return a dummy result so the MCP SDK does not invoke createToolError.
  return { content: [], isError: true } as TResult;
}

/**
 * Tool execution wrapper with automatic OpenTelemetry tracing.
 *
 * This utility wraps tool handler functions with distributed tracing,
 * automatically capturing tool name, parameters, execution time, and results.
 *
 * @example
 * ```typescript
 * adapter.server.tool(
 *   'my-tool',
 *   'Description',
 *   { param: z.string() },
 *   ToolWrapper.trace('my-tool', async ({ param }) => {
 *     const result = await doSomething(param);
 *     return Response.json(result);
 *   })
 * );
 * ```
 */
export class ToolWrapper {
  /**
   * Wraps a tool handler function with OpenTelemetry tracing.
   *
   * Automatically:
   * - Creates a span for the tool execution
   * - Records tool name and parameters as attributes
   * - Logs start and completion events
   * - Captures errors with stack traces
   * - Measures execution time
   *
   * @param toolName - The name of the tool being executed
   * @param handler - The async function that implements the tool logic
   * @param options - Optional configuration for tracing behavior
   * @returns A wrapped handler function with tracing
   *
   * @example
   * ```typescript
   * ToolWrapper.trace('info-project', async ({ project_id }) => {
   *   const result = await client.project.info(project_id);
   *   return Response.json(result);
   * })
   * ```
   */
  static trace<TParams extends Record<string, unknown>, TResult, TContext = unknown>(
    toolName: string,
    handler: (params: TParams, ctx?: TContext) => Promise<TResult>,
    options?: {
      /** Additional attributes to add to the span */
      attributes?: Record<string, string | number | boolean>;
      /** Whether to log parameter values (default: true, set false for sensitive data) */
      logParams?: boolean;
    }
  ): (params: TParams, ctx?: TContext) => Promise<TResult> {
    return async (params: TParams, ctx?: TContext): Promise<TResult> => {
      return withSpanAsync('mcp-tool', toolName, async () => {
        // Add base attributes
        addSpanAttribute('tool.name', toolName);

        // Add custom attributes if provided
        if (options?.attributes) {
          for (const [key, value] of Object.entries(options.attributes)) {
            addSpanAttribute(key, value);
          }
        }

        // Log parameters (unless disabled for sensitive data)
        if (options?.logParams !== false) {
          // Add safe parameter attributes (avoid logging sensitive data)
          for (const [key, value] of Object.entries(params)) {
            if (
              typeof value === 'string' ||
              typeof value === 'number' ||
              typeof value === 'boolean'
            ) {
              // Skip parameters that might contain sensitive data
              if (!isSensitiveParam(key)) {
                addSpanAttribute(`param.${key}`, value);
              }
            }
          }
        }

        // Log start event
        addSpanEvent('tool.execution.start', { tool: toolName });

        try {
          // Execute the actual tool handler
          const result = await handler(params, ctx);

          // Log completion event
          addSpanEvent('tool.execution.complete', {
            tool: toolName,
            success: true,
          });

          return result;
        } catch (error) {
          const forwarded = await forwardUpstream401<TResult>(error);
          if (forwarded) {
            return forwarded;
          }
          reportError(error, { tool: toolName });
          // Error is automatically recorded by withSpanAsync
          addSpanEvent('tool.execution.failed', {
            tool: toolName,
            error: (error as Error).message,
          });
          throw withoutHtmlPage(error);
        }
      });
    };
  }

  /**
   * Wraps a tool handler with tracing and additional context extraction.
   *
   * This variant allows extracting specific values from the result to add as span attributes,
   * useful for recording metrics like item counts, IDs, or status codes.
   *
   * @param toolName - The name of the tool being executed
   * @param handler - The async function that implements the tool logic
   * @param extractMetrics - Function to extract metrics from the result
   * @returns A wrapped handler function with tracing and metrics
   *
   * @example
   * ```typescript
   * ToolWrapper.traceWithMetrics(
   *   'list-project',
   *   async ({ org_id }) => {
   *     const projects = await client.project.list(org_id);
   *     return Response.json(projects);
   *   },
   *   (result, params) => ({
   *     'project.count': Array.isArray(result) ? result.length : 0,
   *     'organization.id': params.org_id
   *   })
   * )
   * ```
   */
  static traceWithMetrics<TParams extends Record<string, unknown>, TResult>(
    toolName: string,
    handler: (params: TParams) => Promise<TResult>,
    extractMetrics?: (result: TResult, params: TParams) => Record<string, string | number | boolean>
  ): (params: TParams) => Promise<TResult> {
    return async (params: TParams): Promise<TResult> => {
      return withSpanAsync('mcp-tool', toolName, async () => {
        addSpanAttribute('tool.name', toolName);

        // Log safe parameters
        for (const [key, value] of Object.entries(params)) {
          if (
            typeof value === 'string' ||
            typeof value === 'number' ||
            typeof value === 'boolean'
          ) {
            if (!isSensitiveParam(key)) {
              addSpanAttribute(`param.${key}`, value);
            }
          }
        }

        addSpanEvent('tool.execution.start', { tool: toolName });

        try {
          const result = await handler(params);

          // Extract and record metrics from result
          if (extractMetrics) {
            const metrics = extractMetrics(result, params);
            for (const [key, value] of Object.entries(metrics)) {
              addSpanAttribute(key, value);
            }
          }

          addSpanEvent('tool.execution.complete', {
            tool: toolName,
            success: true,
          });

          return result;
        } catch (error) {
          const forwarded = await forwardUpstream401<TResult>(error);
          if (forwarded) {
            return forwarded;
          }
          reportError(error, { tool: toolName });
          addSpanEvent('tool.execution.failed', {
            tool: toolName,
            error: (error as Error).message,
          });
          throw withoutHtmlPage(error);
        }
      });
    };
  }
}
