/**
 * Logging utility with Pino backend and configurable levels
 */

import pino from 'pino';
import { appConfig } from './config.js';
import { LogLevel } from './types.js';

// Re-export LogLevel for backward compatibility
export { LogLevel } from './types.js';

export interface Logger {
  debug(message: string, ...args: unknown[]): void;
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

// Configure logging level based on environment
export const getLogLevel = (): LogLevel => {
  const env = appConfig.nodeEnv;
  const logLevel = appConfig.logLevel;

  // DEBUG is 0, so a truthiness check would ignore it.
  if (logLevel !== undefined) {
    return logLevel;
  }

  // Default levels based on environment
  switch (env) {
    case 'production':
      return LogLevel.WARN;
    case 'test':
      return LogLevel.ERROR;
    default:
      return LogLevel.DEBUG; // development
  }
};

// Convert our LogLevel to Pino level
export const toPinoLevel = (level: LogLevel): pino.LevelWithSilent => {
  switch (level) {
    case LogLevel.DEBUG:
      return 'debug';
    case LogLevel.INFO:
      return 'info';
    case LogLevel.WARN:
      return 'warn';
    case LogLevel.ERROR:
      return 'error';
    case LogLevel.NONE:
      return 'silent';
    default:
      return 'info';
  }
};

// Bounds a chain of causes that loops.
const MAX_CAUSES = 5;

/** Keeps only these fields: an SDK error also carries the API request and response. */
function serializeError(error: Error, causesLeft = MAX_CAUSES): Record<string, unknown> {
  const { name, message, stack, cause } = error;
  return {
    type: name,
    message,
    stack,
    ...(cause instanceof Error &&
      causesLeft > 0 && { cause: serializeError(cause, causesLeft - 1) }),
  };
}

/** Production format: one JSON object per line. Upsun Logs reads `level` and `msg`. */
export const jsonOptions: pino.LoggerOptions = {
  // Upsun already adds the instance to each line.
  base: undefined,
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: { level: label => ({ level: label }) },
  serializers: {
    err: (err: Error) => serializeError(err),
    args: (args: unknown[]) => args.map(arg => (arg instanceof Error ? serializeError(arg) : arg)),
  },
};

const level = toPinoLevel(getLogLevel());

// Bounds the memory that the waiting lines use when the reader of stdout stalls.
const MAX_BUFFERED_BYTES = 1024 * 1024;

/** Asynchronous, so a stalled reader of stdout does not block the server. */
const stdout =
  appConfig.nodeEnv === 'production'
    ? pino.destination({
        sync: false,
        maxLength: MAX_BUFFERED_BYTES,
        // With the default of 0, flush() calls back before the write ends.
        minLength: 1,
      })
    : undefined;

// Create the base Pino logger instance
const basePinoLogger =
  stdout !== undefined
    ? pino({ ...jsonOptions, level }, stdout)
    : pino({
        level,
        // Development: Pretty formatted logs with the requested format
        transport: {
          target: 'pino-pretty',
          options: {
            colorize: true,
            translateTime: 'dd-mm-yy HH:MM:ss.l',
            ignore: 'pid,hostname,component,args',
            messageFormat: '[{component}]: {msg}',
          },
        },
      });

let droppedLines = 0;
stdout?.on('drop', () => droppedLines++);
stdout?.on('drain', () => {
  if (droppedLines > 0) {
    const count = droppedLines;
    droppedLines = 0;
    basePinoLogger.warn(`Dropped ${count} log lines: the reader of stdout was too slow`);
  }
});

/**
 * Writes the waiting log lines. Call it before `process.exit()`: the flush that pino runs at exit
 * never ends when the reader of stdout stalled or stopped.
 *
 * @param timeoutMs - Time after which the waiting lines are lost
 */
export async function flushLogs(timeoutMs: number = 1000): Promise<void> {
  if (stdout === undefined) return;
  await new Promise<void>(resolve => {
    const timer = setTimeout(() => {
      stdout.flushSync = (): void => {};
      resolve();
    }, timeoutMs);
    stdout.flush(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Puts the first Error in `err`, where pino-pretty also shows it. */
function toFields(args: unknown[]): { args?: unknown[]; err?: Error } {
  const err = args.find(arg => arg instanceof Error);
  const rest = args.filter(arg => arg !== err);
  return { ...(rest.length > 0 && { args: rest }), ...(err && { err }) };
}

class PinoLogger implements Logger {
  private level: LogLevel;
  private pinoLogger: pino.Logger;

  constructor(level: LogLevel = LogLevel.INFO, pinoInstance?: pino.Logger) {
    this.level = level;
    this.pinoLogger = pinoInstance || basePinoLogger;
  }

  setLevel(level: LogLevel): void {
    this.level = level;
    this.pinoLogger.level = toPinoLevel(level);
  }

  private getComponentName(): string {
    // Extract component from Pino bindings if available
    const bindings = (this.pinoLogger as { bindings?: { component?: string } }).bindings;
    return bindings?.component ? `[${bindings.component}]` : '';
  }

  debug(message: string, ...args: unknown[]): void {
    if (this.level <= LogLevel.DEBUG) {
      this.pinoLogger.debug(toFields(args), message);
    }
  }

  info(message: string, ...args: unknown[]): void {
    if (this.level <= LogLevel.INFO) {
      this.pinoLogger.info(toFields(args), message);
    }
  }

  warn(message: string, ...args: unknown[]): void {
    if (this.level <= LogLevel.WARN) {
      this.pinoLogger.warn(toFields(args), message);
    }
  }

  error(message: string, ...args: unknown[]): void {
    if (this.level <= LogLevel.ERROR) {
      this.pinoLogger.error(toFields(args), message);
    }
  }
}

// Export singleton logger instance
export const logger: Logger = new PinoLogger(getLogLevel());

// Export factory for creating loggers with custom prefixes
export const createLogger = (prefix: string): Logger => {
  const childLogger = basePinoLogger.child({ component: prefix });
  return new PinoLogger(getLogLevel(), childLogger);
};
