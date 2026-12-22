/**
 * Output schemas of the read tools, checked in shadow: no tool declares them to MCP yet.
 *
 * Each schema follows the Upsun OpenAPI spec, with one exception: the spec closes most objects
 * (`additionalProperties: false`), but the API also sends HAL keys and new fields. The `open`
 * schema accepts unknown keys, as a future MCP `outputSchema` must; the `strict` schema only
 * finds them, to report them as drift.
 */

import { z } from 'zod';
import { HAL_KEYS } from './lean.js';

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

const dateTime = (): z.ZodNullable<z.ZodISODateTime> => z.iso.datetime({ offset: true }).nullable();

/** `Backup` in the spec. */
const BACKUP_FIELDS = {
  id: z.string(),
  created_at: dateTime(),
  updated_at: dateTime(),
  attributes: z.record(z.string(), z.string()),
  status: z.enum(['CREATED', 'DELETING']),
  expires_at: dateTime(),
  index: z.int().nullable(),
  commit_id: z.string(),
  environment: z.string(),
  safe: z.boolean(),
  size_of_volumes: z.int().nullable(),
  size_used: z.int().nullable(),
  size_object_storage: z.int().nullable(),
  deployment: z.string().nullable(),
  restorable: z.boolean(),
  automated: z.boolean(),
} satisfies z.ZodRawShape;

/** The top-level keys in camelCase, as the Upsun SDK's `FromJSON` functions rename them. */
function camelKeys(shape: z.ZodRawShape): z.ZodRawShape {
  return Object.fromEntries(
    Object.entries(shape).map(([key, type]) => [
      key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()),
      type,
    ])
  );
}

function object(shape: z.ZodRawShape): OutputSchema {
  return { open: z.looseObject(shape), strict: z.strictObject(shape) };
}

function arrayOf(item: OutputSchema): OutputSchema {
  return { open: z.array(item.open), strict: z.array(item.strict) };
}

/** Tool name → schema of the JSON text that the tool returns. */
export const OUTPUT_SCHEMAS: ReadonlyMap<string, OutputSchema> = new Map([
  // The SDK's `get()` returns camelCase objects; its `list()` returns the raw snake_case JSON.
  ['get-backup', object(camelKeys(BACKUP_FIELDS))],
  ['list-backup', arrayOf(object(BACKUP_FIELDS))],
]);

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
  while (current instanceof z.ZodNullable || current instanceof z.ZodOptional) {
    current = current.unwrap() as z.ZodType;
  }
  return current;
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
 * Checks a tool's parsed JSON output against its schema. Throws for a tool with no schema.
 * The findings hold paths, codes and types only: never a value from the output.
 */
export function checkOutput(tool: string, payload: unknown): Finding[] {
  const schema = OUTPUT_SCHEMAS.get(tool);
  if (!schema) {
    throw new Error(`No output schema for the tool ${tool}`);
  }
  const findings: Finding[] = [];

  for (const issue of schema.open.safeParse(payload).error?.issues ?? []) {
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
      findings.push({
        kind: 'drift',
        path: normalisePath(schema.strict, path),
        code: issue.code,
        received: jsonType(valueAt(payload, path)),
      });
    }
  }

  // The items of a list share their paths: keep one finding per path and code.
  const unique = new Map(findings.map(f => [`${f.kind}|${f.path}|${f.code}`, f]));
  return [...unique.values()];
}
