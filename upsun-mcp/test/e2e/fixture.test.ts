import { describe, expect, it } from '@jest/globals';
import type { McpSession } from '../shared/mcp.js';
import { fixtureGap, type Fixture } from '../shared/readTools.js';
import type { E2eConfig } from './helpers/config.js';
import { resolveFixture } from './helpers/fixture.js';

const config = { projectId: 'proj', environmentName: 'main' } as E2eConfig;

/** A session whose tools answer from `results`; a tool not in it fails, as a broken call does. */
function fakeSession(results: Record<string, unknown>): McpSession {
  return {
    callJson: async (tool: string) => {
      if (!(tool in results)) {
        throw new Error(`${tool} failed`);
      }
      return results[tool];
    },
  } as unknown as McpSession;
}

const resolve = (results: Record<string, unknown>): Promise<Fixture> =>
  resolveFixture(fakeSession(results), config);

describe('resolveFixture', () => {
  it('reads the first ID of each resource list', async () => {
    const fixture = await resolve({
      'list-backup': [{ id: 'backup-1' }, { id: 'backup-2' }],
      'list-certificate': [{ id: 'cert-1' }],
      'list-domain': [{ name: 'example.com' }],
    });
    expect(fixture).toMatchObject({
      backupId: 'backup-1',
      certificateId: 'cert-1',
      domainName: 'example.com',
      invalid: {},
    });
  });

  it('leaves a value unset for an empty list or a failed call', async () => {
    const fixture = await resolve({ 'list-backup': [], 'list-domain': [] });
    expect(fixture.backupId).toBeUndefined();
    expect(fixture.certificateId).toBeUndefined();
    expect(fixture.domainName).toBeUndefined();
    expect(fixture.invalid).toEqual({});
  });

  it('records a list whose first item has no ID as invalid', async () => {
    const fixture = await resolve({ 'list-backup': [{}], 'list-domain': [{ name: '' }] });
    expect(fixture.invalid).toEqual({
      backupId: 'the first item of the list has no id',
      domainName: 'the first item of the list has no name',
    });
  });

  it('records a result that is not a list as invalid', async () => {
    const fixture = await resolve({ 'list-certificate': { items: [] } });
    expect(fixture.invalid).toEqual({ certificateId: 'the list tool did not return a list' });
  });
});

describe('fixtureGap', () => {
  const base: Fixture = { projectId: 'proj', environmentName: 'main' };

  it('runs a case whose value is present', () => {
    expect(fixtureGap('backupId', { ...base, backupId: 'backup-1' })).toBeUndefined();
  });

  it('fails a case when the fixture has no backup', () => {
    expect(fixtureGap('backupId', base)).toEqual({
      action: 'fail',
      reason: expect.stringContaining('the fixture has no backupId'),
    });
  });

  it('skips a case when an optional value is missing', () => {
    expect(fixtureGap('domainName', base)).toEqual({
      action: 'skip',
      reason: 'the fixture has no domainName',
    });
  });

  // An optional value read from a malformed list fails: only an empty list may skip.
  it('fails a case whose optional value came from a malformed list', () => {
    const fixture = { ...base, invalid: { domainName: 'the first item of the list has no name' } };
    expect(fixtureGap('domainName', fixture)).toEqual({
      action: 'fail',
      reason: 'the first item of the list has no name',
    });
  });
});
