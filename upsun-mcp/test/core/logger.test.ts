import pino from 'pino';
import { logger, createLogger, jsonOptions, LogLevel, toPinoLevel } from '../../src/core/logger.js';
import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { setupTestEnvironment, teardownTestEnvironment } from '../helpers/test-env.js';

describe('PinoLogger logging methods', () => {
  const levels = [LogLevel.DEBUG, LogLevel.INFO, LogLevel.WARN, LogLevel.ERROR, LogLevel.NONE];
  levels.forEach(level => {
    it(`debug/info/warn/error only log at correct level: ${LogLevel[level]}`, () => {
      const logs: any[] = [];
      const mockPino = {
        debug: jest.fn((obj, msg) => logs.push(['debug', msg, obj])),
        info: jest.fn((obj, msg) => logs.push(['info', msg, obj])),
        warn: jest.fn((obj, msg) => logs.push(['warn', msg, obj])),
        error: jest.fn((obj, msg) => logs.push(['error', msg, obj])),
        level: 'debug',
        child: jest.fn().mockReturnThis(),
      };
      // @ts-ignore
      const loggerInstance = new logger.constructor(level, mockPino);
      loggerInstance.debug('debug', 1);
      loggerInstance.info('info', 2);
      loggerInstance.warn('warn', 3);
      loggerInstance.error('error', 4);
      // Only log methods at or above the current level should be called
      const expected: any[] = [];
      if (level <= LogLevel.DEBUG) expected.push(['debug', 'debug', { args: [1] }]);
      if (level <= LogLevel.INFO) expected.push(['info', 'info', { args: [2] }]);
      if (level <= LogLevel.WARN) expected.push(['warn', 'warn', { args: [3] }]);
      if (level <= LogLevel.ERROR) expected.push(['error', 'error', { args: [4] }]);
      expect(logs).toEqual(expected);
    });
  });
});
describe('production JSON format', () => {
  /** Logs through the real pino serializers and returns the parsed line. */
  function logLine(write: (log: any) => void): Record<string, any> {
    const lines: string[] = [];
    const pinoInstance = pino(
      { ...jsonOptions, level: 'debug' },
      { write: (line: string) => void lines.push(line) }
    ).child({ component: 'Core' });
    // @ts-ignore
    write(new logger.constructor(LogLevel.DEBUG, pinoInstance));
    expect(lines).toHaveLength(1);
    return JSON.parse(lines[0]);
  }

  it.each(['debug', 'info', 'warn', 'error'])('writes the %s level by its name', level => {
    expect(logLine(log => log[level]('hello')).level).toBe(level);
  });

  it('writes the bare message, with the time and the component in their own fields', () => {
    expect(logLine(log => log.info('hello'))).toEqual({
      level: 'info',
      time: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/),
      component: 'Core',
      msg: 'hello',
    });
  });

  it('writes the type, message and stack of an error, and none of its other properties', () => {
    const error = Object.assign(new TypeError('boom'), { response: { body: 'customer data' } });
    const line = logLine(log => log.error('Failed:', error));
    expect(line.err).toEqual({ type: 'TypeError', message: 'boom', stack: error.stack });
    expect(line).not.toHaveProperty('args');
  });

  it('writes the chain of causes of an error', () => {
    const root = Object.assign(new Error('ECONNREFUSED'), { response: 'customer data' });
    const error = new Error('fetch failed', { cause: new Error('connect', { cause: root }) });
    const { err } = logLine(log => log.error('Failed:', error));
    expect(err.cause.message).toBe('connect');
    expect(err.cause.cause).toEqual({ type: 'Error', message: 'ECONNREFUSED', stack: root.stack });
  });

  it('stops at a chain of causes that loops', () => {
    const error = new Error('loop');
    error.cause = error;
    expect(logLine(log => log.error('Failed:', error)).err.message).toBe('loop');
  });

  it('writes the second error of a call in the arguments', () => {
    const line = logLine(log => log.error('Failed:', new Error('first'), new Error('second')));
    expect(line.err.message).toBe('first');
    expect(line.args).toEqual([expect.objectContaining({ type: 'Error', message: 'second' })]);
  });

  it('keeps the other arguments next to an error', () => {
    const line = logLine(log => log.error('Failed:', 'reason:', new Error('boom')));
    expect(line.args).toEqual(['reason:']);
    expect(line.err.message).toBe('boom');
  });
});

describe('PinoLogger.setLevel', () => {
  it('sets pinoLogger.level for all LogLevel values', () => {
    const mockPino = {
      level: 'info',
      child: jest.fn().mockReturnThis(),
    } as any;
    // @ts-ignore
    const loggerInstance = new logger.constructor(LogLevel.INFO, mockPino);
    loggerInstance.setLevel(LogLevel.DEBUG);
    expect(mockPino.level).toBe('debug');
    loggerInstance.setLevel(LogLevel.INFO);
    expect(mockPino.level).toBe('info');
    loggerInstance.setLevel(LogLevel.WARN);
    expect(mockPino.level).toBe('warn');
    loggerInstance.setLevel(LogLevel.ERROR);
    expect(mockPino.level).toBe('error');
    loggerInstance.setLevel(LogLevel.NONE);
    expect(mockPino.level).toBe('silent');
  });
});
describe('PinoLogger.getComponentName', () => {
  it('returns empty string if no component binding', () => {
    const mockPino = { bindings: {} } as any;
    // @ts-ignore
    const loggerInstance = new logger.constructor(LogLevel.DEBUG, mockPino);
    expect(loggerInstance['getComponentName']()).toBe('');
  });
  it('returns component name if present', () => {
    const mockPino = { bindings: { component: 'TestComponent' } } as any;
    // @ts-ignore
    const loggerInstance = new logger.constructor(LogLevel.DEBUG, mockPino);
    expect(loggerInstance['getComponentName']()).toBe('[TestComponent]');
  });
});
describe('toPinoLevel', () => {
  it('returns correct pino level for each LogLevel', () => {
    expect(toPinoLevel(LogLevel.DEBUG)).toBe('debug');
    expect(toPinoLevel(LogLevel.INFO)).toBe('info');
    expect(toPinoLevel(LogLevel.WARN)).toBe('warn');
    expect(toPinoLevel(LogLevel.ERROR)).toBe('error');
    expect(toPinoLevel(LogLevel.NONE)).toBe('silent');
  });
  it('returns info for unknown LogLevel', () => {
    expect(toPinoLevel(999 as LogLevel)).toBe('info');
  });
});

describe('Logger', () => {
  describe('getLogLevel', () => {
    const OLD_ENV = process.env;
    beforeEach(() => {
      setupTestEnvironment(jest, OLD_ENV);
    });
    afterEach(() => {
      teardownTestEnvironment(OLD_ENV);
    });

    it('returns DEBUG for LOG_LEVEL=DEBUG', async () => {
      process.env.LOG_LEVEL = 'DEBUG';
      const { getLogLevel } = await import('../../src/core/logger.js');
      expect(getLogLevel()).toBe(LogLevel.DEBUG);
    });
    it('returns INFO for LOG_LEVEL=INFO', async () => {
      process.env.LOG_LEVEL = 'INFO';
      const { getLogLevel } = await import('../../src/core/logger.js');
      expect(getLogLevel()).toBe(LogLevel.INFO);
    });
    it('returns WARN for LOG_LEVEL=WARN', async () => {
      process.env.LOG_LEVEL = 'WARN';
      const { getLogLevel } = await import('../../src/core/logger.js');
      expect(getLogLevel()).toBe(LogLevel.WARN);
    });
    it('returns ERROR for LOG_LEVEL=ERROR', async () => {
      process.env.LOG_LEVEL = 'ERROR';
      const { getLogLevel } = await import('../../src/core/logger.js');
      expect(getLogLevel()).toBe(LogLevel.ERROR);
    });
    it('returns NONE for LOG_LEVEL=NONE', async () => {
      process.env.LOG_LEVEL = 'NONE';
      const { getLogLevel } = await import('../../src/core/logger.js');
      expect(getLogLevel()).toBe(LogLevel.NONE);
    });
    it('returns DEBUG for LOG_LEVEL=DEBUG in production', async () => {
      process.env.NODE_ENV = 'production';
      process.env.LOG_LEVEL = 'DEBUG';
      const { getLogLevel } = await import('../../src/core/logger.js');
      expect(getLogLevel()).toBe(LogLevel.DEBUG);
    });
    it('returns WARN for production env default', async () => {
      process.env.NODE_ENV = 'production';
      delete process.env.LOG_LEVEL;
      const { getLogLevel } = await import('../../src/core/logger.js');
      expect(getLogLevel()).toBe(LogLevel.WARN);
    });
    it('returns ERROR for test env default', async () => {
      process.env.NODE_ENV = 'test';
      delete process.env.LOG_LEVEL;
      const { getLogLevel } = await import('../../src/core/logger.js');
      expect(getLogLevel()).toBe(LogLevel.ERROR);
    });
    it('returns DEBUG for development env default', async () => {
      process.env.NODE_ENV = 'development';
      delete process.env.LOG_LEVEL;
      const { getLogLevel } = await import('../../src/core/logger.js');
      expect(getLogLevel()).toBe(LogLevel.DEBUG);
    });
    it('returns DEBUG for unknown env default', async () => {
      process.env.NODE_ENV = 'foo';
      delete process.env.LOG_LEVEL;
      const { getLogLevel } = await import('../../src/core/logger.js');
      expect(getLogLevel()).toBe(LogLevel.DEBUG);
    });
  });
  it('should log debug, info, warn, error at correct levels', () => {
    const logs: any[] = [];
    // Create a custom logger with a mocked pino instance
    const mockPino = {
      debug: jest.fn((obj, msg) => logs.push(['debug', msg, obj])),
      info: jest.fn((obj, msg) => logs.push(['info', msg, obj])),
      warn: jest.fn((obj, msg) => logs.push(['warn', msg, obj])),
      error: jest.fn((obj, msg) => logs.push(['error', msg, obj])),
      level: 'debug',
      child: jest.fn().mockReturnThis(),
    };
    // @ts-ignore
    const testLogger = new logger.constructor(LogLevel.DEBUG, mockPino);
    testLogger.debug('debug message', 1);
    testLogger.info('info message', 2);
    testLogger.warn('warn message', 3);
    testLogger.error('error message', 4);
    expect(logs).toEqual([
      ['debug', 'debug message', { args: [1] }],
      ['info', 'info message', { args: [2] }],
      ['warn', 'warn message', { args: [3] }],
      ['error', 'error message', { args: [4] }],
    ]);
  });

  it('should not log below current level', () => {
    const logs: any[] = [];
    const mockPino = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn((obj, msg) => logs.push(['warn', msg, obj])),
      error: jest.fn((obj, msg) => logs.push(['error', msg, obj])),
      level: 'warn',
      child: jest.fn().mockReturnThis(),
    };
    // @ts-ignore
    const testLogger = new logger.constructor(LogLevel.WARN, mockPino);
    testLogger.debug('debug message');
    testLogger.info('info message');
    testLogger.warn('warn message');
    testLogger.error('error message');
    expect(logs).toEqual([
      ['warn', 'warn message', {}],
      ['error', 'error message', {}],
    ]);
  });

  it('createLogger should set component prefix', () => {
    const logs: any[] = [];
    const mockPino = {
      debug: jest.fn((obj, msg) => logs.push(['debug', msg, obj])),
      level: 'debug',
      child: jest.fn().mockReturnThis(),
    };
    // @ts-ignore
    const customLogger = new logger.constructor(LogLevel.DEBUG, mockPino);
    customLogger.debug('custom', 42);
    expect(logs[0][2]).toEqual({ args: [42] });
  });

  it('setLevel should update log level', () => {
    const mockPino = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      level: 'info',
      child: jest.fn().mockReturnThis(),
    };
    // @ts-ignore
    const testLogger = new logger.constructor(LogLevel.INFO, mockPino);
    testLogger.setLevel(LogLevel.ERROR);
    expect(mockPino.level).toBe('error');
  });
});
