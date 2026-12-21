import { describe, expect, it } from '@jest/globals';
import type { McpSession } from '../shared/mcp.js';
import { caseGap, type Fixture } from '../shared/readTools.js';
import type { E2eConfig } from './helpers/config.js';
import { resolveFixture } from './helpers/fixture.js';

const config = { projectId: 'proj', environmentName: 'main' } as E2eConfig;

/** The result of each tool for a project that has none of the values. */
const EMPTY: Record<string, unknown> = {
  'info-project': {},
  'list-route': {},
  'get-environment-observability': { services: [] },
  'get-environment-transactions': { transactions: { data: [] } },
  'list-environment-profiles': { profiles: [] },
  'list-continuous-profiling-apps': { applications: {} },
};

/** A session whose tools answer from `results`, then EMPTY, then []; the `failing` tools throw. */
function fakeSession(results: Record<string, unknown>, failing: string[]): McpSession {
  return {
    callJson: async (tool: string) => {
      if (failing.includes(tool)) {
        throw new Error(`${tool} failed`);
      }
      return { ...EMPTY, ...results }[tool] ?? [];
    },
  } as unknown as McpSession;
}

const resolve = (results: Record<string, unknown>, failing: string[] = []): Promise<Fixture> =>
  resolveFixture(fakeSession(results, failing), config);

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

  it('leaves a value unset for an empty list', async () => {
    const fixture = await resolve({});
    expect(fixture.backupId).toBeUndefined();
    expect(fixture.certificateId).toBeUndefined();
    expect(fixture.domainName).toBeUndefined();
    expect(fixture.invalid).toEqual({});
  });

  // A failed call must not read as an empty project, or its optional cases would be skipped.
  it('records the values of a failed tool as invalid', async () => {
    const fixture = await resolve({}, ['list-certificate', 'get-environment-observability']);
    expect(fixture.invalid).toEqual({
      certificateId: 'list-certificate failed',
      service: 'get-environment-observability failed',
    });
  });

  // The Blackfire target is the primary route, so a failed route read must fail its case, not skip it.
  it('records the Blackfire target as invalid when the routes call failed', async () => {
    const fixture = await resolve({}, ['list-route']);
    expect(fixture.invalid).toEqual({
      primaryRoute: 'list-route failed',
      blackfireTarget: 'list-route failed',
    });
  });

  it('uses the primary route as the Blackfire target', async () => {
    const fixture = await resolve({
      'list-route': {
        'https://a.example/': { primary: false },
        'https://b.example/': { primary: true },
      },
    });
    expect(fixture).toMatchObject({
      primaryRoute: 'https://b.example/',
      blackfireTarget: 'https://b.example/',
    });
  });

  // list-environment-profiles needs a transaction, so it is not called when the transactions fail.
  it('records the profile as invalid when the transactions call failed', async () => {
    const fixture = await resolve({}, ['get-environment-transactions']);
    expect(fixture.invalid).toEqual({
      transaction: 'get-environment-transactions failed',
      profileUuid: 'no transaction to list the profiles of: get-environment-transactions failed',
    });
  });

  it('reads the Observability values', async () => {
    const fixture = await resolve({
      'get-environment-observability': { services: ['app'] },
      'get-environment-transactions': { transactions: { data: [{ transaction: 'GET /' }] } },
      'list-environment-profiles': { profiles: [{ uuid: 'profile-1' }] },
      'list-continuous-profiling-apps': { applications: { app: {} } },
    });
    expect(fixture).toMatchObject({
      service: 'app',
      transaction: 'GET /',
      profileUuid: 'profile-1',
      profilingApp: 'app',
      invalid: {},
    });
  });

  // A changed output shape must fail its cases, not read as a fixture with no traffic.
  it('records an Observability result of another shape as invalid', async () => {
    const fixture = await resolve({
      'get-environment-observability': {},
      'get-environment-transactions': { transactions: [{ transaction: 'GET /' }] },
      'list-continuous-profiling-apps': { applications: [] },
    });
    expect(fixture.invalid).toEqual({
      service: 'the result holds no list',
      transaction: 'the result holds no list',
      profileUuid: 'no transaction to list the profiles of: the result holds no list',
      profilingApp: 'the result holds no map',
    });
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
    expect(fixture.invalid).toEqual({ certificateId: 'the result holds no list' });
  });
});

describe('caseGap', () => {
  const base: Fixture = { projectId: 'proj', environmentName: 'main' };

  it('runs a case whose value is present', () => {
    expect(caseGap({ needs: 'backupId' }, { ...base, backupId: 'backup-1' })).toBeUndefined();
  });

  it('fails a case when the fixture has no backup', () => {
    expect(caseGap({ needs: 'backupId' }, base)).toEqual({
      action: 'fail',
      reason: expect.stringContaining('the fixture has no backupId'),
    });
  });

  it('skips a case when an optional value is missing', () => {
    expect(caseGap({ needs: 'domainName' }, base)).toEqual({
      action: 'skip',
      reason: 'the fixture has no domainName',
    });
  });

  // On staging the Observability calls fail, so their values are invalid; the skip flag must win.
  it('skips an Observability case with the skip flag, even when its value is invalid', () => {
    const fixture = { ...base, invalid: { transaction: 'get-environment-transactions failed' } };
    expect(
      caseGap({ needs: 'transaction', observability: true }, fixture, {
        skipObservability: 'MCP_E2E_SKIP_OBSERVABILITY=1',
      })
    ).toEqual({ action: 'skip', reason: 'MCP_E2E_SKIP_OBSERVABILITY=1' });
  });

  it('fails an Observability case whose value is invalid without the skip flag', () => {
    const fixture = { ...base, invalid: { transaction: 'get-environment-transactions failed' } };
    expect(caseGap({ needs: 'transaction', observability: true }, fixture)).toEqual({
      action: 'fail',
      reason: 'get-environment-transactions failed',
    });
  });

  // An optional value read from a malformed list fails: only an empty list may skip.
  it('fails a case whose optional value came from a malformed list', () => {
    const fixture = { ...base, invalid: { domainName: 'the first item of the list has no name' } };
    expect(caseGap({ needs: 'domainName' }, fixture)).toEqual({
      action: 'fail',
      reason: 'the first item of the list has no name',
    });
  });
});
