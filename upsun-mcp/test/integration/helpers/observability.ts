/**
 * A mock of the Observability logs API (`.../observability/logs/{overview,query}`), modeled on
 * the server's behavior rather than on the OpenAPI spec where they differ:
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
