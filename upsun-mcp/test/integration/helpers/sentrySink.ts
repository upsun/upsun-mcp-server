import { createServer, type Server } from 'node:http';
import { gunzipSync } from 'node:zlib';

/** An error or message event that the server sent to the sink. */
export interface SentryEvent {
  level?: string;
  message?: string;
  fingerprint?: string[];
  environment?: string;
  release?: string;
  tags?: Record<string, string>;
  breadcrumbs?: unknown[];
  exception?: { values?: { type?: string; value?: string }[] };
}

/** A local Sentry ingest endpoint that records the envelopes it gets. */
export class SentrySink {
  /** The raw text of each envelope, to check that no secret leaves the server. */
  readonly envelopes: string[] = [];
  private server?: Server;
  private port = 0;

  /** The DSN that points the server's Sentry SDK at this sink. */
  get dsn(): string {
    return `http://public@127.0.0.1:${this.port}/1`;
  }

  /** The items of all envelopes, in order. */
  get items(): { type: string; payload: unknown }[] {
    return this.envelopes.flatMap(envelope => {
      // An envelope is a header line, then pairs of item header and payload lines.
      const lines = envelope.split('\n').filter(Boolean);
      const items: { type: string; payload: unknown }[] = [];
      for (let i = 1; i + 1 < lines.length; i += 2) {
        items.push({ type: JSON.parse(lines[i]).type, payload: JSON.parse(lines[i + 1]) });
      }
      return items;
    });
  }

  /** The error events of all envelopes, in order. */
  get events(): SentryEvent[] {
    return this.allEvents.filter(event => event.level !== 'warning');
  }

  /** The warning events (output schema violations) of all envelopes, in order. */
  get warnings(): SentryEvent[] {
    return this.allEvents.filter(event => event.level === 'warning');
  }

  private get allEvents(): SentryEvent[] {
    return this.items
      .filter(item => item.type === 'event')
      .map(item => item.payload as SentryEvent);
  }

  async start(): Promise<void> {
    this.server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      const body = Buffer.concat(chunks);
      const raw = req.headers['content-encoding'] === 'gzip' ? gunzipSync(body) : body;
      this.envelopes.push(raw.toString('utf8'));
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
    await new Promise<void>(resolve => this.server!.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.address() as { port: number }).port;
  }

  async stop(): Promise<void> {
    await new Promise(resolve => this.server?.close(resolve));
  }

  /** Waits until the sink has `count` events of the selected kind (errors by default). */
  async waitForEvents(
    count: number,
    timeoutMs = 10_000,
    select: () => SentryEvent[] = () => this.events
  ): Promise<SentryEvent[]> {
    const deadline = Date.now() + timeoutMs;
    while (select().length < count) {
      if (Date.now() > deadline) {
        throw new Error(`Sentry sink got ${select().length} events, expected ${count}`);
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return select();
  }

  /** Waits for `count` events, then a little more, so that a late or duplicate event is in the result. */
  async settledEvents(
    count: number,
    select: () => SentryEvent[] = () => this.events
  ): Promise<SentryEvent[]> {
    await this.waitForEvents(count, 10_000, select);
    await new Promise(resolve => setTimeout(resolve, 500));
    return select();
  }
}
