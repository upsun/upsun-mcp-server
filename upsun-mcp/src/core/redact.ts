/** Replaces each basic auth password; the user names stay, so the agent sees that auth is on. */
export const REDACTED = '[redacted]';

/** Tells the agent, in a tool description, that the passwords are redacted. */
export const BASIC_AUTH_NOTE = `Basic auth passwords show as "${REDACTED}"; the user names stay.`;

// The API sends environment passwords in clear text and route passwords as crypt hashes.
const BASIC_AUTH_KEYS = new Set(['basicAuth', 'basic_auth']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Return a JSON copy of a tool result with the value of each basic auth user replaced by
 * {@link REDACTED}, at any depth. The input is not mutated.
 */
export function redactBasicAuth(data: unknown): unknown {
  if (data === undefined) {
    return data;
  }
  return JSON.parse(JSON.stringify(data), (key: string, value: unknown) =>
    BASIC_AUTH_KEYS.has(key) && isPlainObject(value)
      ? Object.fromEntries(Object.keys(value).map(user => [user, REDACTED]))
      : value
  );
}
