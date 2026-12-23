import {
  Client,
  StreamableHTTPClientTransport,
  type AuthProvider,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/client';

/** An MCP client session over Streamable HTTP, with a bearer token, a token provider or other auth headers. */
export class McpSession {
  private constructor(private readonly client: Client) {}

  static async open(
    mcpUrl: string,
    /** With a provider, the client asks for a new token after a 401 and sends the request again. */
    auth: string | AuthProvider | undefined,
    headers: Record<string, string> = {},
    /** Speak protocol revision 2026-07-28 instead of the 2025 era. */
    modern = false
  ): Promise<McpSession> {
    const client = new Client(
      { name: 'upsun-mcp-test', version: '1.0.0' },
      modern ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : undefined
    );
    const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      ...(typeof auth === 'object' && { authProvider: auth }),
      requestInit: {
        headers: {
          ...headers,
          ...(typeof auth === 'string' && { Authorization: `Bearer ${auth}` }),
        },
      },
    });
    await client.connect(transport);
    return new McpSession(client);
  }

  async close(): Promise<void> {
    await this.client.close();
  }

  async tools(): Promise<Tool[]> {
    const tools: Tool[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.client.listTools(cursor ? { cursor } : undefined);
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    return tools;
  }

  async toolNames(): Promise<string[]> {
    return (await this.tools()).map(tool => tool.name);
  }

  async rawCall(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<CallToolResult> {
    return (await this.client.callTool({ name, arguments: args }, { signal })) as CallToolResult;
  }

  /** Calls a tool and returns its text; fails with the tool name and the error text on `isError`. */
  async callText(name: string, args: Record<string, unknown> = {}): Promise<string> {
    const result = await this.rawCall(name, args);
    const text = resultText(result);
    if (result.isError) {
      throw new Error(`${name} returned an error: ${text}`);
    }
    return text;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async callJson(name: string, args: Record<string, unknown> = {}): Promise<any> {
    const text = await this.callText(name, args);
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`${name} did not return JSON: ${text.slice(0, 200)}`);
    }
  }

  /** Calls a tool that must fail, and returns the error text. */
  async callError(name: string, args: Record<string, unknown>): Promise<string> {
    const result = await this.rawCall(name, args);
    if (!result.isError) {
      throw new Error(`${name} succeeded, but the call must fail`);
    }
    return resultText(result);
  }
}

/** Sends a bare `initialize` request, to check the HTTP status of an authorization header. */
export function postInitialize(
  mcpUrl: string,
  authorization?: string
): Promise<globalThis.Response> {
  return fetch(mcpUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(authorization ? { authorization } : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'upsun-mcp-test', version: '1.0.0' },
      },
    }),
  });
}

const base64url = (value: object): string =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

/** Bad bearer tokens made from a valid one; `undefined` means no Authorization header. */
export const DERIVED_BAD_TOKENS: [string, (token: string) => string | undefined][] = [
  ['no Authorization header', () => undefined],
  ['a token that is not a JWT', () => 'not-a-jwt'],
  [
    'an unsigned token (alg none)',
    token => `${base64url({ alg: 'none', typ: 'JWT' })}.${token.split('.')[1]}.`,
  ],
  [
    'a tampered signature',
    token => {
      const [header, payload, signature] = token.split('.');
      return `${header}.${payload}.${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
    },
  ],
];

/**
 * Request bodies that the HTTP layer refuses: name, body, content type, status and JSON-RPC code.
 * Malformed JSON is not here: on a deployed server, a proxy answers it before the application.
 */
export const REFUSED_BODIES: [string, string, string, number, number][] = [
  ['an unknown charset', '{}', 'application/json; charset=nope', 415, -32000],
  [
    'a body that is too large',
    JSON.stringify('x'.repeat(200 * 1024)),
    'application/json',
    413,
    -32000,
  ],
];

function resultText(result: CallToolResult): string {
  return result.content
    .map(block => (block.type === 'text' ? block.text : `[${block.type}]`))
    .join('\n');
}
