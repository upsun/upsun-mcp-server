import { useHarness } from './helpers/harness.js';
import { SEED } from './helpers/mockApi.js';
import { SentrySink } from './helpers/sentrySink.js';

const sink = new SentrySink();
// Registered before the harness, so the sink listens when the server starts.
beforeAll(() => sink.start());
afterAll(() => sink.stop());

const h = useHarness({ 'enable-write': 'true' }, () => ({ SENTRY_DSN: sink.dsn }));

/** A valid value for each required string parameter that has no enum. */
const VALID: Record<string, string> = {
  project_id: SEED.projectId,
  environment_name: SEED.environmentName,
  activity_id: SEED.activityId,
  backup_id: SEED.backupId,
  certificate_id: SEED.certificateId,
  certificate: 'CERT',
  key: 'KEY',
  domain_name: SEED.domainName,
  organization_id: SEED.organizationId,
  organization_name: 'new-org',
  name: 'New',
  user_id: SEED.userId,
  ssh_key: 'ssh-ed25519 AAAA test',
  key_id: String(SEED.sshKeyId),
  app: 'app',
  uuid: SEED.blackfireServerUuid,
  url: SEED.primaryRoute,
  method: 'GET',
  from: '2026-12-01T10:00:00Z',
  to: '2026-12-01T11:00:00Z',
};

/** The parameters that the request path holds. */
const IN_PATH = [
  'project_id',
  'environment_name',
  'activity_id',
  'backup_id',
  'certificate_id',
  'domain_name',
  'organization_id',
  'user_id',
  'key_id',
  'uuid',
  'app',
  'service',
];

interface Property {
  type?: string;
  enum?: string[];
  default?: unknown;
}

describe('a parameter value that no request can use', () => {
  // Empty: required parameters, and parameters with a default value. "." and "..": path parameters.
  it('gives an error that names the parameter, with no API request and no Sentry event, in every tool', async () => {
    const wrong: string[] = [];
    let calls = 0;
    const check = async (
      tool: string,
      args: Record<string, unknown>,
      name: string,
      value: string
    ) => {
      calls++;
      const before = h.api.requests.length;
      const error = await h.session.callError(tool, { ...args, [name]: value }).catch(String);
      const sent = h.api.requests.slice(before).map(({ method, path }) => `${method} ${path}`);
      // The message of a schema error starts with the tool name, which can hold the parameter name.
      const named = new RegExp(`(: |, )${name}\\b`).test(error);
      if (!named || sent.length > 0) {
        wrong.push(`${tool} ${name}="${value}": ${error} [${sent.join(', ')}]`);
      }
    };

    for (const { name: tool, inputSchema } of await h.session.tools()) {
      const properties = (inputSchema.properties ?? {}) as Record<string, Property>;
      const required = inputSchema.required ?? [];
      const args = Object.fromEntries(
        required.map(name => {
          const { type, enum: values } = properties[name];
          return [name, values?.[0] ?? (type === 'boolean' ? true : VALID[name])];
        })
      );
      // A new required parameter needs a row in VALID.
      expect({ tool, missing: required.filter(name => args[name] === undefined) }).toEqual({
        tool,
        missing: [],
      });
      for (const [name, property] of Object.entries(properties)) {
        const needsValue = required.includes(name) || property.default !== undefined;
        if (needsValue && property.type === 'string' && !property.enum) {
          await check(tool, args, name, '');
        }
        // add-domain sends the domain name in the body.
        const inPath = IN_PATH.includes(name) && !(tool === 'add-domain' && name === 'domain_name');
        if (inPath) {
          // get-environment-resources takes a service only with this view.
          const pathArgs = name === 'service' ? { ...args, view: 'service' } : args;
          await check(tool, pathArgs, name, '.');
          await check(tool, pathArgs, name, '..');
        }
      }
    }

    expect(wrong).toEqual([]);
    expect(calls).toBeGreaterThan(300);

    // This event comes last: an event of a call above would reach the sink before it.
    h.api.faults.set(`/projects/${SEED.projectId}`, 500);
    await h.session.callError('info-project', { project_id: SEED.projectId });
    const events = await sink.settledEvents(1);
    expect(events.map(event => event.exception?.values?.at(-1)?.value)).toEqual([
      'HTTP 500 Internal Server Error',
    ]);
  });
});
