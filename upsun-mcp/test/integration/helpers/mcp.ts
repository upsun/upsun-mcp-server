import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
} from '@modelcontextprotocol/client';

/** An MCP client session over Streamable HTTP, with a bearer token or other auth headers. */
export class McpSession {
  private constructor(private readonly client: Client) {}

  static async open(
    mcpUrl: string,
    token: string | undefined,
    headers: Record<string, string> = {}
  ): Promise<McpSession> {
    const client = new Client({ name: 'upsun-mcp-integration', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: { headers: { ...headers, ...(token && { Authorization: `Bearer ${token}` }) } },
    });
    await client.connect(transport);
    return new McpSession(client);
  }

  async close(): Promise<void> {
    await this.client.close();
  }

  async toolNames(): Promise<string[]> {
    const names: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.client.listTools(cursor ? { cursor } : undefined);
      names.push(...page.tools.map(tool => tool.name));
      cursor = page.nextCursor;
    } while (cursor);
    return names;
  }

  async rawCall(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    return (await this.client.callTool({ name, arguments: args })) as CallToolResult;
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

function resultText(result: CallToolResult): string {
  return result.content
    .map(block => (block.type === 'text' ? block.text : `[${block.type}]`))
    .join('\n');
}
