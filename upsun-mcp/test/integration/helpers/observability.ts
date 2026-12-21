/**
 * A mock of the Observability API. The logs mock (`.../observability/logs/{overview,query}`) is
 * modeled on the server's behavior rather than on the OpenAPI spec where they differ:
 * - the sort parameter is `order_by`; `order`, which the spec and the SDK send, is ignored;
 * - `log_kinds` has no default: all kinds are returned;
 * - a list sent without its `_mode` is included (mode "1").
 */

export const LOG_BASE_TIME = 1_793_000_000;
export const LOG_ENTRY_COUNT = 150;
const PAGE_SIZE = 100;
const SEVERITIES = [
  'EMERGENCY',
  'ALERT',
  'CRITICAL',
  'ERROR',
  'WARNING',
  'NOTICE',
  'INFO',
  'DEBUG',
];
const FILTERS = [
  ['severities', 'severity'],
  ['services', 'service'],
  ['instances', 'instance'],
  ['hosts', 'host'],
  ['commands', 'command'],
  ['units', 'unit'],
  ['container_ids', 'container_id'],
  ['container_images', 'container_image'],
  ['log_kinds', 'log_kind'],
] as const;

type LogEntry = Record<string, string | object>;

// One entry every 10 s from LOG_BASE_TIME; ULID-shaped cursors sort like the timestamps.
const ENTRIES: LogEntry[] = Array.from({ length: LOG_ENTRY_COUNT }, (_, i) => {
  const cursor = `01KB${String(i).padStart(22, '0')}`;
  return {
    cursor,
    timestamp: String(LOG_BASE_TIME + i * 10),
    datetime: new Date((LOG_BASE_TIME + i * 10) * 1000).toISOString().replace('Z', '000Z'),
    severity: i % 10 === 0 ? 'ERROR' : 'INFO',
    service: 'app',
    unit: 'app.service',
    instance: '',
    host: 'web-0',
    command: 'php-fpm',
    container_id: 'c0ffee',
    container_image: 'php:8.4',
    log_kind: i % 3 === 0 ? 'access' : 'application',
    content: `Log line ${i}`,
    context: '',
    infrastructure_tags: { 'container.service': 'app' },
    metadata: { cursor },
  };
});

interface Result {
  status: number;
  body: unknown;
}

function violation(field: string, message: string): Result {
  return {
    status: 400,
    body: {
      type: 'https://tools.ietf.org/html/rfc2616#section-1',
      title: 'Please ensure parameters are correct.',
      status: 400,
      violations: { [field]: [message] },
    },
  };
}

/** Answers GET .../observability/logs/{kind} for one project and environment. */
export function handleLogs(
  kind: 'overview' | 'query',
  params: URLSearchParams,
  projectId: string,
  environmentId: string
): Result {
  const from = Number(params.get('from'));
  const to = Number(params.get('to'));
  for (const [name, value] of [
    ['from', from],
    ['to', to],
  ] as const) {
    if (!Number.isInteger(value) || value <= 0) {
      return violation(name, `Parameter "${name}" is required and must be a timestamp.`);
    }
  }
  if (to <= from) {
    return violation('to', 'Parameter "to" must be greater than "from".');
  }

  const echo: Record<string, unknown> = {};
  let entries = ENTRIES.filter(e => Number(e.timestamp) >= from && Number(e.timestamp) < to);
  for (const [name, field] of FILTERS) {
    const values = params.getAll(`${name}[]`);
    if (values.length === 0) {
      continue;
    }
    if (name === 'severities' && values.some(v => !SEVERITIES.includes(v))) {
      return violation(name, 'The value you selected is not a valid choice.');
    }
    const mode = params.get(`${name}_mode`) ?? '1';
    entries = entries.filter(e => values.includes(e[field] as string) === (mode === '1'));
    echo[`_${name}`] = values;
    echo[`_${name}_mode`] = mode;
  }
  const meta = {
    _project_id: projectId,
    _environment_id: environmentId,
    _branch_machine_name: `${environmentId}-bvxea6i`,
  };

  if (kind === 'overview') {
    const grain = Math.max(10, Math.ceil((to - from) / 400 / 10) * 10);
    const data = [];
    for (let slot = from; slot < to; slot += grain) {
      const counts = new Map<string, number>();
      for (const e of entries) {
        const t = Number(e.timestamp);
        if (t >= slot && t < slot + grain) {
          counts.set(e.severity as string, (counts.get(e.severity as string) ?? 0) + 1);
        }
      }
      data.push(
        counts.size
          ? {
              timestamp: slot,
              values: [...counts].sort().map(([severity, count]) => ({ severity, count })),
            }
          : { timestamp: slot }
      );
    }
    const fields = Object.fromEntries(
      FILTERS.map(([, field]) => {
        const counts = new Map<string, number>();
        entries.forEach(e =>
          counts.set(e[field] as string, (counts.get(e[field] as string) ?? 0) + 1)
        );
        return [
          field,
          {
            distinct_values: counts.size,
            type: 'string',
            values: [...counts].map(([value, count]) => ({ value, count })),
          },
        ];
      })
    );
    return {
      status: 200,
      body: {
        _grain: grain,
        _from: from,
        _to: to,
        ...meta,
        ...echo,
        _total: entries.length,
        data,
        _links: {},
        filters: { fields, max_applicable_filters: 45 },
      },
    };
  }

  const order = params.get('order_by') === 'ASC' ? 'ASC' : 'DESC';
  const cursor = params.get('cursor');
  const sorted = order === 'ASC' ? entries : [...entries].reverse();
  const after = cursor
    ? sorted.filter(e => (order === 'ASC' ? e.cursor > cursor : e.cursor < cursor))
    : sorted;
  const page = after.slice(0, PAGE_SIZE);
  // The timestamp is internal to the mock.
  const data = page.map(({ timestamp: _, ...e }) => e);
  return {
    status: 200,
    body: {
      _from: from,
      _to: to,
      _order: order,
      ...meta,
      ...echo,
      _cursor: page.at(-1)?.cursor ?? cursor,
      _has_more_results: after.length > PAGE_SIZE,
      data,
      _links: {},
    },
  };
}

export const PROFILE_UUID = '0b8e7d2c-5f4a-4c3b-9a1e-6d2f8c7b4a10';
const SECOND_PROFILE_UUID = '5d1c9e4a-2b7f-4e8d-a3c6-1f0b9e8d7c25';
/** The graph page of the profile, in its finished `profile` reply. */
export const PROFILE_GRAPH_URL = `https://app.blackfire.io/envs/env1/profiles/${PROFILE_UUID}/graph`;

export const BLACKFIRE_TRANSACTION = 'App\\Controller\\HomeController::index';
export const CONPROF_APP = 'app';

const frame = (name: string, filename: string | null, line: number | null): string =>
  JSON.stringify({ filename, name, line });

interface ReadResult {
  status: number;
  contentType: string;
  body: string;
}

const ok = (body: unknown): ReadResult => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

function readViolation(field: string, message: string): ReadResult {
  const { status, body } = violation(field, message);
  return { status, contentType: 'application/problem+json', body: JSON.stringify(body) };
}

/**
 * Answers the GET routes of the Observability API that the read tools call, other than the logs,
 * for one project and environment. Returns undefined for any other path.
 */
export function handleObservabilityRead(
  route: string,
  params: URLSearchParams
): ReadResult | undefined {
  const link = (path: string): object => ({ href: `/observability/${path}` });
  switch (route) {
    case '/observability':
      return ok({
        project_id: 'abcdefghij234',
        environment_id: 'main',
        environment_type: 'production',
        vendor: 'upsun',
        retention: { logs: 7 },
        data_retention: { logs: { default_config: { period: 7 } } },
        _links: {
          self: link(''),
          resources_by_service: { app: link('resources/service/app') },
          resources_overview: link('resources/overview'),
          blackfire_server_global: link('server'),
          blackfire_server_transactions_breakdown: link('server/transactions-break-down'),
          http_metrics_timeline_urls: link('http/breakdown/urls'),
          conprof_applications: { href: '/continuous-profiling' },
        },
      });
    case '/observability/http/breakdown/urls':
    case '/observability/http/breakdown/ips':
    case '/observability/http/breakdown/user-agents':
    case '/observability/server/caches':
    case '/observability/server/top-spans':
      return ok({ data: [], _links: { self: link('') } });
    case '/observability/resources/overview':
    case '/observability/resources/summary':
    case '/observability/resources/service/app':
      for (const name of ['types', 'aggs']) {
        if (params.getAll(`${name}[]`).length === 0) {
          return readViolation(name, `Parameter "${name}" is required.`);
        }
      }
      return ok({ data: [], _links: { self: link('') } });
    case '/observability/server':
      // The API requires keys.
      return params.getAll('keys[]').length ? ok({ data: [] }) : undefined;
    case '/observability/server/transactions-break-down':
      return ok({
        transactions: {
          data: [{ transaction: BLACKFIRE_TRANSACTION, impact: 0.42, _links: link('profiles') }],
        },
      });
    case '/observability/profiles': {
      // The API applies start_date and end_date each alone, bounds included, then pages the result.
      const createdAt = new Date();
      const start = params.get('start_date');
      const end = params.get('end_date');
      const inRange =
        (start === null || createdAt >= new Date(start)) &&
        (end === null || createdAt <= new Date(end));
      const all = inRange
        ? [PROFILE_UUID, SECOND_PROFILE_UUID].map(uuid => ({
            uuid,
            created_at: createdAt.toISOString(),
            agent: { env_uuid: '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f' },
            _links: {
              graph_url: { href: `https://blackfire.io/profiles/${uuid}/graph`, type: 'text/html' },
            },
          }))
        : [];
      const perPage = Number(params.get('items_per_page') ?? 30);
      const page = Number(params.get('page') ?? 1);
      return ok({
        page,
        pages: Math.ceil(all.length / perPage),
        total: all.length,
        profiles: all.slice((page - 1) * perPage, page * perPage),
      });
    }
    case '/observability/profiles/recommendations':
      return ok({
        recommendations: [{ title: 'Enable OPcache', profile_uuid: PROFILE_UUID, _links: {} }],
      });
    case `/observability/profiles/${PROFILE_UUID}/profile`:
      // create-blackfire-profile polls it until status_name is "finished".
      return ok({
        uuid: PROFILE_UUID,
        profile: { status_name: 'finished', _links: { graph_url: { href: PROFILE_GRAPH_URL } } },
        _links: {},
      });
    case `/observability/profiles/${PROFILE_UUID}/graph`:
    case `/observability/profiles/${PROFILE_UUID}/timeline`:
    case `/observability/profiles/${PROFILE_UUID}/subprofiles`:
      return ok({ uuid: PROFILE_UUID, _links: {} });
    case '/continuous-profiling':
      return ok({ applications: { [CONPROF_APP]: { profile_types: { cpu: {} } } } });
    case `/continuous-profiling/app/${CONPROF_APP}`:
    case `/continuous-profiling/app/${CONPROF_APP}/filter`:
      return ok({ data: [] });
    case `/continuous-profiling/app/${CONPROF_APP}/merge`:
      if (params.get('out') === 'dot') {
        return {
          status: 200,
          contentType: 'text/vnd.graphviz',
          body: 'digraph "cpu" { N1 -> N2 }',
        };
      }
      return ok({
        version: 1,
        flamebearer: {
          names: [
            frame('total', null, null),
            frame('App\\Kernel::handle', '/app/src/Kernel.php', 42),
          ],
          levels: [
            [0, 100, 10, 0],
            [0, 90, 90, 1],
          ],
          numTicks: 100,
          maxSelf: 90,
        },
        metadata: {
          format: 'single',
          spyName: 'phpspy',
          sampleRate: 100,
          units: 'nanoseconds',
          name: 'cpu',
        },
        _profile_type: 'cpu',
        _sample_unit: 'nanoseconds',
      });
  }
  return undefined;
}
