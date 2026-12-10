import { describe, it, expect } from '@jest/globals';
import { requestContext } from '../../src/core/requestContext.js';

describe('requestContext', () => {
  it('should return undefined outside a run scope', () => {
    expect(requestContext.getStore()).toBeUndefined();
  });

  it('should provide the store inside a run scope', async () => {
    const upstream401 = new Response(null, { status: 401 });
    await requestContext.run({ upstream401 }, async () => {
      const store = requestContext.getStore();
      expect(store).toBeDefined();
      expect(store!.upstream401).toBe(upstream401);
    });
  });

  it('should return undefined after the run scope completes', async () => {
    await requestContext.run({}, async () => {});
    expect(requestContext.getStore()).toBeUndefined();
  });
});
