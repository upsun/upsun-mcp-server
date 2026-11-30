import type { Config } from '@jest/types';

// Runs the built server against a mock Upsun API: no coverage, one file at a time.
const config: Config.InitialOptions = {
  preset: 'ts-jest/presets/default-esm',
  testEnvironment: 'node',
  extensionsToTreatAsEsm: ['.ts'],
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { useESM: true }],
  },
  testMatch: ['**/test/integration/**/*.int.ts'],
  testTimeout: 30_000,
  maxWorkers: 1,
  verbose: true,
};

export default config;
