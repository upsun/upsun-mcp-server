/**
 * @fileoverview Shared input schemas and helpers for the Observability tools.
 */

import { z } from 'zod';

type EnumLike = Readonly<Record<string, string | number>>;

const DATE_TIME_ERROR =
  'Expected an RFC 3339 date-time with an offset, for example 2026-12-15T09:27:03Z.';
const isoDateTime = z.iso.datetime({ offset: true });

/** An RFC 3339 date-time with an offset. */
function rfc3339(): z.ZodString {
  // RFC 3339 allows a lowercase "t" and "z", but the zod check and its published pattern take only
  // uppercase: check an uppercase copy, and publish only the JSON Schema "date-time" format.
  return z
    .string({ error: DATE_TIME_ERROR })
    .overwrite(value => value.toUpperCase())
    .refine(value => isoDateTime.safeParse(value).success, { error: DATE_TIME_ERROR })
    .meta({ format: 'date-time' });
}

/** An RFC 3339 date-time with an offset, kept as a string. */
export function dateTimeString(description: string): z.ZodString {
  return rfc3339().describe(description);
}

/** An RFC 3339 date-time with an offset, converted to the Unix seconds that the API takes. */
export function dateTime(
  description: string
): z.ZodPipe<z.ZodString, z.ZodTransform<number, string>> {
  return rfc3339()
    .transform(value => Math.floor(Date.parse(value) / 1000))
    .describe(description);
}

/** Time range that the SDK method requires. */
export const requiredTimeRange = {
  from: dateTime(
    'Start of the time range, as an RFC 3339 date-time, for example 2026-12-15T09:27:03Z.'
  ),
  to: dateTime(
    'End of the time range, as an RFC 3339 date-time, for example 2026-12-15T09:27:03Z.'
  ),
};

/** Time range that the SDK method takes as optional. */
export const optionalTimeRange = {
  from: requiredTimeRange.from.optional(),
  to: requiredTimeRange.to.optional(),
};

/** A non-empty list filter of free strings. The SDK sends an empty list as a filter on "". */
export function stringList(description: string): z.ZodOptional<z.ZodArray<z.ZodString>> {
  return z.array(z.string()).min(1).optional().describe(description);
}

/** A non-empty list filter of SDK enum values. */
export function enumList<T extends EnumLike>(
  values: T,
  description: string
): z.ZodOptional<z.ZodArray<z.ZodEnum<T>>> {
  return z.array(z.enum(values)).min(1).optional().describe(description);
}

/**
 * The optional `<name>_mode` of a list filter. All tools take the strings "1" and "-1", and this
 * converts them to the `*ModeEnum` value of the SDK method, which is a number on some methods.
 */
export function filterMode<T extends EnumLike>(
  values: T,
  name: string
): z.ZodOptional<
  z.ZodPipe<z.ZodEnum<{ '1': '1'; '-1': '-1' }>, z.ZodTransform<T[keyof T], '1' | '-1'>>
> {
  const sdkValue = (mode: '1' | '-1'): T[keyof T] => {
    const value = Object.values(values).find(v => String(v) === mode);
    if (value === undefined) {
      throw new Error(`The SDK mode enum of ${name} has no value ${mode}.`);
    }
    return value as T[keyof T];
  };
  return z
    .enum(['1', '-1'])
    .transform(sdkValue)
    .optional()
    .describe(`With ${name}: "1" includes only the listed values, "-1" excludes them.`);
}

const NOT_SDK_PARAMS = new Set(['project_id', 'environment_name', 'full', 'view', 'kind']);

/**
 * Converts the snake_case tool arguments to the camelCase request fields of the SDK.
 * The tool arguments are the API query parameter names, so this is a plain rename.
 */
export function toSdkParams(input: Record<string, unknown>): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined && !NOT_SDK_PARAMS.has(key)) {
      params[key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase())] = value;
    }
  }
  return params;
}

/**
 * Adds a schema issue for each argument that the selected variant does not take.
 *
 * @param allowed - For each variant, the arguments that its SDK method takes, in addition to the
 * arguments that all variants share.
 */
export function rejectArgsOutsideVariant<K extends string>(
  key: string,
  allowed: Record<K, readonly string[]>
): (input: Record<string, unknown>, ctx: z.RefinementCtx) => void {
  const variantArgs = new Set(Object.values<readonly string[]>(allowed).flat());
  return (input, ctx) => {
    const variant = input[key] as K;
    for (const arg of variantArgs) {
      if (input[arg] !== undefined && !allowed[variant].includes(arg)) {
        ctx.addIssue({
          code: 'custom',
          path: [arg],
          message: `${arg} is not accepted with ${key} "${variant}".`,
        });
      }
    }
  };
}
