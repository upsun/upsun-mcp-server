import { useHarness } from './helpers/harness.js';
import { SEED } from './helpers/mockApi.js';
import { LOG_BASE_TIME, LOG_ENTRY_COUNT } from './helpers/observability.js';

const h = useHarness();

// The whole seeded range: one entry every 10 s.
const range = {
  project_id: SEED.projectId,
  environment_name: SEED.environmentName,
  from: new Date(LOG_BASE_TIME * 1000).toISOString(),
  to: new Date((LOG_BASE_TIME + LOG_ENTRY_COUNT * 10) * 1000).toISOString(),
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = (tool: string, args: Record<string, unknown>): Promise<any> =>
  h.session.callJson(tool, { full: true, ...args });

describe('get-environment-log-overview', () => {
  it('returns severity counts per slot and the filter values', async () => {
    const result = await call('get-environment-log-overview', range);
    expect(result._total).toBe(LOG_ENTRY_COUNT);
    expect(result.data[0]).toEqual({
      timestamp: LOG_BASE_TIME,
      values: [{ severity: 'ERROR', count: 1 }],
    });
    expect(result.filters.fields.log_kind.values.map((v: { value: string }) => v.value)).toEqual(
      expect.arrayContaining(['access', 'application'])
    );
  });

  it('sends list filters with their mode', async () => {
    const result = await call('get-environment-log-overview', {
      ...range,
      severities: ['ERROR'],
      severities_mode: '1',
    });
    expect(result._total).toBe(LOG_ENTRY_COUNT / 10);
    expect(h.api.requests.at(-1)?.query).toContain('severities%5B%5D=ERROR&severities_mode=1');
  });

  it('refuses a list filter without its mode, before calling the API', async () => {
    const before = h.api.requests.length;
    expect(
      await h.session.callError('get-environment-log-overview', { ...range, severities: ['ERROR'] })
    ).toContain('severities_mode is required');
    expect(h.api.requests.length).toBe(before);
  });

  it.each([
    ['a Unix timestamp', LOG_BASE_TIME],
    ['a date-time without an offset', '2026-10-26T07:33:20'],
  ])('refuses %s as from, before calling the API', async (_, from) => {
    const before = h.api.requests.length;
    expect(await h.session.callError('get-environment-log-overview', { ...range, from })).toContain(
      'from: Expected an RFC 3339 date-time with an offset'
    );
    expect(h.api.requests.length).toBe(before);
  });

  it('forwards an API validation error', async () => {
    expect(
      await h.session.callError('get-environment-log-overview', { ...range, to: range.from })
    ).toContain('400');
  });
});

describe('query-environment-log', () => {
  it('returns 100 entries, newest first, then the next page from the cursor', async () => {
    const first = await call('query-environment-log', range);
    expect(first.data).toHaveLength(100);
    expect(first.data[0].content).toBe(`Log line ${LOG_ENTRY_COUNT - 1}`);
    expect(first._has_more_results).toBe(true);

    const next = await call('query-environment-log', { ...range, cursor: first._cursor });
    expect(next.data).toHaveLength(LOG_ENTRY_COUNT - 100);
    expect(next._has_more_results).toBe(false);
  });

  it('keeps the pagination fields and returns compact entries without full', async () => {
    const result = await h.session.callJson('query-environment-log', range);
    expect(result).toMatchObject({ _has_more_results: true, _cursor: expect.any(String) });
    expect(Object.keys(result.data[0]).sort()).toEqual(
      [
        'command',
        'container_image',
        'content',
        'datetime',
        'instance',
        'log_kind',
        'service',
        'severity',
        'unit',
      ].sort()
    );
  });

  it('filters by log kind', async () => {
    const result = await call('query-environment-log', {
      ...range,
      log_kinds: ['access'],
      log_kinds_mode: '1',
    });
    expect(result.data.every((e: { log_kind: string }) => e.log_kind === 'access')).toBe(true);
  });

  // The server reads `order_by`; the spec and the SDK send `order`, which it ignores.
  it.failing('sorts oldest first with order ASC (known bug: the API ignores `order`)', async () => {
    const result = await call('query-environment-log', { ...range, order: 'ASC' });
    expect(result.data[0].content).toBe('Log line 0');
  });
});
