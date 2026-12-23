/**
 * Builds zod schemas from the OpenAPI 3.0 schemas of the Upsun spec, for the shadow output check.
 */

import { z } from 'zod';
import { HAL_KEYS } from './lean.js';

/** The subset of an OpenAPI 3.0 schema object that the Upsun spec uses. */
export interface OpenApiSchema {
  $ref?: string;
  type?: string;
  format?: string;
  nullable?: boolean;
  enum?: unknown[];
  properties?: Record<string, OpenApiSchema>;
  required?: string[];
  additionalProperties?: boolean | OpenApiSchema;
  items?: OpenApiSchema;
  allOf?: OpenApiSchema[];
  oneOf?: OpenApiSchema[];
  anyOf?: OpenApiSchema[];
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
}

export interface ConvertOptions {
  /** The spec's `components.schemas`, to resolve `$ref`. */
  schemas: Record<string, OpenApiSchema>;
  /** `camel` renames the declared properties as the Upsun SDK's `FromJSON` functions do. Map keys stay. */
  casing: 'snake' | 'camel';
  /** `strict` refuses unknown keys, to find drift; `open` accepts them. */
  mode: 'open' | 'strict';
}

const REF_PREFIX = '#/components/schemas/';

// The Upsun SDK prefixes these JSON keys with `_`, as they are reserved words.
const SDK_RESERVED_KEYS = new Set(['configuration', 'delete', 'in', 'private']);

/** Renames a JSON key as the Upsun SDK's `FromJSON` functions do. */
export function camelCase(key: string): string {
  if (SDK_RESERVED_KEYS.has(key)) {
    return `_${key}`;
  }
  const name = key
    .replace(/^_+/, '')
    .replace(/[-_./]([a-zA-Z0-9])/g, (_, letter: string) => letter.toUpperCase());
  return name.charAt(0).toLowerCase() + name.slice(1);
}

/**
 * Converts a spec schema to zod. It follows the spec's types, required keys, nullability, enums,
 * patterns and bounds. Of the string formats, it checks only `date-time`. It ignores
 * `additionalProperties: false`, as the API also sends HAL keys; the HAL keys are never required.
 */
export function openApiToZod(schema: OpenApiSchema, options: ConvertOptions): z.ZodType {
  return new Converter(options).convert(schema);
}

class Converter {
  private readonly refs = new Map<string, z.ZodType>();

  constructor(private readonly options: ConvertOptions) {}

  convert(schema: OpenApiSchema): z.ZodType {
    const type = this.base(schema);
    return schema.nullable ? type.nullable() : type;
  }

  private base(schema: OpenApiSchema): z.ZodType {
    if (schema.$ref) {
      return this.ref(schema.$ref);
    }
    if (schema.allOf) {
      // The spec wraps a single $ref in an allOf to make it nullable.
      if (schema.allOf.length === 1) {
        return this.base(schema.allOf[0]);
      }
      return this.object(mergeAllOf(schema.allOf, this.options.schemas));
    }
    const variants = schema.oneOf ?? schema.anyOf;
    if (variants) {
      const members = variants.map(variant => this.convert(variant));
      return members.length === 1 ? members[0] : z.union(members as [z.ZodType, z.ZodType]);
    }
    if (schema.enum) {
      return enumOf(schema.enum);
    }
    switch (schema.type) {
      case 'string':
        return string(schema);
      case 'integer':
        return bounded(z.int(), schema);
      case 'number':
        return bounded(z.number(), schema);
      case 'boolean':
        return z.boolean();
      case 'array':
        return z.array(schema.items ? this.convert(schema.items) : z.unknown());
      case 'object':
        return this.object(schema);
      case undefined:
        return schema.properties ? this.object(schema) : z.unknown();
      default:
        throw new Error(`Unsupported OpenAPI type: ${schema.type}`);
    }
  }

  private ref(ref: string): z.ZodType {
    if (!ref.startsWith(REF_PREFIX)) {
      throw new Error(`Unsupported $ref: ${ref}`);
    }
    const name = ref.slice(REF_PREFIX.length);
    const known = this.refs.get(name);
    if (known) {
      return known;
    }
    const target = this.options.schemas[name];
    if (!target) {
      throw new Error(`Unknown $ref: ${ref}`);
    }
    // z.lazy lets a recursive schema refer to itself.
    let built: z.ZodType | undefined;
    const lazy = z.lazy(() => {
      built ??= this.convert(target);
      return built;
    });
    this.refs.set(name, lazy);
    return lazy;
  }

  private object(schema: OpenApiSchema): z.ZodType {
    const { properties, additionalProperties } = schema;
    const extra =
      typeof additionalProperties === 'object' ? this.convert(additionalProperties) : undefined;
    if (!properties) {
      // A map or a free-form object: the SDK keeps its keys as the API sends them.
      return z.record(z.string(), extra ?? z.unknown());
    }
    const required = new Set(schema.required ?? []);
    const shape: Record<string, z.ZodType> = {};
    for (const [key, property] of Object.entries(properties)) {
      const type = this.convert(property);
      const name = this.options.casing === 'camel' ? camelCase(key) : key;
      shape[name] = required.has(key) && !HAL_KEYS.has(key) ? type : type.optional();
    }
    if (extra) {
      return z.object(shape).catchall(extra);
    }
    return this.options.mode === 'strict' ? z.strictObject(shape) : z.looseObject(shape);
  }
}

function enumOf(values: unknown[]): z.ZodType {
  const literals = values.filter(value => value !== null) as z.core.util.Literal[];
  if (literals.length === 0) {
    return z.null();
  }
  const type = z.literal(literals);
  return literals.length < values.length ? type.nullable() : type;
}

function string(schema: OpenApiSchema): z.ZodType {
  if (schema.format === 'date-time') {
    return z.iso.datetime({ offset: true });
  }
  let type = z.string();
  if (schema.pattern !== undefined) {
    type = type.regex(new RegExp(schema.pattern));
  }
  if (schema.minLength !== undefined) {
    type = type.min(schema.minLength);
  }
  if (schema.maxLength !== undefined) {
    type = type.max(schema.maxLength);
  }
  return type;
}

function bounded(type: z.ZodNumber, schema: OpenApiSchema): z.ZodNumber {
  let out = type;
  if (schema.minimum !== undefined) {
    out = out.min(schema.minimum);
  }
  if (schema.maximum !== undefined) {
    out = out.max(schema.maximum);
  }
  return out;
}

/** Merges the members of an `allOf` of objects into one object schema. */
function mergeAllOf(
  members: OpenApiSchema[],
  schemas: Record<string, OpenApiSchema>
): OpenApiSchema {
  const merged: OpenApiSchema = { type: 'object', properties: {}, required: [] };
  for (const member of members) {
    const resolved = member.$ref ? schemas[member.$ref.slice(REF_PREFIX.length)] : member;
    if (!resolved) {
      throw new Error(`Unknown $ref: ${member.$ref}`);
    }
    const flat = resolved.allOf ? mergeAllOf(resolved.allOf, schemas) : resolved;
    if (flat.type !== undefined && flat.type !== 'object') {
      throw new Error(`Unsupported allOf member of type ${flat.type}`);
    }
    Object.assign(merged.properties as object, flat.properties);
    merged.required = [...(merged.required ?? []), ...(flat.required ?? [])];
    if (typeof flat.additionalProperties === 'object') {
      merged.additionalProperties = flat.additionalProperties;
    }
  }
  return merged;
}
