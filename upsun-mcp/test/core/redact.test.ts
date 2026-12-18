import { describe, expect, it } from '@jest/globals';
import { REDACTED, redactBasicAuth } from '../../src/core/redact.js';

describe('redactBasicAuth', () => {
  it('replaces each password of a camelCase basicAuth map and keeps the user names', () => {
    const environment = {
      name: 'main',
      httpAccess: { isEnabled: true, addresses: [], basicAuth: { alice: 'pw-a', bob: 'pw-b' } },
    };

    expect(redactBasicAuth(environment)).toEqual({
      name: 'main',
      httpAccess: { isEnabled: true, addresses: [], basicAuth: { alice: REDACTED, bob: REDACTED } },
    });
  });

  it('replaces the passwords of a snake_case basic_auth map in each item of a list', () => {
    const list = [
      { id: 'main', http_access: { basic_auth: { alice: 'pw-a' } } },
      { id: 'dev', http_access: { basic_auth: {} } },
    ];

    expect(redactBasicAuth(list)).toEqual([
      { id: 'main', http_access: { basic_auth: { alice: REDACTED } } },
      { id: 'dev', http_access: { basic_auth: {} } },
    ]);
  });

  it('replaces the hashes of the deployed routes', () => {
    const deployment = {
      httpAccess: { basicAuth: { alice: 'pw-a' } },
      routes: { 'https://example.com/': { httpAccess: { basicAuth: { alice: '$6$salt$hash' } } } },
    };

    expect(JSON.stringify(redactBasicAuth(deployment))).not.toMatch(/pw-a|\$6\$/);
  });

  it('does not mutate the input', () => {
    const environment = { httpAccess: { basicAuth: { alice: 'pw-a' } } };

    redactBasicAuth(environment);

    expect(environment.httpAccess.basicAuth.alice).toBe('pw-a');
  });

  // A null basicAuth (auth not set) is not a map of users: it stays null.
  it('keeps a basicAuth that is not a map', () => {
    expect(redactBasicAuth({ httpAccess: { basicAuth: null } })).toEqual({
      httpAccess: { basicAuth: null },
    });
  });

  it('returns null and undefined unchanged', () => {
    expect(redactBasicAuth(null)).toBeNull();
    expect(redactBasicAuth(undefined)).toBeUndefined();
  });
});
