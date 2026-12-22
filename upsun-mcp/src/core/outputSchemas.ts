/**
 * Output schemas of the read tools, checked in shadow: no tool declares them to MCP yet.
 *
 * Each schema comes from the response schema of the tool's operation in the Upsun OpenAPI spec
 * (`outputSpec.json`, written by `scripts/extract-output-spec.mjs`). The `open` schema accepts
 * unknown keys, as a future MCP `outputSchema` must; the `strict` schema only finds them, to
 * report them as drift.
 */

import { z } from 'zod';
import { HAL_KEYS } from './lean.js';
import { openApiToZod } from './openApiZod.js';
import type { OpenApiSchema } from './openApiZod.js';
import outputSpec from './outputSpec.json' with { type: 'json' };

/** A violation would make a real `outputSchema` reject the result; a drift would not. */
export interface Finding {
  kind: 'violation' | 'drift';
  /** The path in the output, with array indexes and record keys replaced by `*`. */
  path: string;
  /** The zod issue code. */
  code: string;
  /** The type or format the schema expects, never a value. */
  expected?: string;
  /** The JSON type of the value found at the path, never the value. */
  received?: string;
}

interface OutputSchema {
  open: z.ZodType;
  strict: z.ZodType;
}

interface ToolOutput {
  /**
   * `METHOD /path`, as in the spec and in `outputSpec.json`; or, for a tool that calls one of
   * several operations, the tool argument that picks it and the operation for each value.
   */
  operation: string | { param: string; operations: Record<string, string> };
  /** `camel` for a result that went through an SDK `FromJSON` function; `snake` for raw JSON. */
  casing: 'snake' | 'camel';
  /** The part of the response that the tool returns: spec keys, `*` for the values of a map. */
  pick?: string[];
  /** Paths of the keys that the tool itself adds to the API result: they are not drift. */
  ownKeys?: string[];
}

const P = '/projects/{projectId}';
const E = `${P}/environments/{environmentId}`;
const O = `${E}/observability`;
const C = `${P}/environments/{envId}/continuous-profiling`;

/**
 * Tool name → the spec operation whose response the tool returns as JSON text. The tools that
 * build their own output (logs, deployment summary, URLs, profile merge) have no entry.
 */
export const TOOL_OUTPUTS: ReadonlyMap<string, ToolOutput> = new Map<string, ToolOutput>([
  ['get-activity', { operation: `GET ${P}/activities/{activityId}`, casing: 'camel' }],
  // The project and environment operations return the same `ActivityCollection`.
  ['list-activity', { operation: `GET ${P}/activities`, casing: 'snake' }],
  ['get-backup', { operation: `GET ${E}/backups/{backupId}`, casing: 'camel' }],
  ['list-backup', { operation: `GET ${E}/backups`, casing: 'snake' }],
  ['get-certificate', { operation: `GET ${P}/certificates/{certificateId}`, casing: 'camel' }],
  ['list-certificate', { operation: `GET ${P}/certificates`, casing: 'snake' }],
  ['get-domain', { operation: `GET ${P}/domains/{domainId}`, casing: 'camel' }],
  ['list-domain', { operation: `GET ${P}/domains`, casing: 'snake' }],
  ['info-environment', { operation: `GET ${E}`, casing: 'camel' }],
  ['list-environment', { operation: `GET ${P}/environments`, casing: 'snake' }],
  ['info-organization', { operation: 'GET /organizations/{organization_id}', casing: 'camel' }],
  ['list-organization', { operation: 'GET /users/{user_id}/organizations', casing: 'camel' }],
  ['info-project', { operation: `GET ${P}`, casing: 'camel' }],
  ['list-project', { operation: 'GET /organizations/{organization_id}/projects', casing: 'camel' }],
  [
    'get-route',
    {
      operation: `GET ${E}/deployments/{deploymentId}`,
      casing: 'camel',
      pick: ['routes', '*'],
      ownKeys: ['$.url'],
    },
  ],
  [
    'list-route',
    { operation: `GET ${E}/deployments/{deploymentId}`, casing: 'camel', pick: ['routes'] },
  ],
  [
    'get-environment-observability',
    { operation: `GET ${O}`, casing: 'snake', ownKeys: ['$.services', '$.available_tools'] },
  ],
  [
    'get-environment-http-breakdown',
    {
      operation: {
        param: 'kind',
        operations: {
          urls: `GET ${O}/http/breakdown/urls`,
          ips: `GET ${O}/http/breakdown/ips`,
          user_agents: `GET ${O}/http/breakdown/user-agents`,
        },
      },
      casing: 'snake',
    },
  ],
  [
    'get-environment-resources',
    {
      operation: {
        param: 'view',
        operations: {
          overview: `GET ${O}/resources/overview`,
          summary: `GET ${O}/resources/summary`,
          service: `GET ${O}/resources/service/{service}`,
        },
      },
      casing: 'snake',
    },
  ],
  [
    'get-environment-server-metrics',
    {
      operation: {
        param: 'view',
        operations: { global: `GET ${O}/server`, caches: `GET ${O}/server/caches` },
      },
      casing: 'snake',
    },
  ],
  [
    'get-environment-transactions',
    { operation: `GET ${O}/server/transactions-break-down`, casing: 'snake' },
  ],
  ['get-environment-top-spans', { operation: `GET ${O}/server/top-spans`, casing: 'snake' }],
  [
    'list-environment-profiles',
    { operation: `GET ${O}/profiles`, casing: 'snake', ownKeys: ['$.profiles[*].blackfire_url'] },
  ],
  [
    'get-environment-profile-recommendations',
    { operation: `GET ${O}/profiles/recommendations`, casing: 'snake' },
  ],
  [
    'get-environment-profile',
    {
      operation: {
        param: 'view',
        operations: {
          profile: `GET ${O}/profiles/{uuid}/profile`,
          graph: `GET ${O}/profiles/{uuid}/graph`,
          timeline: `GET ${O}/profiles/{uuid}/timeline`,
          subprofiles: `GET ${O}/profiles/{uuid}/subprofiles`,
        },
      },
      casing: 'snake',
    },
  ],
  ['list-continuous-profiling-apps', { operation: `GET ${C}`, casing: 'snake' }],
  ['get-continuous-profiling-filters', { operation: `GET ${C}/app/{app}/filter`, casing: 'snake' }],
  ['get-continuous-profiling-timeline', { operation: `GET ${C}/app/{app}`, casing: 'snake' }],
]);

const SPEC = outputSpec as {
  operations: Record<string, OpenApiSchema>;
  schemas: Record<string, OpenApiSchema>;
};

const REF_PREFIX = '#/components/schemas/';

function resolve(schema: OpenApiSchema): OpenApiSchema {
  if (!schema.$ref) {
    return schema;
  }
  const target = SPEC.schemas[schema.$ref.slice(REF_PREFIX.length)];
  if (!target) {
    throw new Error(`outputSpec.json has no schema for ${schema.$ref}`);
  }
  return resolve(target);
}

function responseSchema(operation: string, pick: string[] = []): OpenApiSchema {
  let schema = SPEC.operations[operation];
  if (!schema) {
    throw new Error(`outputSpec.json has no operation ${operation}`);
  }
  for (const key of pick) {
    const parent = resolve(schema);
    const child =
      key === '*'
        ? typeof parent.additionalProperties === 'object'
          ? parent.additionalProperties
          : undefined
        : parent.properties?.[key];
    if (!child) {
      throw new Error(`The response of ${operation} has no ${pick.join('.')}`);
    }
    schema = child;
  }
  return schema;
}

interface ToolSchemas {
  /** The tool argument that picks the schema, if any. */
  param?: string;
  /** Operation or argument value → schemas; the key is '' when no argument picks. */
  variants: Map<string, OutputSchema>;
  ownKeys: ReadonlySet<string>;
}

function build({ operation, casing, pick, ownKeys }: ToolOutput): ToolSchemas {
  const options = { schemas: SPEC.schemas, casing } as const;
  const schemas = (key: string): OutputSchema => {
    const schema = responseSchema(key, pick);
    return {
      open: openApiToZod(schema, { ...options, mode: 'open' }),
      strict: openApiToZod(schema, { ...options, mode: 'strict' }),
    };
  };
  const variants =
    typeof operation === 'string'
      ? new Map([['', schemas(operation)]])
      : new Map(Object.entries(operation.operations).map(([value, key]) => [value, schemas(key)]));
  return {
    param: typeof operation === 'string' ? undefined : operation.param,
    variants,
    ownKeys: new Set(ownKeys),
  };
}

const TOOL_SCHEMAS: ReadonlyMap<string, ToolSchemas> = new Map(
  [...TOOL_OUTPUTS].map(([tool, output]) => [tool, build(output)])
);

/** True when the tool has an output schema. */
export function hasOutputSchema(tool: string): boolean {
  return TOOL_SCHEMAS.has(tool);
}

/**
 * The schemas of a tool call's output, picked by its arguments; undefined when the tool has no
 * schema, or when the argument that picks one has an unknown value.
 */
export function outputSchemaFor(
  tool: string,
  params: Record<string, unknown> = {}
): OutputSchema | undefined {
  const entry = TOOL_SCHEMAS.get(tool);
  if (!entry) {
    return undefined;
  }
  const value = entry.param === undefined ? '' : params[entry.param];
  return typeof value === 'string' ? entry.variants.get(value) : undefined;
}

/** The JSON type of a value: `null` and `array` are their own types, as in JSON Schema. */
function jsonType(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return 'array';
  }
  if (typeof value === 'number' && Number.isInteger(value)) {
    return 'integer';
  }
  return typeof value;
}

function valueAt(payload: unknown, path: readonly PropertyKey[]): unknown {
  let value = payload;
  for (const segment of path) {
    if (typeof value !== 'object' || value === null) {
      return undefined;
    }
    value = (value as Record<PropertyKey, unknown>)[segment];
  }
  return value;
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

function unwrap(schema: z.ZodType | undefined): z.ZodType | undefined {
  let current = schema;
  for (;;) {
    if (current instanceof z.ZodNullable || current instanceof z.ZodOptional) {
      current = current.unwrap() as z.ZodType;
    } else if (current instanceof z.ZodLazy) {
      current = current._zod.def.getter() as z.ZodType;
    } else {
      return current;
    }
  }
}

/** The value type of an object's map keys, when the spec gives one. */
function catchallOf(schema: z.ZodObject): z.ZodType | undefined {
  const catchall = schema._zod.def.catchall as z.ZodType | undefined;
  return catchall instanceof z.ZodUnknown || catchall instanceof z.ZodNever ? undefined : catchall;
}

/**
 * Writes a path in a form that groups well and holds no customer data: an array index or a
 * record key becomes `*`, and a key that the schema does not know is kept only when it looks
 * like a field name.
 */
function normalisePath(schema: z.ZodType, path: readonly PropertyKey[]): string {
  let out = '$';
  let current: z.ZodType | undefined = schema;
  for (const segment of path) {
    current = unwrap(current);
    if (current instanceof z.ZodArray) {
      out += '[*]';
      current = current.element as z.ZodType;
    } else if (current instanceof z.ZodRecord) {
      out += '.*';
      current = current.valueType as z.ZodType;
    } else if (
      current instanceof z.ZodObject &&
      typeof segment === 'string' &&
      Object.hasOwn(current.shape, segment)
    ) {
      out += `.${segment}`;
      current = current.shape[segment] as z.ZodType;
    } else if (current instanceof z.ZodObject && catchallOf(current)) {
      out += '.*';
      current = catchallOf(current);
    } else {
      out +=
        typeof segment === 'number'
          ? '[*]'
          : `.${typeof segment === 'string' && IDENTIFIER.test(segment) ? segment : '<key>'}`;
      current = undefined;
    }
  }
  return out;
}

function expectedOf(issue: z.core.$ZodIssue): string | undefined {
  if (issue.code === 'invalid_type') {
    return issue.expected;
  }
  if (issue.code === 'invalid_format') {
    return issue.format;
  }
  return undefined;
}

/**
 * Replaces each union issue with the issues of its closest member (the one with the fewest
 * issues), so that a finding names a field and not just the union.
 */
function flattenUnions(issues: readonly z.core.$ZodIssue[]): z.core.$ZodIssue[] {
  return issues.flatMap(issue => {
    if (issue.code !== 'invalid_union' || issue.errors.length === 0) {
      return [issue];
    }
    let closest: z.core.$ZodIssue[] = issue.errors[0];
    for (const member of issue.errors) {
      if (member.length < closest.length) {
        closest = member;
      }
    }
    return flattenUnions(
      closest.map(member => ({ ...member, path: [...issue.path, ...member.path] }))
    );
  });
}

/**
 * Checks a tool's parsed JSON output against its schema. Throws for a tool with no schema.
 * The findings hold paths, codes and types only: never a value from the output.
 */
export function checkOutput(
  tool: string,
  payload: unknown,
  params: Record<string, unknown> = {}
): Finding[] {
  const schema = outputSchemaFor(tool, params);
  if (!schema) {
    throw new Error(`No output schema for the tool ${tool} with these arguments`);
  }
  const ownKeys = TOOL_SCHEMAS.get(tool)?.ownKeys ?? new Set<string>();
  const findings: Finding[] = [];

  for (const issue of flattenUnions(schema.open.safeParse(payload).error?.issues ?? [])) {
    findings.push({
      kind: 'violation',
      path: normalisePath(schema.open, issue.path),
      code: issue.code,
      expected: expectedOf(issue),
      received: jsonType(valueAt(payload, issue.path)),
    });
  }

  for (const issue of schema.strict.safeParse(payload).error?.issues ?? []) {
    if (issue.code !== 'unrecognized_keys') {
      continue;
    }
    for (const key of issue.keys) {
      if (HAL_KEYS.has(key)) {
        continue;
      }
      const path = [...issue.path, key];
      const normalised = normalisePath(schema.strict, path);
      if (ownKeys.has(normalised)) {
        continue;
      }
      findings.push({
        kind: 'drift',
        path: normalised,
        code: issue.code,
        received: jsonType(valueAt(payload, path)),
      });
    }
  }

  // The items of a list share their paths: keep one finding per path and code.
  const unique = new Map(findings.map(f => [`${f.kind}|${f.path}|${f.code}`, f]));
  return [...unique.values()];
}
