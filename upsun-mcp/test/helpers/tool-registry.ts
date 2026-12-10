import { jest } from '@jest/globals';
import { Configuration } from 'upsun-sdk-node';
import { McpAdapter } from '../../src/core/adapter.js';

export const BASE_PATH = 'https://api.example.test';

type FetchMock = jest.Mock<(input: string, init?: RequestInit) => Promise<Response>>;

/** The tools that a register function adds, with a fetch mock behind the SDK. */
export interface ToolRegistry {
  callbacks: Record<string, (input: Record<string, unknown>) => Promise<any>>;
  configs: Record<string, any>;
  fetchMock: FetchMock;
  respondWith: (body: unknown, status?: number) => void;
  requestedUrl: () => URL;
}

export function registerTools(
  register: (adapter: McpAdapter) => void,
  extraClient: (apiConfig: Configuration) => Record<string, unknown> = () => ({})
): ToolRegistry {
  const callbacks: ToolRegistry['callbacks'] = {};
  const configs: ToolRegistry['configs'] = {};
  const fetchMock = jest.fn() as FetchMock;
  const apiConfig = new Configuration({ basePath: BASE_PATH, fetchApi: fetchMock as any });
  const adapter = {
    client: { apiConfig, ...extraClient(apiConfig) },
    server: {
      registerTool: jest.fn((name: string, config: any, callback: any) => {
        configs[name] = config;
        callbacks[name] = callback;
      }),
    },
    isMode: () => true,
  } as unknown as McpAdapter;

  register(adapter);

  return {
    callbacks,
    configs,
    fetchMock,
    respondWith: (body, status = 200) =>
      fetchMock.mockResolvedValue(
        new Response(typeof body === 'string' ? body : JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        })
      ),
    requestedUrl: () => new URL(fetchMock.mock.calls[0][0]),
  };
}

export function parsedText(result: any): any {
  return JSON.parse(result.content[0].text);
}
