import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '@jest/globals';

const ENVIRONMENT_FILE = join(dirname(fileURLToPath(import.meta.url)), '../../.environment');

/** Sources `.environment` with sh, as Upsun does, and returns what a child process then gets. */
function sourceWith(env: Record<string, string>): { nodeEnv: string; logLevel: string } {
  const script = '. "$0"; sh -c \'echo "$NODE_ENV,$LOG_LEVEL"\'';
  const { stdout } = spawnSync('sh', ['-c', script, ENVIRONMENT_FILE], {
    env: { PATH: process.env.PATH, ...env },
    encoding: 'utf8',
  });
  const [nodeEnv, logLevel] = stdout.trim().split(',');
  return { nodeEnv, logLevel };
}

describe('.environment', () => {
  // PLATFORM_ENVIRONMENT_TYPE does not exist at build time, where npm must install the devDependencies.
  it('sets nothing during the build', () => {
    expect(sourceWith({})).toEqual({ nodeEnv: '', logLevel: '' });
  });

  it.each([
    ['production', 'INFO'],
    ['staging', 'DEBUG'],
    ['development', 'DEBUG'],
  ])('runs a %s environment in production mode at %s level', (type, logLevel) => {
    expect(sourceWith({ PLATFORM_ENVIRONMENT_TYPE: type })).toEqual({
      nodeEnv: 'production',
      logLevel,
    });
  });

  it.each(['production', 'staging'])('keeps the LOG_LEVEL variable of a %s environment', type => {
    expect(sourceWith({ PLATFORM_ENVIRONMENT_TYPE: type, LOG_LEVEL: 'WARN' }).logLevel).toBe(
      'WARN'
    );
  });
});
