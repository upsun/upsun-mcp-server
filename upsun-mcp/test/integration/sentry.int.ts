import { useHarness } from './helpers/harness.js';
import { SEED } from './helpers/mockApi.js';
import { SentrySink } from './helpers/sentrySink.js';

const sink = new SentrySink();
// Registered before the harness, so the sink listens when the server starts.
beforeAll(() => sink.start());
afterAll(() => sink.stop());

const h = useHarness({}, () => ({ SENTRY_DSN: sink.dsn }));

const projectPath = `/projects/${SEED.projectId}`;
const environmentsPath = `${projectPath}/environments`;

afterEach(() => {
  h.api.faults.clear();
  sink.envelopes.length = 0;
});

describe('Sentry error reports', () => {
  it('sends one event for an upstream 500 in a tool, tagged with the tool, without the token', async () => {
    h.api.faults.set(projectPath, 500);
    await h.session.callError('info-project', { project_id: SEED.projectId });

    const [event] = await sink.waitForEvents(1);
    expect(event.tags).toMatchObject({ tool: 'info-project' });
    expect(event.environment).toBe('development');
    expect(sink.envelopes.join('\n')).not.toContain(h.token);
  });

  // The 404 call comes first: if it sent an event, the sink would get it before the 500 event.
  it('sends no event for an upstream 404', async () => {
    h.api.faults.set(projectPath, 404);
    await h.session.callError('info-project', { project_id: SEED.projectId });
    h.api.faults.set(environmentsPath, 500);
    await h.session.callError('list-environment', { project_id: SEED.projectId });

    await sink.waitForEvents(1);
    // Wait for a late event of the 404 call.
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(sink.events.map(event => event.tags?.tool)).toEqual(['list-environment']);
  });
});
