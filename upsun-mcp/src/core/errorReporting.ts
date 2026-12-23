/**
 * Sends unexpected server errors, and output schema warnings, to Sentry. No traces, logs or profiles.
 */

import * as Sentry from '@sentry/node';
import type { ErrorEvent, EventHint, ExhaustiveDataCollection } from '@sentry/node';
import { ResponseError } from 'upsun-sdk-node/dist/core/runtime.js';
import { sentryConfig } from './config.js';

/** An error in the caller's input, that the caller can fix. Sentry does not get it. */
export class ClientError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ClientError';
  }
}

const SECRET_HEADERS = new Set(['authorization', 'upsun-api-token', 'cookie']);
const JWT_PATTERN = /eyJ[\w-]+\.[\w-]+\.[\w-]+/g;
// The Upsun SDK appends the response body to a ResponseError message: `HTTP 500 Internal Server Error – <body>`.
const RESPONSE_BODY_PATTERN = /^(HTTP \d{3} [^–\n]*?) – [\s\S]*$/;
// V8's JSON.parse error quotes the start of the text it could not parse, for example an API response body.
const JSON_EXCERPT_PATTERN = /, (?:\.\.\.)?"[\s\S]*"(?:\.\.\.)? is not valid JSON/g;

// Tool arguments and API bodies hold customer data: collect none of it.
const DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: {
    request: { allow: ['content-type', 'user-agent', 'mcp-protocol-version'] },
    response: false,
  },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 5,
} satisfies ExhaustiveDataCollection;

/** The status of an HTTP error, as Express middleware (`http-errors`) sets it, or undefined when it is not 4xx or 5xx. */
export function httpStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const { status, statusCode } = error as { status?: unknown; statusCode?: unknown };
  return [status, statusCode].find(
    (value): value is number =>
      typeof value === 'number' && Number.isInteger(value) && value >= 400 && value <= 599
  );
}

/** True when the client closed the connection before Node read the whole request. */
function isClientAbort(error: unknown): boolean {
  const { message, code } = (error ?? {}) as { message?: unknown; code?: unknown };
  return message === 'aborted' && code === 'ECONNRESET';
}

// The Upsun SDK throws this with no status when Auth refuses an API key, mostly a wrong or revoked key.
// An Auth 5xx gives the same error, so it does not go to Sentry either.
const API_KEY_REJECTION = 'Token exchange failed';

/** True for an unexpected server fault; false for a client error, a client abort or a 4xx. */
export function isReportable(error: unknown): boolean {
  if (error instanceof ClientError || isClientAbort(error)) {
    return false;
  }
  if (error instanceof Error && error.message === API_KEY_REJECTION) {
    return false;
  }
  // The SDK throws a ResponseError with no response when a middleware returns none: a server fault.
  if (error instanceof ResponseError) {
    const status = (error.response as Response | undefined)?.status;
    return status === undefined || status >= 500;
  }
  const status = httpStatus(error);
  return status === undefined || status >= 500;
}

function filterText(text: string | undefined): string | undefined {
  return text
    ?.replace(JSON_EXCERPT_PATTERN, ', "[Filtered]" is not valid JSON')
    .replace(JWT_PATTERN, '[Filtered]');
}

/** Drops the event of an error that is not reportable, and removes secrets, personal data and API bodies. */
export function scrubEvent(event: ErrorEvent, hint: EventHint): ErrorEvent | null {
  if (!isReportable(hint.originalException)) {
    return null;
  }
  delete event.user;
  if (event.request) {
    delete event.request.data;
    delete event.request.cookies;
    const headers = event.request.headers;
    if (headers) {
      for (const name of Object.keys(headers)) {
        if (SECRET_HEADERS.has(name.toLowerCase())) {
          delete headers[name];
        }
      }
    }
  }
  event.message = filterText(event.message);
  for (const exception of event.exception?.values ?? []) {
    // stackParser keeps the message lines at the end of a stack that look like frames: drop those.
    const message = exception.value;
    if (message && exception.stacktrace?.frames) {
      exception.stacktrace.frames = exception.stacktrace.frames.filter(
        frame => !frame.filename || !message.includes(frame.filename)
      );
    }
    exception.value = filterText(message?.replace(RESPONSE_BODY_PATTERN, '$1'));
  }
  return event;
}

// V8 writes each frame line with 4 spaces, then "at ".
const FRAME_LINE = /^ {4}at /;

/**
 * Parses only the frame lines at the end of a stack. The default parser also reads a message line with
 * "at " as a frame, and stops at 50 frames: an API body could fill them.
 */
export const stackParser: typeof Sentry.defaultStackParser = (
  stack,
  skipFirstLines,
  framesToPop
) => {
  const lines = stack.split('\n');
  let start = lines.length;
  while (start > 1 && FRAME_LINE.test(lines[start - 1])) {
    start--;
  }
  const frames = [lines[0], ...lines.slice(start)].join('\n');
  return Sentry.defaultStackParser(frames, skipFirstLines, framesToPop);
};

/** Starts Sentry when a DSN is set. Call it before Express loads. */
export function initSentry(): void {
  if (!sentryConfig.enabled) {
    return;
  }
  // No tracesSampleRate or tracesSampler: Sentry does no tracing. OpenTelemetry keeps the traces.
  Sentry.init({
    dsn: sentryConfig.dsn,
    environment: sentryConfig.environment,
    release: sentryConfig.release,
    enableOpenTelemetrySetup: false,
    // Errors only: no release-health sessions.
    // McpServer would capture each transport error, client faults too: the transport handlers report.
    integrations: defaults => [
      ...defaults.filter(({ name }) => !['Http', 'ProcessSession', 'McpServer'].includes(name)),
      Sentry.httpIntegration({ sessions: false }),
    ],
    // With no targets, the SDK adds sentry-trace and baggage headers to every outgoing request.
    tracePropagationTargets: [],
    // Breadcrumbs would carry the console output of every library to Sentry.
    maxBreadcrumbs: 0,
    dataCollection: DATA_COLLECTION,
    stackParser,
    beforeSend: scrubEvent,
  });
}

/** Sends an error to Sentry. The tags name the tool or the component, never its arguments. */
export function reportError(error: unknown, tags: Record<string, string>): void {
  Sentry.captureException(error, { tags });
}

/**
 * Sends a warning message to Sentry, grouped by the fingerprint. The message, tags and extra data
 * must hold no customer data.
 */
export function reportWarning(
  message: string,
  context: { fingerprint: string[]; tags: Record<string, string>; extra?: Record<string, unknown> }
): void {
  Sentry.captureMessage(message, { level: 'warning', ...context });
}

/** Sends the queued events. Resolves at once when Sentry is off. */
export async function flushSentry(timeoutMs: number): Promise<void> {
  await Sentry.flush(timeoutMs);
}

/** Sends the queued events and stops Sentry. */
export async function closeSentry(timeoutMs: number): Promise<void> {
  await Sentry.close(timeoutMs);
}
