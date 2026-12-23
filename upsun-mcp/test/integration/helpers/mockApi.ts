import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import type { CryptoKey, JWK, JWTPayload } from 'jose';
import { handleLogs, handleObservabilityRead, PROFILE_UUID } from './observability.js';
import { FIXTURE_BASIC_AUTH } from '../../shared/readTools.js';

/**
 * Seed data, shaped like real API responses. IDs have their real formats and lengths, so that
 * input validation is tested against them (AI-232).
 */
export const SEED = {
  userId: 'f8a2c1d0-3b4e-4f5a-9c6d-7e8f9a0b1c2d',
  organizationId: '01JQ4ZKXN8B2V5R7T9W3Y6H0MC',
  projectId: 'abcdefghij234',
  environmentName: 'main',
  /** An active environment that is not the default one. */
  childEnvironmentName: 'feature',
  activityId: 'bk3xq7n2mfp5a',
  // Real backup IDs are 26 characters.
  backupId: 'a1b2c3d4e5f6g7h8i9j0k1l2m3',
  // Real certificate IDs are 64-character hex digests.
  certificateId: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
  domainName: 'www.example.com',
  // The only API token that the token endpoint accepts.
  apiToken: 'mock-api-token-0123456789abcdef',
  subscriptionId: '1234567',
  sshKeyId: 12345,
  primaryRoute: 'https://main-bvxea6i-abcdefghij234.eu-5.platformsh.site/',
  activityLog: 'Building application "app"\nDeploying\n',
  blackfireIntegrationId: 'bfintegration234',
  blackfireServerUuid: 'c0ffee00-1111-4222-8333-444455556666',
  blackfireServerToken: 'mock-blackfire-server-token',
  /** The path of the route that the Blackfire profile tools profile; the probe answers there. */
  blackfireTargetPath: '/blackfire-target',
} as const;

/** The signature that the Blackfire agent API mock returns. */
export const BLACKFIRE_SIGNATURE = {
  uuid: PROFILE_UUID,
  signature: 'bW9jay1zaWduYXR1cmU',
  query_string: `expires=1793000120&userId=${SEED.userId}&agentIds=mock-agent&profileSlot=${PROFILE_UUID}`,
  options: { aggreg_samples: 1, timespan_threshold_ratio: 0.1 },
  _links: { profile: { href: `https://blackfire.io/api/v1/profiles/${PROFILE_UUID}` } },
  expires: 1793000120,
} as const;

const API_TIME = '2026-11-01T10:00:00.000000+00:00';

// The project API sends a HAL block on each resource.
const halLinks = (path: string): object => ({
  self: { href: `https://api.example.com/projects/${SEED.projectId}${path}` },
});

/** A recorded API request, for assertions on what the server sent. */
export interface ApiRequest {
  method: string;
  path: string;
  /** The query string, with its leading "?". */
  query: string;
  authorization?: string;
  headers: IncomingHttpHeaders;
  /** The parsed JSON body, if any. */
  body?: unknown;
  /** The X-Blackfire-Query header, if any. */
  blackfireQuery?: string;
}

/** A response with a status other than 200. */
class Reply {
  constructor(
    readonly status: number,
    readonly body?: unknown
  ) {}
}

/** Returns the response body (200), a Reply, or a falsy value (404). */
type Handler = (match: RegExpMatchArray, query: URLSearchParams) => unknown;

// The project API's generic views: actions and updates answer 200 "OK", creations 201
// "created", deletions 200 "deleted", with the activities they start.
const activities = (status: string, code: number): Reply =>
  new Reply(code, { status, code, _embedded: { activities: [activity()] } });
const accepted = (): Reply => activities('OK', 200);
const created = (): Reply => activities('created', 201);
const deleted = (): Reply => activities('deleted', 200);
const noContent = (): Reply => new Reply(204);

/**
 * An HTTP mock of the Upsun API and of the Auth server's JWKS. It signs ES256 tokens with a key
 * that only its JWKS publishes, so the server under test runs its real verifier.
 */
export class MockApi {
  readonly requests: ApiRequest[] = [];
  /** Access tokens issued by the api_token grant, in order. */
  readonly issuedTokens: string[] = [];
  private readonly revokedTokens = new Set<string>();
  /** Delay of the Blackfire signature reply. */
  signatureDelayMs = 0;
  /** Paths that answer with this status instead of their usual reply. */
  readonly faults = new Map<string, number>();
  /** Paths that answer 200 with this text instead of their usual reply. */
  readonly rawReplies = new Map<string, string>();
  private server?: Server;
  private privateKey?: CryptoKey;
  private jwk?: JWK;
  url = '';

  async start(): Promise<void> {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    this.privateKey = privateKey;
    this.jwk = { ...(await exportJWK(publicKey)), kid: 'mock-key', alg: 'ES256', use: 'sig' };
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject).listen(0, '127.0.0.1', resolve);
    });
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise(resolve => this.server?.close(resolve));
  }

  /** The issuer that the server must trust: this mock's URL. */
  get issuer(): string {
    return this.url;
  }

  /** Signs an access token like Upsun Auth's; claims override the defaults. */
  sign(audience: string, claims: JWTPayload = {}): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      iss: this.issuer,
      aud: audience,
      sub: SEED.userId,
      cid: 'mcp-client',
      scp: ['offline_access'],
      iat: now,
      exp: now + 300,
      ...claims,
    })
      .setProtectedHeader({ alg: 'ES256', kid: this.jwk!.kid })
      .sign(this.privateKey!);
  }

  private routes(): [string, RegExp, Handler][] {
    const p = `/projects/(${SEED.projectId})`;
    const e = `${p}/environments/(${SEED.environmentName})`;
    const child = `${p}/environments/(${SEED.childEnvironmentName})`;
    return [
      ['GET', /^\/\.well-known\/jwks\.json$/, () => ({ keys: [this.jwk] })],
      ['GET', /^\/users\/me$/, () => user()],
      ['GET', /^\/users\/([^/]+)\/organizations$/, () => ({ items: [organization()], _links: {} })],
      ['GET', /^\/organizations\/([^/]+)$/, m => m[1] === SEED.organizationId && organization()],
      [
        'GET',
        /^\/organizations\/([^/]+)\/projects$/,
        m => m[1] === SEED.organizationId && { items: [orgProject()], _links: {} },
      ],
      ['GET', new RegExp(`^${p}$`), () => project()],
      ['GET', new RegExp(`^${p}/environments$`), () => [environment()]],
      ['GET', new RegExp(`^${e}$`), () => environment()],
      ['GET', new RegExp(`^${child}$`), () => childEnvironment()],
      ['GET', new RegExp(`^${e}/deployments/current$`), () => deployment(this.url)],
      [
        'GET',
        new RegExp(`^${p}/integrations$`),
        () => [{ id: SEED.blackfireIntegrationId, type: 'blackfire' }],
      ],
      [
        'GET',
        new RegExp(`^${p}/integrations/([^/]+)$`),
        m => m[2] === SEED.blackfireIntegrationId && blackfireIntegration(),
      ],
      ['GET', new RegExp(`^${p}/activities$`), (_m, query) => activityList(query)],
      ['GET', new RegExp(`^${e}/activities$`), (_m, query) => activityList(query)],
      ['GET', new RegExp(`^${p}/activities/([^/]+)$`), m => m[2] === SEED.activityId && activity()],
      ['GET', new RegExp(`^${e}/backups$`), () => [backup()]],
      ['GET', new RegExp(`^${e}/backups/([^/]+)$`), m => m[3] === SEED.backupId && backup()],
      ['GET', new RegExp(`^${p}/certificates$`), () => [certificate()]],
      [
        'GET',
        new RegExp(`^${p}/certificates/([^/]+)$`),
        m => m[2] === SEED.certificateId && certificate(),
      ],
      ['GET', new RegExp(`^${p}/domains$`), () => [domain()]],
      ['GET', new RegExp(`^${p}/domains/([^/]+)$`), m => m[2] === SEED.domainName && domain()],

      // Write endpoints.
      ['POST', /^\/organizations$/, () => new Reply(201, organization())],
      ['DELETE', /^\/organizations\/([^/]+)$/, m => m[1] === SEED.organizationId && noContent()],
      [
        'POST',
        /^\/organizations\/([^/]+)\/subscriptions$/,
        m => m[1] === SEED.organizationId && new Reply(201, subscription('requested')),
      ],
      [
        'GET',
        /^\/organizations\/([^/]+)\/subscriptions\/([^/]+)$/,
        m => m[2] === SEED.subscriptionId && subscription('active'),
      ],
      [
        'DELETE',
        /^\/organizations\/([^/]+)\/subscriptions\/([^/]+)$/,
        m => m[2] === SEED.subscriptionId && noContent(),
      ],
      ...['activate', 'merge', 'pause', 'redeploy', 'resume', 'backup'].map(
        action => ['POST', new RegExp(`^${e}/${action}$`), accepted] as [string, RegExp, Handler]
      ),
      // The real API lets a project admin deactivate the default environment too.
      ['POST', new RegExp(`^(?:${e}|${child})/deactivate$`), accepted],
      ['DELETE', new RegExp(`^${e}$`), deleted],
      ['DELETE', new RegExp(`^${e}/backups/([^/]+)$`), m => m[3] === SEED.backupId && deleted()],
      [
        'POST',
        new RegExp(`^${e}/backups/([^/]+)/restore$`),
        m => m[3] === SEED.backupId && this.restore(),
      ],
      ['POST', new RegExp(`^${p}/certificates$`), created],
      [
        'DELETE',
        new RegExp(`^${p}/certificates/([^/]+)$`),
        m => m[2] === SEED.certificateId && deleted(),
      ],
      ['POST', new RegExp(`^${p}/domains$`), created],
      ['PATCH', new RegExp(`^${p}/domains/([^/]+)$`), m => m[2] === SEED.domainName && accepted()],
      ['DELETE', new RegExp(`^${p}/domains/([^/]+)$`), m => m[2] === SEED.domainName && deleted()],
      [
        'POST',
        new RegExp(`^${p}/activities/([^/]+)/cancel$`),
        m => m[2] === SEED.activityId && accepted(),
      ],
      [
        'POST',
        /^\/users\/([^/]+)\/ssh-keys$/,
        m => m[1] === SEED.userId && new Reply(201, sshKey()),
      ],
      [
        'DELETE',
        /^\/users\/([^/]+)\/ssh-keys\/([^/]+)$/,
        m => m[1] === SEED.userId && m[2] === String(SEED.sshKeyId) && noContent(),
      ],
    ];
  }

  /** Makes the API refuse an issued access token, as if it expired or was revoked. */
  revoke(token: string): void {
    this.revokedTokens.add(token);
  }

  /**
   * The Auth token endpoint, for the api_token grant only. Like Upsun Auth, it needs the
   * `platform-api-user` client in Basic auth, and answers 401 to an unknown API token.
   * It issues no refresh token.
   */
  private token(res: ServerResponse, form: URLSearchParams, authorization?: string): void {
    if (authorization !== `Basic ${btoa('platform-api-user:')}`) {
      return send(res, 401, { error: 'invalid_client' });
    }
    if (form.get('grant_type') !== 'api_token') {
      return send(res, 400, { error: 'unsupported_grant_type' });
    }
    if (form.get('api_token') !== SEED.apiToken) {
      return send(res, 401, {
        error: 'request_unauthorized',
        error_description: 'The request could not be authorized.',
      });
    }
    const accessToken = `api-access-token-${this.issuedTokens.length + 1}`;
    this.issuedTokens.push(accessToken);
    send(res, 200, {
      access_token: accessToken,
      token_type: 'bearer',
      expires_in: 900,
      scope: '',
    });
  }

  /**
   * Validates the restore input like the project API: unknown keys get 400, and a null
   * environment_name or branch_from gets 500 (the server runs its branch name validator on None).
   */
  private restore(): Reply {
    const body = (this.requests.at(-1)?.body ?? {}) as Record<string, unknown>;
    const known = [
      'environment_name',
      'branch_from',
      'restore_code',
      'restore_resources',
      'resources',
    ];
    const unknown = Object.keys(body).find(key => !known.includes(key));
    if (unknown) {
      return new Reply(400, {
        status: 'error',
        code: 400,
        title: 'Bad Request',
        message: 'Unrecognized keys in mapping',
        detail: { error: `Unknown key "${unknown}"` },
      });
    }
    if (body.environment_name === null || body.branch_from === null) {
      return new Reply(500, {
        status: 'error',
        code: 500,
        title: 'Internal Server Error',
        message: 'TypeError',
      });
    }
    return accepted();
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = new URL(req.url ?? '/', this.url).pathname;
    const method = req.method ?? 'GET';
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
    }
    const blackfireQuery = req.headers['x-blackfire-query'];
    this.requests.push({
      method,
      path,
      query: new URL(req.url ?? '/', this.url).search,
      authorization: req.headers.authorization,
      headers: req.headers,
      body: !raw
        ? undefined
        : req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')
          ? Object.fromEntries(new URLSearchParams(raw))
          : parseJson(raw),
      ...(typeof blackfireQuery === 'string' && { blackfireQuery }),
    });

    if (method === 'POST' && path === '/oauth2/token') {
      return this.token(res, new URLSearchParams(raw), req.headers.authorization);
    }

    // The Blackfire agent API takes the server credentials in Basic auth.
    if (method === 'POST' && path === '/agent-api/v1/signatures') {
      const basic = btoa(`${SEED.blackfireServerUuid}:${SEED.blackfireServerToken}`);
      if (req.headers.authorization !== `Basic ${basic}`) {
        return send(res, 401, { error: 'invalid credentials' });
      }
      await new Promise(resolve => setTimeout(resolve, this.signatureDelayMs));
      return send(res, 201, { signatures: [BLACKFIRE_SIGNATURE] });
    }

    // A route of the environment with a Blackfire probe: no auth, answers X-Blackfire-Response.
    if (path === SEED.blackfireTargetPath) {
      res.writeHead(200, {
        'content-type': 'text/html',
        'x-blackfire-response': 'continue=false&first_sample=true&agent_uuid=mock-agent',
      });
      res.end('<html></html>');
      return;
    }

    const bearer = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    if (path !== '/.well-known/jwks.json' && (!bearer || this.revokedTokens.has(bearer))) {
      res.setHeader('www-authenticate', 'Bearer error="invalid_token"');
      return send(res, 401, { error: 'invalid_token' });
    }

    const fault = this.faults.get(path);
    if (fault) {
      return send(res, fault, { status: 'error', code: fault, title: 'Mock fault', message: '' });
    }
    const rawReply = this.rawReplies.get(path);
    if (rawReply !== undefined) {
      res.writeHead(200, { 'content-type': 'application/json' }).end(rawReply);
      return;
    }

    const logs = path.match(
      new RegExp(
        `^/projects/(${SEED.projectId})/environments/(${SEED.environmentName})/observability/logs/(overview|query)$`
      )
    );
    if (method === 'GET' && logs) {
      const params = new URL(req.url ?? '/', this.url).searchParams;
      const { status, body } = handleLogs(
        logs[3] as 'overview' | 'query',
        params,
        logs[1],
        logs[2]
      );
      res.writeHead(status, {
        'content-type': status === 200 ? 'application/json' : 'application/problem+json',
      });
      res.end(JSON.stringify(body));
      return;
    }

    const observability = path.match(
      new RegExp(
        `^/projects/${SEED.projectId}/environments/${SEED.environmentName}(/(?:observability|continuous-profiling).*)$`
      )
    );
    if (method === 'GET' && observability) {
      const result = handleObservabilityRead(
        observability[1],
        new URL(req.url ?? '/', this.url).searchParams
      );
      if (!result) {
        return notFound(res);
      }
      res.writeHead(result.status, { 'content-type': result.contentType });
      res.end(result.body);
      return;
    }

    // The log endpoint streams JSON lines and ends with a seal record.
    const log = path.match(new RegExp(`^/projects/${SEED.projectId}/activities/([^/]+)/log$`));
    if (method === 'GET' && log?.[1] === SEED.activityId) {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      SEED.activityLog
        .split(/(?<=\n)/)
        .forEach((message, i) => res.write(JSON.stringify({ _id: i, data: { message } }) + '\n'));
      res.end(JSON.stringify({ _id: 99, seal: true }) + '\n');
      return;
    }

    for (const [routeMethod, pattern, handler] of this.routes()) {
      const match = path.match(pattern);
      if (method === routeMethod && match) {
        const body = handler(match, new URL(req.url ?? '/', this.url).searchParams);
        if (!body) {
          return notFound(res);
        }
        return body instanceof Reply ? send(res, body.status, body.body) : send(res, 200, body);
      }
    }
    notFound(res);
  }
}

/** The parsed JSON body, or the raw text when it is not JSON (as a request to a route can be). */
function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  if (body === undefined) {
    res.writeHead(status).end();
    return;
  }
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function notFound(res: ServerResponse): void {
  send(res, 404, {
    status: 'error',
    code: 404,
    message: 'Not Found',
    detail: {},
    title: 'Not Found',
  });
}

function user(): object {
  return {
    id: SEED.userId,
    username: 'mock-user',
    email: 'mock-user@example.com',
    first_name: 'Mock',
    last_name: 'User',
    created_at: API_TIME,
    updated_at: API_TIME,
  };
}

function organization(): object {
  return {
    id: SEED.organizationId,
    type: 'flexible',
    owner_id: SEED.userId,
    name: 'mock-org',
    label: 'Mock organization',
    country: 'FR',
    capabilities: ['mock_capability'],
    vendor: 'upsun',
    status: 'active',
    created_at: API_TIME,
    updated_at: API_TIME,
  };
}

function orgProject(): object {
  return {
    id: SEED.projectId,
    organization_id: SEED.organizationId,
    subscription_id: SEED.subscriptionId,
    vendor: 'upsun',
    region: 'eu-5.platform.sh',
    title: 'Mock project',
    type: 'flexible',
    plan: 'upsun/flexible',
    status: 'active',
    created_at: API_TIME,
    updated_at: API_TIME,
  };
}

function subscription(status: string): object {
  return {
    id: SEED.subscriptionId,
    status,
    owner: SEED.userId,
    vendor: 'upsun',
    plan: 'upsun/flexible',
    // The API can set the project ID after the creation.
    project_id: status === 'active' ? SEED.projectId : null,
    project_title: 'New project',
    project_region: 'eu-5.platform.sh',
    created_at: API_TIME,
    updated_at: API_TIME,
  };
}

function sshKey(): object {
  return {
    key_id: SEED.sshKeyId,
    uid: SEED.userId,
    fingerprint: 'SHA256:mock',
    title: 'mock-key',
    value: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMock mock@example.com',
    changed: API_TIME,
  };
}

function project(): object {
  return {
    _links: halLinks(''),
    id: SEED.projectId,
    title: 'Mock project',
    region: 'eu-5.platform.sh',
    organization: SEED.organizationId,
    owner: SEED.userId,
    default_branch: SEED.environmentName,
    subscription: {
      license_uri: `https://accounts.example.com/api/v1/licenses/${SEED.subscriptionId}`,
      plan: 'upsun/flexible',
      environments: 3,
      storage: 5120,
      included_users: 1,
      subscription_management_uri: '',
      restricted: false,
      suspended: false,
      user_licenses: 1,
    },
    status: { code: 'provisioned', message: 'ok' },
    created_at: API_TIME,
    updated_at: API_TIME,
  };
}

// As the API sends it: the password in clear text on the environment and the deployment.
const httpAccess = (password: string): object => ({
  is_enabled: true,
  addresses: [],
  basic_auth: { [FIXTURE_BASIC_AUTH.user]: password },
});
// The deployed routes hold a SHA-512 crypt hash of the password.
const ROUTE_HTTP_ACCESS = httpAccess('$6$mcpe2esalt$cryptHashOfThePassword');

function environment(): object {
  return {
    _links: halLinks(`/environments/${SEED.environmentName}`),
    id: SEED.environmentName,
    name: SEED.environmentName,
    machine_name: 'main-bvxea6i',
    title: 'Main',
    type: 'production',
    status: 'active',
    parent: null,
    default_domain: null,
    is_main: true,
    has_code: true,
    resources_overrides: {},
    head_commit: '0123456789abcdef0123456789abcdef01234567',
    http_access: httpAccess(FIXTURE_BASIC_AUTH.password),
    created_at: API_TIME,
    updated_at: API_TIME,
  };
}

function childEnvironment(): object {
  return {
    ...environment(),
    _links: halLinks(`/environments/${SEED.childEnvironmentName}`),
    id: SEED.childEnvironmentName,
    name: SEED.childEnvironmentName,
    machine_name: 'feature-abc1234',
    title: 'Feature',
    type: 'development',
    parent: SEED.environmentName,
    is_main: false,
  };
}

/** The Blackfire integration of the project, without base_url (as for a non-admin token). */
function blackfireIntegration(): object {
  return {
    id: SEED.blackfireIntegrationId,
    type: 'blackfire',
    role: '',
    supported_runtimes: ['php', 'python'],
    environments_credentials: {
      [SEED.environmentName]: {
        server_uuid: SEED.blackfireServerUuid,
        server_token: SEED.blackfireServerToken,
      },
    },
    continuous_profiling: true,
    created_at: API_TIME,
    updated_at: API_TIME,
  };
}

/** The current deployment; `mockUrl` is the mock's own URL, a route that the profile tools reach. */
function deployment(mockUrl: string): object {
  return {
    id: 'current',
    cluster_name: 'abcdefghij234-main-bvxea6i',
    head_commit: '0123456789abcdef0123456789abcdef01234567',
    deployment_target: 'local',
    enable_smtp: true,
    restrict_robots: true,
    http_access: httpAccess(FIXTURE_BASIC_AUTH.password),
    variables: [],
    access: [],
    tasks: {
      migrate: {
        name: 'migrate',
        type: 'nodejs:22',
        variables: { env: { MOCK_TASK_VARIABLE: 'mock-task-value' } },
        access: { ssh: 'contributor' },
      },
    },
    container_profiles: {},
    project_info: { name: SEED.projectId, settings: {} },
    environment_info: { name: SEED.environmentName, is_main: true, is_production: true },
    services: {},
    webapps: {},
    workers: {},
    routes: {
      [SEED.primaryRoute]: {
        primary: true,
        id: null,
        production_url: 'https://www.example.com/',
        attributes: {},
        type: 'upstream',
        tls: {},
        upstream: 'app:http',
        original_url: 'https://{default}/',
        cache: { enabled: true, default_ttl: 0, cookies: ['*'], headers: ['Accept'] },
        ssi: { enabled: false },
        http_access: ROUTE_HTTP_ACCESS,
      },
      [SEED.primaryRoute.replace('https://', 'https://www.')]: {
        primary: false,
        id: null,
        production_url: 'https://www.www.example.com/',
        attributes: {},
        type: 'redirect',
        tls: {},
        to: SEED.primaryRoute,
        original_url: 'https://www.{default}/',
        redirects: { expires: '-1s', paths: {} },
        http_access: ROUTE_HTTP_ACCESS,
      },
      [`${mockUrl}/`]: {
        primary: false,
        id: 'blackfire-target',
        production_url: `${mockUrl}/`,
        attributes: {},
        type: 'upstream',
        tls: {},
        upstream: 'app:http',
        original_url: 'http://{default}/',
        cache: { enabled: false, default_ttl: 0, cookies: ['*'], headers: ['Accept'] },
        ssi: { enabled: false },
      },
    },
    created_at: API_TIME,
    updated_at: API_TIME,
  };
}

function activity(): object {
  return {
    _links: halLinks(`/activities/${SEED.activityId}`),
    id: SEED.activityId,
    type: 'environment.push',
    state: 'complete',
    result: 'success',
    project: SEED.projectId,
    environments: [SEED.environmentName],
    description: '<user>Mock User</user> pushed to <environment>Main</environment>',
    text: 'Mock User pushed to Main',
    completion_percent: 100,
    parameters: {},
    failure_reason: null,
    cancelled_at: null,
    expires_at: null,
    timings: {},
    log: '',
    payload: {},
    commands: [],
    created_at: API_TIME,
    updated_at: API_TIME,
    started_at: API_TIME,
    completed_at: API_TIME,
  };
}

// As the API sends it: the payload environment has no http_access, and deployment is an ID.
function httpAccessActivity(): object {
  return {
    ...activity(),
    id: 'hk7xq2n4mfp6b',
    type: 'environment.update.http_access',
    description:
      '<user>Mock User</user> updated the HTTP access of <environment>Main</environment>',
    text: 'Mock User updated the HTTP access of Main',
    payload: {
      environment: { id: SEED.environmentName, name: SEED.environmentName, status: 'active' },
      deployment: '8872fb50e47e4e840de15dd20fbb0c6185eca937',
    },
  };
}

function activityList(query: URLSearchParams): object[] {
  const types = query.getAll('type');
  const all = [activity(), httpAccessActivity()] as { type: string }[];
  return types.length ? all.filter(a => types.includes(a.type)) : all;
}

function backup(): object {
  return {
    _links: halLinks(`/environments/${SEED.environmentName}/backups/${SEED.backupId}`),
    id: SEED.backupId,
    status: 'CREATED',
    expires_at: '2026-12-01T10:00:00.000000+00:00',
    index: 1,
    commit_id: '0123456789abcdef0123456789abcdef01234567',
    environment: SEED.environmentName,
    safe: true,
    restorable: true,
    automated: false,
    size_of_volumes: 1024,
    size_used: 512,
    created_at: API_TIME,
    updated_at: API_TIME,
  };
}

function certificate(): object {
  return {
    _links: halLinks(`/certificates/${SEED.certificateId}`),
    id: SEED.certificateId,
    certificate: '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n',
    chain: [],
    is_provisioned: true,
    is_invalid: false,
    is_root: false,
    domains: [SEED.domainName],
    auth_type: [],
    issuer: [{ oid: '2.5.4.3', alias: 'commonName', value: 'R3' }],
    expires_at: '2027-02-01T10:00:00.000000+00:00',
    created_at: API_TIME,
    updated_at: API_TIME,
  };
}

function domain(): object {
  return {
    _links: halLinks(`/domains/${SEED.domainName}`),
    id: SEED.domainName,
    type: 'production',
    project: SEED.projectId,
    name: SEED.domainName,
    registered_name: 'example.com',
    attributes: {},
    is_default: true,
    created_at: API_TIME,
    updated_at: API_TIME,
  };
}
