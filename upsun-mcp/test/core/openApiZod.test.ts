import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from '@jest/globals';
import { camelCase, openApiToZod } from '../../src/core/openApiZod.js';
import type { ConvertOptions, OpenApiSchema } from '../../src/core/openApiZod.js';

const OPEN: ConvertOptions = { schemas: {}, casing: 'snake', mode: 'open' };

function accepts(schema: OpenApiSchema, value: unknown, options: Partial<ConvertOptions> = {}) {
  return openApiToZod(schema, { ...OPEN, ...options }).safeParse(value).success;
}

describe('openApiToZod scalars', () => {
  it('checks integers, and refuses a fraction', () => {
    expect(accepts({ type: 'integer' }, 3)).toBe(true);
    expect(accepts({ type: 'integer' }, 3.5)).toBe(false);
  });

  it('checks the bounds that the spec gives', () => {
    const schema: OpenApiSchema = { type: 'number', minimum: 0, maximum: 1 };
    expect(accepts(schema, 0.5)).toBe(true);
    expect(accepts(schema, 2)).toBe(false);
  });

  it('checks the pattern and the lengths of a string', () => {
    const schema: OpenApiSchema = {
      type: 'string',
      pattern: '^[a-z]+$',
      minLength: 2,
      maxLength: 3,
    };
    expect(accepts(schema, 'abc')).toBe(true);
    expect(accepts(schema, 'ABC')).toBe(false);
    expect(accepts(schema, 'a')).toBe(false);
    expect(accepts(schema, 'abcd')).toBe(false);
  });

  it('checks a date-time and its offset', () => {
    const schema: OpenApiSchema = { type: 'string', format: 'date-time' };
    expect(accepts(schema, '2026-12-15T09:27:03.123456+00:00')).toBe(true);
    expect(accepts(schema, '2026-12-15T09:27:03')).toBe(false);
  });

  // The converter checks only date-time: other formats would differ between zod and Ajv.
  it('does not check the other string formats', () => {
    expect(accepts({ type: 'string', format: 'uuid' }, 'not-a-uuid')).toBe(true);
  });

  it('accepts null only for a nullable schema', () => {
    expect(accepts({ type: 'string' }, null)).toBe(false);
    expect(accepts({ type: 'string', nullable: true }, null)).toBe(true);
  });

  it('checks an enum, with null when the enum lists it', () => {
    expect(accepts({ type: 'string', enum: ['a', 'b'] }, 'a')).toBe(true);
    expect(accepts({ type: 'string', enum: ['a', 'b'] }, 'c')).toBe(false);
    expect(accepts({ type: 'string', enum: ['a', null] }, null)).toBe(true);
    expect(accepts({ type: 'integer', enum: [1, 2] }, 2)).toBe(true);
  });

  it('accepts any value for a schema with no type', () => {
    expect(accepts({}, { any: ['thing'] })).toBe(true);
  });

  it('throws for a type that the spec does not use', () => {
    expect(() => openApiToZod({ type: 'file' }, OPEN)).toThrow('Unsupported OpenAPI type: file');
  });
});

describe('openApiToZod objects', () => {
  const backup: OpenApiSchema = {
    type: 'object',
    properties: {
      size_used: { type: 'integer' },
      note: { type: 'string' },
      _links: { type: 'object' },
    },
    required: ['size_used', '_links'],
    additionalProperties: false,
  };

  it('requires the required keys only', () => {
    expect(accepts(backup, { size_used: 1 })).toBe(true);
    expect(accepts(backup, { note: 'x' })).toBe(false);
  });

  // lean() strips the HAL keys, so a required _links in the spec cannot be required here.
  it('never requires the HAL keys', () => {
    expect(accepts(backup, { size_used: 1 })).toBe(true);
  });

  it('accepts unknown keys in open mode, despite additionalProperties: false', () => {
    expect(accepts(backup, { size_used: 1, region: 'eu-5' })).toBe(true);
  });

  it('refuses unknown keys in strict mode', () => {
    expect(accepts(backup, { size_used: 1, region: 'eu-5' }, { mode: 'strict' })).toBe(false);
  });

  it('renames the declared keys to camelCase, at every level', () => {
    const schema: OpenApiSchema = {
      type: 'object',
      properties: {
        last_backup: {
          type: 'object',
          properties: { size_used: { type: 'integer' } },
          required: ['size_used'],
        },
      },
      required: ['last_backup'],
    };
    expect(accepts(schema, { lastBackup: { sizeUsed: 1 } }, { casing: 'camel' })).toBe(true);
    expect(accepts(schema, { last_backup: { size_used: 1 } }, { casing: 'camel' })).toBe(false);
  });

  // The SDK keeps the keys of a map as the API sends them.
  it('keeps the keys of a map in camelCase mode, and checks its values', () => {
    const schema: OpenApiSchema = {
      type: 'object',
      additionalProperties: { type: 'object', properties: { size_used: { type: 'integer' } } },
    };
    expect(accepts(schema, { my_app: { sizeUsed: 1 } }, { casing: 'camel' })).toBe(true);
    expect(accepts(schema, { my_app: { sizeUsed: 'x' } }, { casing: 'camel' })).toBe(false);
  });

  it('checks the extra keys of an object that has properties and a map type', () => {
    const schema: OpenApiSchema = {
      type: 'object',
      properties: { total: { type: 'integer' } },
      additionalProperties: { type: 'integer' },
    };
    expect(accepts(schema, { total: 1, web: 2 })).toBe(true);
    expect(accepts(schema, { total: 1, web: 'x' })).toBe(false);
  });

  it('accepts any key for a free-form object', () => {
    expect(accepts({ type: 'object' }, { anything: 1 }, { mode: 'strict' })).toBe(true);
  });
});

describe('openApiToZod composition', () => {
  const schemas: Record<string, OpenApiSchema> = {
    Base: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    Node: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        children: { type: 'array', items: { $ref: '#/components/schemas/Node' } },
      },
      required: ['name'],
    },
  };

  it('resolves a $ref', () => {
    expect(accepts({ $ref: '#/components/schemas/Base' }, { id: 'a' }, { schemas })).toBe(true);
    expect(accepts({ $ref: '#/components/schemas/Base' }, {}, { schemas })).toBe(false);
  });

  it('checks a recursive schema at depth', () => {
    const tree = { name: 'a', children: [{ name: 'b', children: [{ name: 'c' }] }] };
    expect(accepts({ $ref: '#/components/schemas/Node' }, tree, { schemas })).toBe(true);
    const bad = { name: 'a', children: [{ name: 'b', children: [{ name: 3 }] }] };
    expect(accepts({ $ref: '#/components/schemas/Node' }, bad, { schemas })).toBe(false);
  });

  it('merges the objects of an allOf, with their required keys', () => {
    const schema: OpenApiSchema = {
      allOf: [
        { $ref: '#/components/schemas/Base' },
        { type: 'object', properties: { size: { type: 'integer' } }, required: ['size'] },
      ],
    };
    expect(accepts(schema, { id: 'a', size: 1 }, { schemas })).toBe(true);
    expect(accepts(schema, { id: 'a' }, { schemas })).toBe(false);
    expect(accepts(schema, { size: 1 }, { schemas })).toBe(false);
  });

  it('accepts a value that matches one member of a oneOf', () => {
    const schema: OpenApiSchema = { oneOf: [{ type: 'string' }, { type: 'integer' }] };
    expect(accepts(schema, 'a')).toBe(true);
    expect(accepts(schema, 1)).toBe(true);
    expect(accepts(schema, true)).toBe(false);
  });

  it('throws for a $ref that the schemas do not hold', () => {
    expect(() =>
      openApiToZod({ $ref: '#/components/schemas/Missing' }, OPEN).safeParse({})
    ).toThrow('Unknown $ref: #/components/schemas/Missing');
  });

  it('throws for a $ref outside the components', () => {
    expect(() => openApiToZod({ $ref: 'other.json#/X' }, OPEN)).toThrow('Unsupported $ref');
  });
});

describe('camelCase', () => {
  it('renames as the Upsun SDK does', () => {
    expect(camelCase('size_of_volumes')).toBe('sizeOfVolumes');
    expect(camelCase('_links')).toBe('links');
    expect(camelCase('spans-ot')).toBe('spansOt');
    expect(camelCase('delete')).toBe('_delete');
    expect(camelCase('id')).toBe('id');
  });

  // The camelCase schemas must name each key as the SDK's FromJSON functions do.
  it('matches every key mapping of the Upsun SDK models', () => {
    const dir = 'node_modules/upsun-sdk-node/dist/model/';
    const mismatches = new Set<string>();
    for (const file of readdirSync(dir).filter(name => name.endsWith('.js'))) {
      for (const [, name, key] of readFileSync(dir + file, 'utf8').matchAll(
        /'([^']+)': json\['([^']+)'\]/g
      )) {
        if (camelCase(key) !== name) {
          mismatches.add(`${key} -> ${name}`);
        }
      }
    }
    // Keys of models that no camelCase tool returns: a status class map and a request filter.
    expect([...mismatches].sort()).toEqual([
      '1XX -> _1xX',
      '2XX -> _2xX',
      '3XX -> _3xX',
      '4XX -> _4xX',
      '5XX -> _5xX',
      '_transactions -> _transactionsFilter',
    ]);
  });
});
