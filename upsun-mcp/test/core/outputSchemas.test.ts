import { describe, expect, it } from '@jest/globals';
import { z } from 'zod';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/server/validators/ajv';
import { BackupFromJSON } from 'upsun-sdk-node/dist/model/Backup.js';
import {
  checkOutput,
  hasOutputSchema,
  outputSchemaFor,
  TOOL_OUTPUTS,
} from '../../src/core/outputSchemas.js';

/** A backup as the API sends it: snake_case, microsecond offsets, HAL links. */
function rawBackup(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'a1b2c3d4e5f6g7h8i9j0k1l2m3',
    created_at: '2026-12-15T09:27:03.123456+00:00',
    updated_at: '2026-12-15T09:31:44.654321+00:00',
    attributes: { 'customer-label': 'acme-private' },
    status: 'CREATED',
    expires_at: null,
    index: 3,
    commit_id: '0123456789abcdef0123456789abcdef01234567',
    environment: 'acme-main',
    safe: true,
    size_of_volumes: 1073741824,
    size_used: 536870912,
    size_object_storage: null,
    deployment: 'acme-deployment-1',
    restorable: true,
    automated: false,
    _links: { self: { href: 'https://api.upsun.com/backups/a1b2' } },
    ...overrides,
  };
}

/** What get-backup sends: the SDK's camelCase object, after JSON.stringify. */
function getBackupOutput(overrides: Record<string, unknown> = {}): unknown {
  return JSON.parse(JSON.stringify(BackupFromJSON(rawBackup(overrides))));
}

/** An item of list-backup. The overrides replace output fields, which the SDK would convert. */
function listedBackup(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...(getBackupOutput() as object), ...overrides };
}

/** An item of list-activity, which returns the raw API JSON. */
function rawActivity(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'a1b2c3d4e5f6g',
    created_at: '2026-12-15T09:27:03.123456+00:00',
    updated_at: '2026-12-15T09:31:44.654321+00:00',
    type: 'environment.push',
    parameters: {},
    project: 'abcdefghijklm',
    state: 'complete',
    result: 'success',
    started_at: '2026-12-15T09:27:04.123456+00:00',
    completed_at: '2026-12-15T09:31:44.654321+00:00',
    completion_percent: 100,
    failure_reason: null,
    cancelled_at: null,
    timings: {},
    log: '',
    payload: {},
    description: null,
    text: null,
    expires_at: null,
    commands: [],
    _links: { self: { href: 'https://api.upsun.com/activities/a1b2' } },
    ...overrides,
  };
}

function schema(tool: string) {
  const entry = outputSchemaFor(tool);
  if (!entry) {
    throw new Error(`no schema for ${tool}`);
  }
  return entry;
}

describe('checkOutput on a valid output', () => {
  it('finds nothing in a raw activity list, HAL links included', () => {
    expect(checkOutput('list-activity', [rawActivity()])).toEqual([]);
  });

  it('finds nothing in the camelCase list-backup output', () => {
    expect(checkOutput('list-backup', [listedBackup(), listedBackup({ index: null })])).toEqual([]);
  });

  it('finds nothing in an empty backup list', () => {
    expect(checkOutput('list-backup', [])).toEqual([]);
  });

  it('finds nothing in the camelCase get-backup output', () => {
    expect(checkOutput('get-backup', getBackupOutput())).toEqual([]);
  });

  it('throws for a tool that has no schema', () => {
    expect(() => checkOutput('get-activity-log', {})).toThrow(
      'No output schema for the tool get-activity-log'
    );
  });
});

describe('checkOutput violations', () => {
  it('reports a wrong type with the expected and received types', () => {
    expect(checkOutput('list-backup', [listedBackup({ sizeUsed: '512' })])).toEqual([
      {
        kind: 'violation',
        path: '$[*].sizeUsed',
        code: 'invalid_type',
        expected: 'number',
        received: 'string',
      },
    ]);
  });

  it('reports a non-integer number for a spec integer', () => {
    expect(checkOutput('list-backup', [listedBackup({ index: 1.5 })])).toEqual([
      expect.objectContaining({ path: '$[*].index', expected: 'int', received: 'number' }),
    ]);
  });

  // The SDK maps a missing API field to undefined, which JSON.stringify drops.
  it('reports a required field that the API leaves out, in the get-backup output', () => {
    const raw = rawBackup();
    delete raw.size_object_storage;
    const output = JSON.parse(JSON.stringify(BackupFromJSON(raw)));
    expect(checkOutput('get-backup', output)).toEqual([
      {
        kind: 'violation',
        path: '$.sizeObjectStorage',
        code: 'invalid_type',
        expected: 'number',
        received: 'undefined',
      },
    ]);
  });

  it('reports a status that the spec enum does not have', () => {
    expect(checkOutput('list-backup', [listedBackup({ status: 'PENDING' })])).toEqual([
      expect.objectContaining({ kind: 'violation', path: '$[*].status', code: 'invalid_value' }),
    ]);
  });

  it('names a field of a raw list in snake_case', () => {
    expect(checkOutput('list-activity', [rawActivity({ created_at: 7 })])).toEqual([
      expect.objectContaining({ kind: 'violation', path: '$[*].created_at' }),
    ]);
  });

  it('reports a date-time with no offset', () => {
    expect(checkOutput('list-backup', [listedBackup({ createdAt: '2026-12-15 09:27' })])).toEqual([
      expect.objectContaining({
        path: '$[*].createdAt',
        code: 'invalid_format',
        expected: 'datetime',
        received: 'string',
      }),
    ]);
  });

  it('writes a record key as * so the path holds no customer data', () => {
    const findings = checkOutput('list-backup', [listedBackup({ attributes: { 'acme-team': 7 } })]);
    expect(findings).toEqual([expect.objectContaining({ path: '$[*].attributes.*' })]);
  });

  it('reports a list that is not an array at the root', () => {
    expect(checkOutput('list-backup', { items: [] })).toEqual([
      expect.objectContaining({ path: '$', expected: 'array', received: 'object' }),
    ]);
  });

  it('keeps one finding per path when many list items share it', () => {
    const findings = checkOutput('list-backup', [
      listedBackup({ sizeUsed: 'x' }),
      listedBackup({ sizeUsed: 'y' }),
    ]);
    expect(findings).toHaveLength(1);
  });

  it('holds no value of the output', () => {
    const findings = checkOutput('list-backup', [
      listedBackup({ sizeUsed: 'acme-size', status: 'acme-status', 'acme new field': 'acme-x' }),
    ]);
    expect(findings.length).toBeGreaterThan(0);
    expect(JSON.stringify(findings)).not.toMatch(/acme/);
  });
});

describe('checkOutput in a oneOf', () => {
  // list-domain items are a oneOf of the production and replacement domain schemas.
  it('names the fields of the closest member, not the union', () => {
    const findings = checkOutput('list-domain', [{ type: 'production' }]);
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.every(f => f.code !== 'invalid_union')).toBe(true);
    expect(findings.every(f => f.path.startsWith('$[*].'))).toBe(true);
  });
});

describe('checkOutput drift', () => {
  it('reports a field that the spec does not know as drift', () => {
    expect(checkOutput('list-backup', [listedBackup({ region: 'eu-5' })])).toEqual([
      { kind: 'drift', path: '$[*].region', code: 'unrecognized_keys', received: 'string' },
    ]);
  });

  it('does not report the HAL keys as drift', () => {
    expect(checkOutput('list-backup', [listedBackup({ _embedded: {} })])).toEqual([]);
  });

  it('writes an unknown key that is not a field name as <key>', () => {
    expect(checkOutput('get-backup', { ...(getBackupOutput() as object), 'a b': 1 })).toEqual([
      expect.objectContaining({ kind: 'drift', path: '$.<key>' }),
    ]);
  });
});

describe('the open schemas as JSON Schema', () => {
  // A future MCP outputSchema must accept the HAL keys and new API fields.
  it('allows unknown keys on each backup object', () => {
    const json = z.toJSONSchema(schema('list-backup').open, { io: 'output' }) as {
      items: { additionalProperties: unknown };
    };
    expect(json.items.additionalProperties).toEqual({});
  });

  // MCP clients check structured output with Ajv: it must accept what zod accepts.
  it('accepts both outputs with the Ajv validator of the MCP SDK', () => {
    const validator = new AjvJsonSchemaValidator();
    const check = (tool: string, payload: unknown) =>
      validator.getValidator(z.toJSONSchema(schema(tool).open, { io: 'output' }) as never)(payload)
        .valid;

    expect(check('list-backup', [listedBackup()])).toBe(true);
    expect(check('get-backup', getBackupOutput())).toBe(true);
    expect(check('list-backup', [listedBackup({ sizeUsed: '512' })])).toBe(false);
  });
});

describe('the schema of every tool', () => {
  // The $ref schemas build lazily, on the first parse: parse each one to find a schema that cannot run.
  it.each(
    [...TOOL_OUTPUTS].flatMap(([tool, output]) =>
      typeof output.operation === 'string'
        ? [[tool, {}]]
        : Object.keys(output.operation.operations).map(value => [
            tool,
            { [(output.operation as { param: string }).param]: value },
          ])
    ) as [string, Record<string, unknown>][]
  )('builds and runs for %s %j', (tool, params) => {
    const schema = outputSchemaFor(tool, params);
    expect(schema).toBeDefined();
    for (const value of [{}, [], null, 'x']) {
      expect(() => schema?.open.safeParse(value)).not.toThrow();
      expect(() => schema?.strict.safeParse(value)).not.toThrow();
      expect(() => checkOutput(tool, value, params)).not.toThrow();
    }
  });

  it('gives no schema for an argument value that picks no operation', () => {
    expect(outputSchemaFor('get-environment-resources', { view: 'other' })).toBeUndefined();
    expect(outputSchemaFor('get-environment-resources', {})).toBeUndefined();
  });

  it('gives no schema for a tool that builds its own output', () => {
    expect(hasOutputSchema('get-environment-deployment')).toBe(false);
    expect(hasOutputSchema('query-environment-log')).toBe(false);
  });
});
