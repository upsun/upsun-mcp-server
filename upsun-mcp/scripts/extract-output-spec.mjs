#!/usr/bin/env node
// Extracts the response schemas of some operations of the Upsun OpenAPI spec, and the
// component schemas that they reference, into src/core/outputSpec.json.
//
// Usage: node scripts/extract-output-spec.mjs <spec.json> ["GET /path" ...]
// With no operation, it refreshes the operations that outputSpec.json already holds.
// Spec: https://docs.upsun.com/api/openapispec-upsun.json

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const OUT = fileURLToPath(new URL('../src/core/outputSpec.json', import.meta.url));
const REF_PREFIX = '#/components/schemas/';

const [specPath, ...added] = process.argv.slice(2);
if (!specPath) {
  console.error('Usage: node scripts/extract-output-spec.mjs <spec.json> ["GET /path" ...]');
  process.exit(2);
}

const spec = JSON.parse(readFileSync(specPath, 'utf8'));
const previous = existsSync(OUT)
  ? Object.keys(JSON.parse(readFileSync(OUT, 'utf8')).operations)
  : [];
const keys = [...new Set([...previous, ...added])].sort();

const operations = {};
for (const key of keys) {
  const [method, path] = key.split(' ');
  const operation = spec.paths[path]?.[method.toLowerCase()];
  if (!operation) {
    throw new Error(`The spec has no operation ${key}`);
  }
  // Many operations of the spec declare their success response as `default`.
  const response =
    operation.responses['200'] ?? operation.responses['201'] ?? operation.responses.default;
  const schema = response?.content?.['application/json']?.schema;
  if (!schema) {
    throw new Error(`The operation ${key} has no JSON response schema`);
  }
  operations[key] = schema;
}

const schemas = {};
const pending = [operations];
while (pending.length > 0) {
  const node = pending.pop();
  if (Array.isArray(node)) {
    pending.push(...node);
  } else if (node && typeof node === 'object') {
    if (typeof node.$ref === 'string') {
      if (!node.$ref.startsWith(REF_PREFIX)) {
        throw new Error(`Unsupported $ref: ${node.$ref}`);
      }
      const name = node.$ref.slice(REF_PREFIX.length);
      if (!(name in schemas)) {
        schemas[name] = spec.components.schemas[name];
        if (!schemas[name]) {
          throw new Error(`Unknown $ref: ${node.$ref}`);
        }
        pending.push(schemas[name]);
      }
    }
    pending.push(...Object.values(node));
  }
}

// Only the keywords that the output check reads: titles, descriptions and examples stay out.
const KEYWORDS = new Set([
  '$ref',
  'type',
  'format',
  'nullable',
  'enum',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'allOf',
  'oneOf',
  'anyOf',
  'pattern',
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
]);

function prune(schema) {
  if (typeof schema !== 'object' || schema === null) {
    return schema;
  }
  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (!KEYWORDS.has(key)) {
      continue;
    }
    if (key === 'properties') {
      out.properties = Object.fromEntries(
        Object.entries(value).map(([name, sub]) => [name, prune(sub)])
      );
    } else if (key === 'items' || key === 'additionalProperties') {
      out[key] = prune(value);
    } else if (key === 'allOf' || key === 'oneOf' || key === 'anyOf') {
      out[key] = value.map(prune);
    } else {
      out[key] = value;
    }
  }
  return out;
}

const pruned = entries => Object.fromEntries(entries.map(([key, value]) => [key, prune(value)]));
const sorted = pruned(Object.entries(schemas).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(
  OUT,
  `${JSON.stringify({ operations: pruned(Object.entries(operations)), schemas: sorted }, null, 2)}\n`
);
console.log(`Wrote ${keys.length} operations and ${Object.keys(sorted).length} schemas to ${OUT}`);
