import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import * as Sentry from '@sentry/node';
import type { ErrorEvent } from '@sentry/node';
import { scrubEvent } from '../../src/core/errorReporting.js';
import { OutputShadow, REPORT_WINDOW_MS } from '../../src/core/outputShadow.js';
import { outputSchemaFor } from '../../src/core/outputSchemas.js';

function backup(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'a1b2c3d4e5f6g7h8i9j0k1l2m3',
    created_at: '2026-12-15T09:27:03.123456+00:00',
    updated_at: '2026-12-15T09:31:44.654321+00:00',
    attributes: {},
    status: 'CREATED',
    expires_at: null,
    index: 3,
    commit_id: '0123456789abcdef0123456789abcdef01234567',
    environment: 'acme-main',
    safe: true,
    size_of_volumes: 1024,
    size_used: 512,
    size_object_storage: null,
    deployment: null,
    restorable: true,
    automated: false,
    ...overrides,
  };
}

function result(payload: unknown) {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

const PARAMS = { project_id: 'p', environment_name: 'main' };

describe('OutputShadow', () => {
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
    jest.restoreAllMocks();
    await Sentry.close(100);
  });

  it('reports nothing for a valid output', () => {
    expect(new OutputShadow().validate('list-backup', PARAMS, result([backup()]))).toEqual([]);
    expect(events).toEqual([]);
  });

  it('sends a violation to Sentry with no value of the output', () => {
    const findings = new OutputShadow().validate(
      'list-backup',
      PARAMS,
      result([backup({ size_used: 'acme-secret-size' })])
    );

    expect(findings).toEqual([
      expect.objectContaining({ kind: 'violation', path: '$[*].size_used' }),
    ]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      level: 'warning',
      fingerprint: ['output-schema', 'list-backup', '$[*].size_used', 'invalid_type'],
      tags: { tool: 'list-backup', 'output.path': '$[*].size_used', 'output.code': 'invalid_type' },
    });
    expect(JSON.stringify(events)).not.toContain('acme');
  });

  // Drift would not break a future outputSchema: it goes to the logs and spans only.
  it('reports a drift but does not send it to Sentry', () => {
    const findings = new OutputShadow().validate(
      'list-backup',
      PARAMS,
      result([backup({ region: 'eu-5' })])
    );

    expect(findings).toEqual([expect.objectContaining({ kind: 'drift', path: '$[*].region' })]);
    expect(events).toEqual([]);
  });

  it('reports a finding once per window, then again after the window', () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const shadow = new OutputShadow();
    const bad = result([backup({ size_used: 'x' })]);

    expect(shadow.validate('list-backup', PARAMS, bad)).toHaveLength(1);
    now.mockReturnValue(1_000_000 + REPORT_WINDOW_MS - 1);
    expect(shadow.validate('list-backup', PARAMS, bad)).toHaveLength(0);
    now.mockReturnValue(1_000_000 + REPORT_WINDOW_MS);
    expect(shadow.validate('list-backup', PARAMS, bad)).toHaveLength(1);
    expect(events).toHaveLength(2);
  });

  // A hit inside the window must not push the next report further away.
  it('reports again after the window even when the finding comes back on each call', () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(0);
    const shadow = new OutputShadow();
    const bad = result([backup({ size_used: 'x' })]);

    shadow.validate('list-backup', PARAMS, bad);
    for (let t = REPORT_WINDOW_MS / 4; t < REPORT_WINDOW_MS; t += REPORT_WINDOW_MS / 4) {
      now.mockReturnValue(t);
      expect(shadow.validate('list-backup', PARAMS, bad)).toHaveLength(0);
    }
    now.mockReturnValue(REPORT_WINDOW_MS);
    expect(shadow.validate('list-backup', PARAMS, bad)).toHaveLength(1);
  });

  it('keeps separate windows for separate findings', () => {
    const shadow = new OutputShadow();
    shadow.validate('list-backup', PARAMS, result([backup({ size_used: 'x' })]));
    expect(shadow.validate('list-backup', PARAMS, result([backup({ index: 'x' })]))).toHaveLength(
      1
    );
  });

  it.each([
    [
      'a call with full: true',
      'list-backup',
      { ...PARAMS, full: true },
      result([backup({ size_used: 'x' })]),
    ],
    ['a tool with no schema', 'get-activity-log', PARAMS, result({ size_used: 'x' })],
    [
      'an error result',
      'list-backup',
      PARAMS,
      { ...result([backup({ size_used: 'x' })]), isError: true },
    ],
    ['a result with no text', 'list-backup', PARAMS, { content: [] }],
    [
      'a result that is not JSON',
      'list-backup',
      PARAMS,
      { content: [{ type: 'text', text: 'oops' }] },
    ],
    ['a result that is not an object', 'list-backup', PARAMS, undefined],
  ])('checks nothing for %s', (_case, tool, params, toolResult) => {
    expect(new OutputShadow().validate(tool, params, toolResult)).toEqual([]);
    expect(events).toEqual([]);
  });

  it('checks nothing for a text longer than 512 KiB', () => {
    const big = [backup({ size_used: 'x', commit_id: 'c'.repeat(512 * 1024) })];
    expect(new OutputShadow().validate('list-backup', PARAMS, result(big))).toEqual([]);
  });

  it('leaves the result unchanged when the schema check throws', () => {
    const schema = outputSchemaFor('list-backup');
    if (!schema) {
      throw new Error('no list-backup schema');
    }
    jest.spyOn(schema.open, 'safeParse').mockImplementation(() => {
      throw new Error('validator crash');
    });
    const toolResult = result([backup()]);
    const copy = structuredClone(toolResult);

    expect(new OutputShadow().validate('list-backup', PARAMS, toolResult)).toEqual([]);
    expect(toolResult).toEqual(copy);
  });
});
