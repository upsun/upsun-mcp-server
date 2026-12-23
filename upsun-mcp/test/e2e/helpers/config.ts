const TARGETS = {
  staging: {
    serverUrl: 'https://mcp.upsun.plat.farm',
    authUrl: 'https://auth.upsun.plat.farm',
    cli: 'upsunstg',
  },
  production: {
    serverUrl: 'https://mcp.upsun.com',
    authUrl: 'https://auth.upsun.com',
    cli: 'upsun',
  },
} as const;

type TargetName = keyof typeof TARGETS;

export interface E2eConfig {
  target: TargetName;
  serverUrl: string;
  mcpUrl: string;
  authUrl: string;
  cli: string;
  projectId: string;
  environmentName: string;
  /** Skips the log, Observability and profiling tools: their endpoints fail on staging. */
  skipObservability: boolean;
  /** Fails a case whose output violates the tool's output schema. */
  checkOutputSchemas: boolean;
  /** Runs the create-project test, which creates and deletes a real project. */
  createProject: boolean;
}

/** Fails unless staging Auth issued the token. A server accepts only the tokens of its own Auth. */
export function requireStagingToken(token: string): void {
  let iss: unknown;
  try {
    ({ iss } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()));
  } catch {
    // The caught error is not passed on: it quotes a part of the token.
    throw new Error('The access token is not a JWT.');
  }
  if (iss !== TARGETS.staging.authUrl) {
    throw new Error(`This test writes to staging only, but the issuer of the token is ${iss}.`);
  }
}

function flag(name: string): boolean {
  const value = process.env[name];
  if (value === undefined || value === '') {
    return false;
  }
  if (value !== '1') {
    throw new Error(`${name} must be 1 or unset, not "${value}".`);
  }
  return true;
}

function required(name: string, hint: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set. ${hint}`);
  }
  return value;
}

export function loadConfig(): E2eConfig {
  const target = (process.env.MCP_E2E_TARGET || 'staging') as TargetName;
  if (!Object.hasOwn(TARGETS, target)) {
    throw new Error(`MCP_E2E_TARGET must be one of: ${Object.keys(TARGETS).join(', ')}`);
  }
  const createProject = flag('MCP_E2E_CREATE_PROJECT');
  if (createProject && target !== 'staging') {
    throw new Error('MCP_E2E_CREATE_PROJECT creates a real project: use it on staging only.');
  }
  const defaults = TARGETS[target];
  const serverUrl = (process.env.MCP_E2E_URL || defaults.serverUrl).replace(/\/+$/, '');

  return {
    target,
    serverUrl,
    mcpUrl: `${serverUrl}/mcp`,
    authUrl: process.env.MCP_E2E_AUTH_URL || defaults.authUrl,
    cli: process.env.MCP_E2E_CLI || defaults.cli,
    projectId: required(
      'MCP_E2E_PROJECT',
      'Set it to a fixture project ID; `npm run test:e2e:setup` creates one.'
    ),
    environmentName: process.env.MCP_E2E_ENVIRONMENT || 'main',
    skipObservability: flag('MCP_E2E_SKIP_OBSERVABILITY'),
    checkOutputSchemas: flag('MCP_E2E_CHECK_OUTPUT_SCHEMAS'),
    createProject,
  };
}
