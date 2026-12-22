import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import * as Sentry from '@sentry/node';
import type { ErrorEvent } from '@sentry/node';
import { FetchError, ResponseError } from 'upsun-sdk-node/dist/core/runtime.js';
import { setupTestEnvironment, teardownTestEnvironment } from '../helpers/test-env.js';
import {
  ClientError,
  isReportable,
  reportError,
  reportWarning,
  scrubEvent,
  stackParser,
} from '../../src/core/errorReporting.js';

const JWT = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJl';

function upstreamError(status: number): ResponseError {
  return new ResponseError(new Response('{}', { status }), `HTTP ${status}`);
}

function event(overrides: Partial<ErrorEvent> = {}): ErrorEvent {
  return {
    type: undefined,
    exception: { values: [{ type: 'Error', value: 'boom' }] },
    ...overrides,
  };
}

describe('isReportable', () => {
  it('reports an upstream 5xx', () => {
    expect(isReportable(upstreamError(502))).toBe(true);
  });

  it('reports an upstream error with no response', () => {
    expect(isReportable(new ResponseError(undefined as any, 'HTTP undefined Error'))).toBe(true);
  });

  it('does not report an upstream 4xx', () => {
    expect(isReportable(upstreamError(404))).toBe(false);
  });

  it('does not report a ClientError, even when it wraps an upstream error', () => {
    expect(isReportable(new ClientError('bad input', { cause: upstreamError(500) }))).toBe(false);
  });

  it('reports a network failure', () => {
    expect(isReportable(new FetchError(new Error('ECONNRESET')))).toBe(true);
  });

  // The Upsun SDK gives no status when Auth refuses the API key.
  it('does not report a refused API key', () => {
    expect(isReportable(new Error('Token exchange failed'))).toBe(false);
  });

  // Node raises this when the client closes the socket during the request body.
  it('does not report a client abort', () => {
    expect(isReportable(Object.assign(new Error('aborted'), { code: 'ECONNRESET' }))).toBe(false);
  });

  // An outgoing request to the API that loses its socket is a server-side fault.
  it('reports a socket hang-up on an outgoing request', () => {
    expect(isReportable(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }))).toBe(
      true
    );
  });

  // express.json() and other http-errors middleware set status and statusCode.
  it('does not report an Express error with a 4xx status', () => {
    const error = Object.assign(new Error('Unexpected token'), { status: 400, statusCode: 400 });
    expect(isReportable(error)).toBe(false);
  });

  it('reports an Express error with a 5xx status', () => {
    expect(isReportable(Object.assign(new Error('boom'), { statusCode: 503 }))).toBe(true);
  });

  it('reports a plain Error', () => {
    expect(isReportable(new Error('Unexpected log query response'))).toBe(true);
  });

  // An error from an Express integration or a process handler may not be an Error.
  it('reports a value that is not an Error', () => {
    expect(isReportable('boom')).toBe(true);
  });
});

describe('scrubEvent', () => {
  it('removes the Authorization, upsun-api-token and cookie headers, in any case', () => {
    const scrubbed = scrubEvent(
      event({
        request: {
          headers: {
            Authorization: `Bearer ${JWT}`,
            'upsun-api-token': 'secret',
            cookie: 'a=b',
            'content-type': 'application/json',
          },
        },
      }),
      { originalException: new Error('boom') }
    );
    expect(scrubbed?.request?.headers).toEqual({ 'content-type': 'application/json' });
  });

  it('removes the request body, the cookies and the user', () => {
    const scrubbed = scrubEvent(
      event({
        request: { data: '{"arguments":{}}', cookies: { a: 'b' } },
        user: { id: 'user-1' },
      }),
      { originalException: new Error('boom') }
    );
    expect(scrubbed?.request).toEqual({});
    expect(scrubbed?.user).toBeUndefined();
  });

  it('replaces a JWT in the exception value and the message', () => {
    const scrubbed = scrubEvent(
      event({
        message: `token ${JWT} refused`,
        exception: { values: [{ type: 'Error', value: `cannot verify ${JWT}` }] },
      }),
      { originalException: new Error('boom') }
    );
    expect(scrubbed?.message).toBe('token [Filtered] refused');
    expect(scrubbed?.exception?.values?.[0].value).toBe('cannot verify [Filtered]');
  });

  // A body that is not JSON, in a successful API response, makes JSON.parse quote it.
  it('removes the text that a JSON.parse error quotes, short or cut, alone or wrapped', () => {
    const parseError = (text: string): string => {
      try {
        JSON.parse(text);
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error('parsed');
    };
    const values = [
      parseError('DEMO_CUSTOMER_DATA'),
      parseError(`${'x'.repeat(40)}DEMO_CUSTOMER_DATA${'y'.repeat(40)}`),
      `Could not read the profile p1: ${parseError('DEMO "quoted" DATA')}`,
    ];
    const scrubbed = scrubEvent(
      event({
        message: values[0],
        exception: { values: values.map(value => ({ type: 'SyntaxError', value })) },
      }),
      { originalException: new SyntaxError(values[0]) }
    );
    const text = JSON.stringify(scrubbed);
    expect(text).not.toContain('DEMO');
    expect(text).not.toContain('xxxx');
    expect(scrubbed?.exception?.values?.[2].value).toBe(
      `Could not read the profile p1: Unexpected token 'D', "[Filtered]" is not valid JSON`
    );
  });

  it('removes the API response body from an upstream error message', () => {
    const scrubbed = scrubEvent(
      event({
        exception: {
          values: [
            {
              type: 'ResponseError',
              value: 'HTTP 500 Internal Server Error – {"title":"oops","detail":"project data"}',
            },
          ],
        },
      }),
      { originalException: upstreamError(500) }
    );
    expect(scrubbed?.exception?.values?.[0].value).toBe('HTTP 500 Internal Server Error');
  });

  it('drops the event of an error that is not reportable', () => {
    expect(scrubEvent(event(), { originalException: upstreamError(403) })).toBeNull();
  });

  it('keeps the event of a reportable error', () => {
    expect(scrubEvent(event(), { originalException: upstreamError(500) })).not.toBeNull();
  });
});

describe('reportError', () => {
  const events: ErrorEvent[] = [];
  // A pretty-printed body: Sentry parses a line with " at " as a stack frame.
  const body = '{\n  "detail": "Quota reached at acme-private-org"\n}';

  beforeEach(() => {
    events.length = 0;
    Sentry.init({
      dsn: 'https://public@o1.ingest.sentry.io/1',
      defaultIntegrations: false,
      integrations: [Sentry.linkedErrorsIntegration()],
      sendClientReports: false,
      stackParser,
      beforeSend: (sent, hint) => {
        const scrubbed = scrubEvent(sent, hint);
        if (scrubbed) {
          events.push(scrubbed);
        }
        return null;
      },
    });
  });

  afterEach(async () => {
    await Sentry.close(100);
  });

  function frames(): string {
    return JSON.stringify(events.flatMap(e => e.exception?.values?.map(v => v.stacktrace) ?? []));
  }

  it('sends no stack frame from the API body of an upstream error', () => {
    const error = new ResponseError(
      new Response('', { status: 500 }),
      `HTTP 500 Internal – ${body}`
    );
    reportError(error, { tool: 'info-project' });
    expect(events).toHaveLength(1);
    expect(frames()).toContain('errorReporting.test');
    expect(frames()).not.toContain('acme-private-org');
    expect(error.message).toBe(`HTTP 500 Internal – ${body}`);
  });

  // The parser reads these lines with a function or a file name that the message does not hold as is.
  it.each([
    ['a native frame', '    at acme-private-org (native)'],
    ['an encoded path', '    at h (/srv/acme-private-org%20x/app.js:1:2)'],
    ['a data URI', '    at q (data:acme-private-org,x)'],
  ])('sends no stack frame from an API body line with %s', (_case, line) => {
    reportError(
      new ResponseError(new Response('', { status: 500 }), `HTTP 500 Internal – {\n${line}\n}`),
      { tool: 'info-project' }
    );
    expect(frames()).toContain('errorReporting.test');
    expect(frames()).not.toContain('acme-private-org');
  });

  // Sentry parses at most 50 frames: body lines must not take them.
  it('keeps the real frames after an API body with many frame-like lines', () => {
    const lines = Array.from({ length: 60 }, (_, i) => `    at f${i} (/srv/app.js:${i}:1)`);
    reportError(
      new ResponseError(
        new Response('', { status: 500 }),
        `HTTP 500 Internal – {\n${lines.join('\n')}\n}`
      ),
      { tool: 'info-project' }
    );
    expect(frames()).toContain('errorReporting.test');
    expect(frames()).not.toContain('/srv/app.js');
  });

  // The body ends with lines in the V8 frame format: they come right before the real frames.
  it.each([
    ['a bare name', 'error\n    at acme-private-org'],
    ['a file position', 'error\n    at handler (/srv/acme-private-org/app.js:10:2)'],
  ])('sends no stack frame from an API body that ends with %s', (_case, text) => {
    reportError(
      new ResponseError(new Response('', { status: 500 }), `HTTP 500 Internal – ${text}`),
      {
        tool: 'info-project',
      }
    );
    expect(frames()).toContain('errorReporting.test');
    expect(frames()).not.toContain('acme-private-org');
  });

  it('sends no stack frame from the API body of an upstream error in the cause', () => {
    const cause = new ResponseError(
      new Response('', { status: 500 }),
      `HTTP 500 Internal – ${body}`
    );
    reportError(new Error('Could not read the profile', { cause }), { tool: 'profile' });
    expect(events[0].exception?.values).toHaveLength(2);
    expect(frames()).not.toContain('acme-private-org');
  });

  // LinkedErrors reads the root and 5 causes.
  it('sends no stack frame from the API body of an upstream error as the 5th cause', () => {
    let error: Error = new ResponseError(
      new Response('', { status: 500 }),
      `HTTP 500 Internal – ${body}`
    );
    for (let depth = 0; depth < 5; depth++) {
      error = new Error(`wrapper ${depth}`, { cause: error });
    }
    reportError(error, { tool: 'profile' });
    expect(events[0].exception?.values).toHaveLength(6);
    expect(frames()).not.toContain('acme-private-org');
  });

  it('sends no stack frame from the API body of an upstream error in an AggregateError', () => {
    const upstream = new ResponseError(
      new Response('', { status: 500 }),
      `HTTP 500 Internal – ${body}`
    );
    reportError(new AggregateError([upstream], 'all failed'), { tool: 'profile' });
    expect(events[0].exception?.values?.length).toBeGreaterThan(1);
    expect(frames()).not.toContain('acme-private-org');
  });
});

describe('initSentry', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    setupTestEnvironment(jest, originalEnv);
  });

  afterEach(() => {
    teardownTestEnvironment(originalEnv);
  });

  it('starts no client without a DSN', async () => {
    const Sentry = await import('@sentry/node');
    const { initSentry } = await import('../../src/core/errorReporting.js');
    initSentry();
    expect(Sentry.getClient()).toBeUndefined();
  });

  it('starts a client with the environment and the release when a DSN is set', async () => {
    process.env.SENTRY_DSN = 'https://key@o1.ingest.sentry.io/1';
    process.env.PLATFORM_ENVIRONMENT_TYPE = 'staging';
    const Sentry = await import('@sentry/node');
    const { initSentry, closeSentry } = await import('../../src/core/errorReporting.js');
    const { sentryConfig } = await import('../../src/core/config.js');
    initSentry();
    try {
      const options = Sentry.getClient()?.getOptions();
      expect(options?.environment).toBe('staging');
      expect(options?.release).toBe(sentryConfig.release);
      // No sample rate: Sentry does no tracing.
      expect(options?.tracesSampleRate).toBeUndefined();
      expect(options?.tracePropagationTargets).toEqual([]);
      expect(Sentry.getClient()?.getIntegrationByName('ProcessSession')).toBeUndefined();
      expect(Sentry.getClient()?.getIntegrationByName('McpServer')).toBeUndefined();
      const { stackParser } = await import('../../src/core/errorReporting.js');
      expect(options?.stackParser).toBe(stackParser);
    } finally {
      await closeSentry(100);
    }
  });
});

describe('reportWarning', () => {
  const events: ErrorEvent[] = [];

  beforeEach(() => {
    events.length = 0;
    Sentry.init({
      dsn: 'https://public@o1.ingest.sentry.io/1',
      defaultIntegrations: false,
      sendClientReports: false,
      beforeSend: (sent, hint) => {
        const scrubbed = scrubEvent(sent, hint);
        if (scrubbed) {
          events.push(scrubbed);
        }
        return null;
      },
    });
  });

  afterEach(async () => {
    await Sentry.close(100);
  });

  // scrubEvent drops the events of errors that are not reportable: a message must go through.
  it('sends a warning message with its fingerprint, tags and extra data', () => {
    reportWarning('Output schema violation in list-backup at $[*].size_used: invalid_type', {
      fingerprint: ['output-schema', 'list-backup', '$[*].size_used', 'invalid_type'],
      tags: { tool: 'list-backup' },
      extra: { expected: 'int', received: 'string' },
    });

    expect(events).toHaveLength(1);
    const [sent] = events;
    expect(sent.level).toBe('warning');
    expect(sent.message).toBe(
      'Output schema violation in list-backup at $[*].size_used: invalid_type'
    );
    expect(sent.fingerprint).toEqual([
      'output-schema',
      'list-backup',
      '$[*].size_used',
      'invalid_type',
    ]);
    expect(sent.tags).toMatchObject({ tool: 'list-backup' });
    expect(sent.extra).toEqual({ expected: 'int', received: 'string' });
  });
});
