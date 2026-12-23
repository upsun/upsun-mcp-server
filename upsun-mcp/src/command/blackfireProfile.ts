/**
 * @fileoverview Blackfire profile creation command module for Upsun MCP server.
 *
 * Provides MCP tools that profile one request to a route of an environment, as `blackfire curl`
 * does: they read the Blackfire server credentials of the environment from the project
 * integration, get a signature from the Blackfire agent API, send the request with the
 * `X-Blackfire-Query` header, and wait for the profile.
 */

import { randomInt } from 'node:crypto';
import http, { type IncomingHttpHeaders, type OutgoingHttpHeaders } from 'node:http';
import https from 'node:https';
import type { LookupAddress } from 'node:dns';
import { isIP } from 'node:net';
import type { ServerContext } from '@modelcontextprotocol/server';
import { BlackfireProfilingApi, ThirdPartyIntegrationsApi } from 'upsun-sdk-node';
import { ResponseError } from 'upsun-sdk-node/dist/core/runtime.js';
import { z } from 'zod';
import { McpAdapter } from '../core/adapter.js';
import { blackfireConfig } from '../core/config.js';
import { Assert, Response, Schema, ToolWrapper } from '../core/helper.js';
import { ClientError } from '../core/errorReporting.js';
import { createLogger } from '../core/logger.js';
import { pinnedLookup, resolveTarget } from '../core/targetAddress.js';
import { deployedRoutes } from './route.js';

const log = createLogger('MCP:Tool:blackfire-profile-commands');

export const SAFE_TOOL = 'create-blackfire-profile';
export const UNSAFE_TOOL = 'create-blackfire-profile-unsafe';

const SAFE_METHODS = ['GET', 'HEAD'];
const UNSAFE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];

const METHOD_ERRORS: Record<string, string> = {
  [SAFE_TOOL]:
    'create-blackfire-profile accepts GET and HEAD only. Use create-blackfire-profile-unsafe for POST, PUT, PATCH and DELETE.',
  [UNSAFE_TOOL]:
    'create-blackfire-profile-unsafe accepts POST, PUT, PATCH and DELETE only. Use create-blackfire-profile for GET and HEAD.',
};

const FORBIDDEN_HEADERS = new Set([
  'host',
  'cookie',
  // The tool sets these to bypass HTTP caches.
  'cache-control',
  'if-none-match',
  'if-modified-since',
  'content-length',
  'x-http-method-override',
  'x-http-method',
  'x-method-override',
  // Framing and hop-by-hop headers: the tool frames the body itself.
  'transfer-encoding',
  'te',
  'trailer',
  'connection',
  'keep-alive',
  'upgrade',
  'proxy-connection',
  'expect',
]);

/** A signature reply has a few hundred bytes. */
const MAX_REPLY_BYTES = 64 * 1024;

const RETRY_STATUSES = ['empty', 'in_progress'];

/** The clock, the waits and the time limit, replaceable in tests. */
export const timing = {
  now: (): number => Date.now(),
  sleep: (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms)),
  /**
   * Time limit of the whole call, below the 60 s default request timeout of the MCP SDK clients,
   * so that the client gets the uuid. The error texts say 45 s.
   */
  callTimeoutMs: 45_000,
};

const CANCELLED = 'The call was cancelled.';

/** An error of `sendPinned` before the connection to the server was open: nothing reached it. */
class NotSentError extends Error {}

/** The end of the call: its time limit and the cancellation by the client. */
interface CallLimit {
  deadline: number;
  signal?: AbortSignal;
}

function checkCancelled(limit: CallLimit): void {
  if (limit.signal?.aborted) {
    throw new ClientError(CANCELLED);
  }
}

/** One signature of the Blackfire agent API (`POST /agent-api/v1/signatures`). */
export interface BlackfireSignature {
  uuid: string;
  signature: string;
  query_string: string;
  options?: Record<string, unknown>;
  expires?: unknown;
}

interface Credentials {
  serverUuid: string;
  serverToken: string;
  baseUrl: string;
}

type ProfileInput = {
  project_id: string;
  environment_name: string;
  url: string;
  method: string;
  title?: string;
  headers?: Record<string, string>;
  body?: string;
  content_type?: string;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The `X-Blackfire-Query` header, as `Signature.String()` of the Blackfire CLI builds it: the
 * query string, the signature, each option, then the profile title as Blackfire metadata.
 */
export function buildBlackfireQuery(signature: BlackfireSignature, title?: string): string {
  let query = `${signature.query_string}&signature=${signature.signature}`;
  for (const [key, value] of Object.entries(signature.options ?? {})) {
    query += `&${key}=${key === 'timespan_threshold_ratio' ? Number(value).toFixed(2) : String(value)}`;
  }
  if (title) {
    // A raw title is read as JSON metadata when it parses as such, so always send the JSON form.
    query += `&profile_title=${encodeURIComponent(JSON.stringify({ 'blackfire-metadata': { title } }))}`;
  }
  return query;
}

/** Refuses a header that `http.request` would refuse, so that no signature is used up. */
function checkHeaderSyntax(name: string, value: string): void {
  try {
    http.validateHeaderName(name);
    http.validateHeaderValue(name, value);
  } catch {
    throw new ClientError(`The header ${name} has an invalid name or value.`);
  }
}

function checkHeaders(input: ProfileInput): void {
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    const lower = name.toLowerCase();
    if (FORBIDDEN_HEADERS.has(lower) || lower.startsWith('x-blackfire-')) {
      throw new ClientError(`The header ${name} is not allowed.`);
    }
    checkHeaderSyntax(name, value);
  }
  if (input.content_type !== undefined) {
    checkHeaderSyntax('Content-Type', input.content_type);
  }
}

function allowedScheme(url: URL): boolean {
  return (
    url.protocol === 'https:' || (blackfireConfig.allowInsecureTargets && url.protocol === 'http:')
  );
}

function effectivePort(url: URL): string {
  return url.port || (url.protocol === 'https:' ? '443' : '80');
}

/** A wildcard route `*.example.com` matches one label in place of the `*`, as a TLS wildcard does. */
function routeHostMatches(routeHost: string, host: string): boolean {
  if (!routeHost.startsWith('*.')) {
    return routeHost === host;
  }
  const suffix = routeHost.slice(1);
  const label = host.slice(0, -suffix.length);
  return host.endsWith(suffix) && label.length > 0 && !label.includes('.');
}

/** Checks the scheme and the route of the URL. */
async function checkRoute(adapter: McpAdapter, input: ProfileInput): Promise<URL> {
  let url: URL;
  try {
    url = new URL(input.url);
  } catch {
    throw new ClientError('The url is not a valid absolute URL.');
  }
  if (!allowedScheme(url)) {
    throw new ClientError('The url must use https.');
  }
  const host = url.hostname.toLowerCase();
  const port = effectivePort(url);
  const routes = await deployedRoutes(adapter, input.project_id, input.environment_name);
  const isRoute = Object.keys(routes ?? {}).some(key => {
    try {
      const route = new URL(key);
      return routeHostMatches(route.hostname.toLowerCase(), host) && effectivePort(route) === port;
    } catch {
      return false;
    }
  });
  if (!isRoute) {
    throw new ClientError(
      `${host}:${port} is not a route of environment ${input.environment_name}. Call list-route to get the routes.`
    );
  }
  return url;
}

/** Reads the Blackfire server credentials of the environment. Never log or return them. */
async function readCredentials(
  adapter: McpAdapter,
  projectId: string,
  environmentName: string
): Promise<Credentials> {
  const api = new ThirdPartyIntegrationsApi(adapter.client.apiConfig);
  const list: unknown = await (await api.listProjectsIntegrationsRaw({ projectId })).raw.json();
  const embedded = isObject(list) && isObject(list._embedded) ? list._embedded.integrations : [];
  const items: unknown[] = Array.isArray(list) ? list : Array.isArray(embedded) ? embedded : [];
  const found = items.find(item => isObject(item) && item.type === 'blackfire');
  if (!isObject(found) || typeof found.id !== 'string') {
    throw new ClientError(`Project ${projectId} has no Blackfire integration.`);
  }

  // The SDK's typed Integration drops base_url: read the raw JSON.
  const integration: unknown = await (
    await api.getProjectsIntegrationsRaw({ projectId, integrationId: found.id })
  ).raw.json();
  const all = isObject(integration) ? integration.environments_credentials : undefined;
  const credentials =
    isObject(all) && Object.hasOwn(all, environmentName) ? all[environmentName] : undefined;
  if (
    !isObject(credentials) ||
    typeof credentials.server_uuid !== 'string' ||
    typeof credentials.server_token !== 'string' ||
    !credentials.server_uuid ||
    !credentials.server_token
  ) {
    throw new ClientError(
      `Blackfire has no credentials for environment ${environmentName}, or you cannot read them.`
    );
  }
  const baseUrl =
    isObject(integration) && typeof integration.base_url === 'string' && integration.base_url
      ? integration.base_url
      : blackfireConfig.baseUrl;
  return {
    serverUuid: credentials.server_uuid,
    serverToken: credentials.server_token,
    baseUrl,
  };
}

/**
 * The signature endpoint of the Blackfire base URL. A project admin sets the base URL, so it gets
 * the checks of the profiled URL: https, and no private address.
 */
async function signatureEndpoint(baseUrl: string): Promise<{ url: URL; target: LookupAddress[] }> {
  let url: URL;
  try {
    url = new URL(
      `${baseUrl.replace(/\/+$/, '')}/agent-api/v1/signatures?qty=1&intention=cli-server&no_signature_forwarding=0&expires=120`
    );
  } catch {
    throw new ClientError('The Blackfire base URL is not valid.');
  }
  if (!allowedScheme(url)) {
    throw new ClientError('The Blackfire base URL must use https.');
  }
  try {
    return { url, target: await resolveTarget(url.hostname, blackfireConfig.allowInsecureTargets) };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code) {
      throw new Error(`Blackfire could not be reached: ${code}.`, { cause: error });
    }
    if (error instanceof ClientError) {
      throw new ClientError(
        `The Blackfire base URL ${url.hostname} resolves to a private address.`,
        {
          cause: error,
        }
      );
    }
    throw error;
  }
}

/** Gets one signature from the Blackfire agent API. */
async function requestSignature(
  credentials: Credentials,
  limit: CallLimit
): Promise<BlackfireSignature> {
  const { url, target } = await signatureEndpoint(credentials.baseUrl);
  const basic = Buffer.from(`${credentials.serverUuid}:${credentials.serverToken}`).toString(
    'base64'
  );
  const response = await sendPinned('Blackfire', url, target, limit, 'POST', {
    Authorization: `Basic ${basic}`,
    Accept: 'application/json',
  });
  const refused = new Error(`Blackfire refused the signature request (HTTP ${response.status}).`);
  if (response.status !== 201) {
    throw refused;
  }
  let body: unknown;
  try {
    body = JSON.parse(response.body);
  } catch {
    throw refused;
  }
  const signature =
    isObject(body) && Array.isArray(body.signatures) ? body.signatures[0] : undefined;
  if (
    !isObject(signature) ||
    typeof signature.uuid !== 'string' ||
    typeof signature.signature !== 'string' ||
    typeof signature.query_string !== 'string'
  ) {
    throw refused;
  }
  return signature as unknown as BlackfireSignature;
}

/**
 * A redirect location without its query and fragment, which can hold secrets, for an error
 * message. A location without a path of its own does not repeat the path of the url.
 */
function describeLocation(raw: string, base: URL): string {
  let url;
  try {
    url = new URL(raw, base);
  } catch {
    return 'an invalid location';
  }
  if (raw.startsWith('?') || raw.startsWith('#')) {
    return 'the same path with another query or fragment';
  }
  return `${url.origin}${url.pathname}`;
}

/** Reads the response headers of the profiled request, and returns its HTTP status. */
function profiledStatus(url: URL, status: number, headers: IncomingHttpHeaders): number {
  const error = headers['x-blackfire-error'];
  if (error !== undefined) {
    throw new ClientError(`Blackfire did not profile the request: ${error}`);
  }
  if (headers['x-blackfire-response'] !== undefined) {
    return status;
  }
  if (status === 304) {
    throw new ClientError(
      `${url.origin} answered 304 Not Modified: a cache served the request, so it was not ` +
        'profiled. Check that the app and its cache honor the cache-bypass headers.'
    );
  }
  if (status >= 300 && status < 400) {
    // An empty location resolves to the url itself: it is no location.
    if (!headers.location) {
      throw new ClientError(
        `${url.origin} answered with a redirect (HTTP ${status}) without a Location header.`
      );
    }
    throw new ClientError(
      `${url.origin} answered with a redirect to ${describeLocation(headers.location, url)}. ` +
        'Profile the final URL.'
    );
  }
  throw new ClientError(
    'The request was not profiled: the app sent no Blackfire header. Check that the Blackfire ' +
      'probe is installed and that the framework is instrumented.'
  );
}

interface PinnedResponse {
  status: number;
  headers: IncomingHttpHeaders;
  /** Empty unless `readBody` is true. */
  body: string;
}

/**
 * Sends one request to the checked address of `url` and follows no redirect. With `readBody`
 * false, it answers at the response headers and discards the body. `label` names the server in
 * the errors. It sends nothing when the call is cancelled or at its time limit.
 */
function sendPinned(
  label: string,
  url: URL,
  target: LookupAddress[],
  limit: CallLimit,
  method: string,
  headers: OutgoingHttpHeaders,
  body?: string,
  readBody = true
): Promise<PinnedResponse> {
  const secure = url.protocol === 'https:';
  const hostname = url.hostname.replace(/^\[(.*)\]$/, '$1');
  if (limit.signal?.aborted) {
    return Promise.reject(new NotSentError(CANCELLED));
  }
  const remainingMs = limit.deadline - timing.now();
  if (remainingMs <= 0) {
    return Promise.reject(
      new NotSentError(`The call reached its time limit of 45 s before the request to ${label}.`)
    );
  }
  return new Promise<PinnedResponse>((resolve, reject) => {
    let settled = false;
    const settle = (action: () => void): void => {
      if (!settled) {
        settled = true;
        action();
      }
    };
    const request = (secure ? https.request : http.request)(
      {
        protocol: url.protocol,
        hostname,
        port: effectivePort(url),
        path: `${url.pathname}${url.search}`,
        method,
        headers,
        // The TLS server name stays the URL host; an IP address takes no server name.
        ...(secure && !isIP(hostname) ? { servername: hostname } : {}),
        lookup: pinnedLookup(target),
        // No pooled socket: each request connects to the checked address.
        agent: false,
      },
      res => {
        const reply = { status: res.statusCode ?? 0, headers: res.headers, body: '' };
        if (!readBody) {
          res.resume();
          settle(() => resolve(reply));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_REPLY_BYTES) {
            settle(() => reject(new Error(`${label} sent a reply larger than 64 KiB.`)));
            request.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () =>
          settle(() => resolve({ ...reply, body: Buffer.concat(chunks).toString('utf8') }))
        );
        // A reply cut after its headers ends with no `end` and no request error.
        res.on('close', () => {
          if (!res.complete) {
            settle(() =>
              reject(new Error(`${label} could not be reached: the reply stopped early.`))
            );
          }
        });
      }
    );
    // The time limit also bounds a body that never ends: it is cut at the limit.
    // Before the TCP connection, or the TLS handshake for https, is complete, nothing was sent.
    let connected = false;
    request.on('socket', socket =>
      socket.once(secure ? 'secureConnect' : 'connect', () => (connected = true))
    );
    const fail = (message: string): void =>
      settle(() => reject(connected ? new Error(message) : new NotSentError(message)));
    const timer = setTimeout(() => {
      fail(`${label} did not answer before the time limit of 45 s.`);
      request.destroy();
    }, remainingMs);
    const onCancel = (): void => {
      fail(CANCELLED);
      request.destroy();
    };
    limit.signal?.addEventListener('abort', onCancel, { once: true });
    request.on('close', () => {
      clearTimeout(timer);
      limit.signal?.removeEventListener('abort', onCancel);
    });
    request.on('error', (error: NodeJS.ErrnoException) => {
      fail(`${label} could not be reached: ${error.code ?? error.message}.`);
    });
    request.end(body);
  });
}

type PollResult = { status: 'finished'; graphUrl?: string } | { status: 'pending' };

/**
 * Polls the profile until it is finished, or returns "pending" when the next wait or a poll
 * request passes the time limit of the call. A finished profile gives the URL of its graph page
 * in Blackfire.
 */
async function pollProfile(
  adapter: McpAdapter,
  projectId: string,
  environmentName: string,
  uuid: string,
  limit: CallLimit
): Promise<PollResult> {
  const api = new BlackfireProfilingApi(adapter.client.apiConfig);
  for (let wait = 500; timing.now() + wait < limit.deadline; wait += 500) {
    await timing.sleep(wait);
    checkCancelled(limit);
    const timeout = AbortSignal.timeout(Math.max(limit.deadline - timing.now(), 1));
    let statusName: unknown;
    let graphUrl: unknown;
    try {
      const response = await api.blackfireProfileProfileRaw(
        { projectId, environmentId: environmentName, uuid },
        { signal: limit.signal ? AbortSignal.any([limit.signal, timeout]) : timeout }
      );
      const body: unknown = await response.raw.json();
      const profile = isObject(body) && isObject(body.profile) ? body.profile : {};
      statusName = profile.status_name;
      const links = isObject(profile._links) ? profile._links : {};
      graphUrl = isObject(links.graph_url) ? links.graph_url.href : undefined;
    } catch (error) {
      checkCancelled(limit);
      if (timeout.aborted) {
        break;
      }
      // The profile exists at this point: every error names its uuid, so the agent can read it later.
      if (!(error instanceof ResponseError)) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`Could not read the profile ${uuid}: ${reason}`, { cause: error });
      }
      const status = error.response?.status;
      if (status === 404) {
        continue;
      }
      // An API 4xx does not go to Sentry, as a bare ResponseError would not.
      const Failure = status !== undefined && status < 500 ? ClientError : Error;
      throw new Failure(`Could not read the profile ${uuid} (HTTP ${status}).`, { cause: error });
    }
    if (statusName === 'finished') {
      return { status: 'finished', graphUrl: typeof graphUrl === 'string' ? graphUrl : undefined };
    }
    if (typeof statusName !== 'string' || !RETRY_STATUSES.includes(statusName)) {
      throw new Error(`Blackfire could not process the profile ${uuid}: ${statusName}.`);
    }
  }
  return { status: 'pending' };
}

/** A call that the client cancelled fails with a ClientError, whatever step it was at. */
async function createProfile(
  adapter: McpAdapter,
  toolName: string,
  allowedMethods: string[],
  input: ProfileInput,
  signal?: AbortSignal
): Promise<ReturnType<typeof Response.json>> {
  try {
    return await profileRequest(adapter, toolName, allowedMethods, input, signal);
  } catch (error) {
    if (signal?.aborted && !(error instanceof ClientError)) {
      throw new ClientError((error as Error).message, { cause: error });
    }
    throw error;
  }
}

async function profileRequest(
  adapter: McpAdapter,
  toolName: string,
  allowedMethods: string[],
  input: ProfileInput,
  signal?: AbortSignal
): Promise<ReturnType<typeof Response.json>> {
  Assert.pathSegments({ project_id: input.project_id, environment_name: input.environment_name });
  Assert.notEmpty({ url: input.url, method: input.method });
  const limit: CallLimit = { deadline: timing.now() + timing.callTimeoutMs, signal };
  const method = input.method.toUpperCase();
  if (!allowedMethods.includes(method)) {
    throw new ClientError(METHOD_ERRORS[toolName]);
  }
  checkHeaders(input);
  const url = await checkRoute(adapter, input);
  let target;
  try {
    target = await resolveTarget(url.hostname, blackfireConfig.allowInsecureTargets);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // A route host with no address is the app's to fix; another resolver failure is a server fault.
    if (code === 'ENOTFOUND' || code === 'ENODATA') {
      throw new ClientError(`${url.origin} could not be reached: ${code}.`, { cause: error });
    }
    if (code) {
      throw new Error(`${url.origin} could not be reached: ${code}.`, { cause: error });
    }
    throw error;
  }
  log.debug(
    `Profile ${method} ${url.hostname} in Environment ${input.environment_name} of Project ${input.project_id}`
  );

  const credentials = await readCredentials(adapter, input.project_id, input.environment_name);
  const signature = await requestSignature(credentials, limit);

  const headers: OutgoingHttpHeaders = {
    ...input.headers,
    'X-Blackfire-Query': buildBlackfireQuery(signature, input.title),
    // Bypass HTTP caches, as the Blackfire CLI and browser extension do.
    Cookie: `__blackfire=NO_CACHE${randomInt(1, 2 ** 48 - 1)}`,
    'Cache-Control': 'max-age=0',
    'If-Modified-Since': '',
    'If-None-Match': '',
  };
  let body: string | undefined;
  if (UNSAFE_METHODS.includes(method)) {
    body = input.body ?? '';
    headers['Content-Length'] = Buffer.byteLength(body);
    if (input.content_type) {
      for (const name of Object.keys(headers)) {
        if (name.toLowerCase() === 'content-type') {
          delete headers[name];
        }
      }
      headers['Content-Type'] = input.content_type;
    }
  }

  let response;
  try {
    response = await sendPinned(url.origin, url, target, limit, method, headers, body, false);
  } catch (error) {
    if (error instanceof NotSentError) {
      throw error;
    }
    // The app can have run the request: the uuid lets the agent check before it sends it again.
    throw new Error(
      `${(error as Error).message} The request can have reached the app. Read its profile ` +
        `${signature.uuid} with get-environment-profile before you send the request again.`,
      { cause: error }
    );
  }
  const httpStatus = profiledStatus(url, response.status, response.headers);
  const poll = await pollProfile(
    adapter,
    input.project_id,
    input.environment_name,
    signature.uuid,
    limit
  );

  return Response.json({
    uuid: signature.uuid,
    status: poll.status,
    http_status: httpStatus,
    blackfire_url: poll.status === 'finished' ? poll.graphUrl : undefined,
    next: {
      tool: 'get-environment-profile',
      arguments: {
        project_id: input.project_id,
        environment_name: input.environment_name,
        uuid: signature.uuid,
        view: 'graph',
      },
    },
  });
}

const DESCRIPTION_COMMON =
  'The url must be a route of the environment (see list-route). PHP apps: every HTTP request ' +
  'can be profiled. Python apps: only Django, Flask, FastAPI, Pyramid and Odoo apps are ' +
  'instrumented automatically; plain WSGI or Starlette apps are not. Each call creates one ' +
  'profile, which counts in the daily profile quota of the environment owner. Pass the returned ' +
  '`uuid` to get-environment-profile; `status` "pending" means that the profile is not ready yet. ' +
  'When `status` is "finished", `blackfire_url` opens the profile graph in Blackfire.';

const commonShape = {
  project_id: Schema.projectId(),
  environment_name: Schema.environmentName(),
  url: z.string().describe('URL to profile, on a route of the environment (see list-route).'),
  title: z.string().optional().describe('Title of the profile.'),
  headers: z
    .record(z.string(), z.string())
    .optional()
    .describe(
      'Extra request headers. Host, Cookie, Content-Length, X-Blackfire-*, cache headers (Cache-Control, If-None-Match, If-Modified-Since), method overrides, and framing or hop-by-hop headers are refused.'
    ),
};

/**
 * Registers the Blackfire profile creation tools with the MCP server:
 * - create-blackfire-profile: profile one GET or HEAD request (always registered)
 * - create-blackfire-profile-unsafe: profile one POST, PUT, PATCH or DELETE request (write mode)
 *
 * @param adapter - The MCP adapter instance to register tools with
 */
export function registerBlackfireProfile(adapter: McpAdapter): void {
  adapter.server.registerTool(
    SAFE_TOOL,
    {
      annotations: { readOnlyHint: true },
      description:
        'Create a Blackfire profile of one GET or HEAD request to an environment, as ' +
        `\`blackfire curl\` does. ${DESCRIPTION_COMMON}`,
      inputSchema: {
        ...commonShape,
        method: z.string().describe('HTTP method: GET or HEAD.'),
      },
    },
    // The url and the body can hold the caller's secrets: they stay out of the span, and the
    // errors name only the origin of the url.
    ToolWrapper.trace(
      SAFE_TOOL,
      (input: ProfileInput, ctx?: ServerContext) =>
        createProfile(adapter, SAFE_TOOL, SAFE_METHODS, input, ctx?.mcpReq.signal),
      { logParams: false }
    )
  );

  if (adapter.isMode()) {
    adapter.server.registerTool(
      UNSAFE_TOOL,
      {
        annotations: { readOnlyHint: false },
        description:
          'Create a Blackfire profile of one POST, PUT, PATCH or DELETE request to an ' +
          `environment, as \`blackfire curl\` does. The request runs on the app, and can change its data. ${DESCRIPTION_COMMON}`,
        inputSchema: {
          ...commonShape,
          method: z.string().describe('HTTP method: POST, PUT, PATCH or DELETE.'),
          body: z.string().optional().describe('Request body.'),
          content_type: z.string().optional().describe('Content-Type of the request body.'),
        },
      },
      ToolWrapper.trace(
        UNSAFE_TOOL,
        (input: ProfileInput, ctx?: ServerContext) =>
          createProfile(adapter, UNSAFE_TOOL, UNSAFE_METHODS, input, ctx?.mcpReq.signal),
        { logParams: false }
      )
    );
  }
}
