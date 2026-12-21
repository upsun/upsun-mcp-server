import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import type { ErrorEvent } from '@sentry/node';
import { FetchError, ResponseError } from 'upsun-sdk-node/dist/core/runtime.js';
import { setupTestEnvironment, teardownTestEnvironment } from '../helpers/test-env.js';
import { ClientError, isReportable, scrubEvent } from '../../src/core/errorReporting.js';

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
    } finally {
      await closeSentry(100);
    }
  });
});
