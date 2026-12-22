import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

const ENTRYPOINT = join(dirname(fileURLToPath(import.meta.url)), '../../../build/index.js');

/** The built server (`build/index.js`), run as a child process. */
export class ServerProcess {
  private output = '';
  private stdout = '';
  /** The exit code, once the process ended and all its output arrived. */
  private readonly closed: Promise<number | null>;
  private readonly exited: Promise<unknown>;

  private constructor(
    private readonly child: ChildProcess,
    readonly url: string
  ) {
    this.closed = new Promise(resolve => child.once('close', resolve));
    this.exited = new Promise(resolve => child.once('exit', resolve));
    for (const stream of [child.stdout, child.stderr]) {
      stream?.on('data', chunk => {
        this.output += chunk;
        if (stream === child.stdout) {
          this.stdout += chunk;
        }
        // MCP_INTEGRATION_LOG_LEVEL shows the server's logs.
        if (process.env.MCP_INTEGRATION_LOG_LEVEL) {
          process.stderr.write(chunk);
        }
      });
    }
  }

  /** The URL that the token audience must name. */
  get mcpUrl(): string {
    return `${this.url}/mcp`;
  }

  /**
   * Starts the server with the Upsun API, Auth and Blackfire URLs pointing at a mock, and waits
   * for /health.
   */
  static async start(mockUrl: string, env: Record<string, string> = {}): Promise<ServerProcess> {
    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    const child = spawn(process.execPath, [ENTRYPOINT], {
      env: {
        PATH: process.env.PATH,
        // Set by c8, to collect the server's coverage.
        ...(process.env.NODE_V8_COVERAGE && { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE }),
        NODE_ENV: 'test',
        SKIP_DOTENV_LOAD: 'true',
        PORT: String(port),
        LOG_LEVEL: process.env.MCP_INTEGRATION_LOG_LEVEL ?? 'WARN',
        API_URL: mockUrl,
        OAUTH_URL: mockUrl,
        OAUTH_BASE_URL: `${url}/`,
        // The mock serves the Blackfire signature endpoint, and a route on http://127.0.0.1.
        BLACKFIRE_URL: mockUrl,
        BLACKFIRE_PROFILE_ALLOW_INSECURE_TARGETS: 'true',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const server = new ServerProcess(child, url);
    await server.waitForHealth();
    return server;
  }

  /** The lines that the server wrote to stdout so far. */
  get stdoutLines(): string[] {
    return this.stdout.split('\n').filter(line => line !== '');
  }

  /** Closes the reading end of the server's stdout, as when the log collector stops first. */
  closeStdout(): void {
    this.child.stdout?.destroy();
  }

  /** Stops reading the server's stdout but keeps it open, as when the log collector stalls. */
  pauseStdout(): void {
    this.child.stdout?.pause();
  }

  resumeStdout(): void {
    this.child.stdout?.resume();
  }

  /** Waits for a line of the server's log that contains the text, and returns the line. */
  async logLine(text: string, timeoutMs = 5_000): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      // The last item is a line that the server has not finished.
      const lines = stripVTControlCharacters(this.output).split('\n').slice(0, -1);
      const line = lines.find(l => l.includes(text));
      if (line !== undefined) {
        return line;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`No log line with "${text}" after ${timeoutMs} ms:\n${this.output}`);
  }

  /** Sends SIGTERM and returns the exit code, or null when the server had to be killed after 8 s. */
  async stop(): Promise<number | null> {
    this.child.kill('SIGTERM');
    const killTimer = setTimeout(() => this.child.kill('SIGKILL'), 8_000);
    try {
      await this.exited;
      // A paused stdout never closes.
      this.resumeStdout();
      return await this.closed;
    } finally {
      clearTimeout(killTimer);
    }
  }

  private async waitForHealth(timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.child.exitCode !== null) {
        throw new Error(`Server exited with code ${this.child.exitCode}:\n${this.output}`);
      }
      try {
        if ((await fetch(`${this.url}/health`)).ok) {
          return;
        }
      } catch {
        // Not listening yet.
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    await this.stop();
    throw new Error(`Server not healthy after ${timeoutMs} ms:\n${this.output}`);
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });
}
