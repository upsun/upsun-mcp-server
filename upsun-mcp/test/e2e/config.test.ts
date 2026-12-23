import { requireStagingToken } from './helpers/config.js';

const token = (payload: string) => `e30.${Buffer.from(payload).toString('base64url')}.signature`;

describe('requireStagingToken', () => {
  it('accepts a token that staging Auth issued', () => {
    expect(() =>
      requireStagingToken(token('{"iss":"https://auth.upsun.plat.farm"}'))
    ).not.toThrow();
  });

  it('refuses a production token', () => {
    expect(() => requireStagingToken(token('{"iss":"https://auth.upsun.com"}'))).toThrow(
      'the issuer of the token is https://auth.upsun.com'
    );
  });

  it.each([
    ['a payload that is not JSON', token('secret-part')],
    ['no payload', 'opaque-secret'],
  ])('refuses a token with %s, and does not quote it', (_, malformed) => {
    expect(() => requireStagingToken(malformed)).toThrow(
      new Error('The access token is not a JWT.')
    );
  });
});
