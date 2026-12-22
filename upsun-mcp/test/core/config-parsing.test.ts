/**
 * Tests for configuration parsing functions
 * These tests verify the behavior of parseBoolean, parseNumber, and parseHeaders
 * by testing the config module with different environment variables
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { writeFileSync, readFileSync, existsSync, rmSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { setupTestEnvironment, teardownTestEnvironment } from '../helpers/test-env.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
// config.ts resolves projectRoot as two levels up from src/core/config.ts
const projectRoot = join(__dirname, '..', '..');

describe('Configuration Parsing', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    setupTestEnvironment(jest, originalEnv);
  });

  afterEach(() => {
    teardownTestEnvironment(originalEnv);
    jest.resetModules();
  });

  describe('OAuth2 registration URL', () => {
    it('should default to the OAuth2 base URL', async () => {
      delete process.env.OAUTH_REGISTRATION_URL;
      process.env.OAUTH_URL = 'https://auth.example.com';
      const { oauth2Config } = await import('../../src/core/config.js');
      expect(oauth2Config.registrationUrl).toBe('https://auth.example.com/oauth2/register');
    });

    it('should use OAUTH_REGISTRATION_URL when set', async () => {
      process.env.OAUTH_REGISTRATION_URL = 'https://dcr.example.com/register';
      const { oauth2Config } = await import('../../src/core/config.js');
      expect(oauth2Config.registrationUrl).toBe('https://dcr.example.com/register');
    });

    it('should be disabled when OAUTH_REGISTRATION_URL is empty', async () => {
      process.env.OAUTH_REGISTRATION_URL = '';
      const { oauth2Config } = await import('../../src/core/config.js');
      expect(oauth2Config.registrationUrl).toBeUndefined();
    });
  });

  describe('OAuth2 JWKS URL', () => {
    it('should default to the JWKS of the OAuth2 base URL', async () => {
      delete process.env.OAUTH_JWKS_URL;
      process.env.OAUTH_URL = 'https://auth.example.com';
      const { oauth2Config } = await import('../../src/core/config.js');
      expect(oauth2Config.jwksUrl).toBe('https://auth.example.com/.well-known/jwks.json');
    });

    it('should use OAUTH_JWKS_URL when set', async () => {
      process.env.OAUTH_JWKS_URL = 'https://keys.example.com/jwks.json';
      const { oauth2Config } = await import('../../src/core/config.js');
      expect(oauth2Config.jwksUrl).toBe('https://keys.example.com/jwks.json');
    });
  });

  describe('parseBoolean functionality', () => {
    it('should parse "true" string as true', async () => {
      process.env.OTEL_ENABLED = 'true';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.enabled).toBe(true);
    });

    it('should parse "false" string as false', async () => {
      process.env.OTEL_ENABLED = 'false';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.enabled).toBe(false);
    });

    it('should parse "1" as true', async () => {
      process.env.OTEL_ENABLED = '1';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.enabled).toBe(true);
    });

    it('should parse "0" as false', async () => {
      process.env.OTEL_ENABLED = '0';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.enabled).toBe(false);
    });

    it('should use default value when undefined', async () => {
      delete process.env.OTEL_ENABLED;
      const { otelConfig } = await import('../../src/core/config.js');
      expect(typeof otelConfig.enabled).toBe('boolean');
    });

    it('should handle case insensitivity', async () => {
      process.env.OTEL_ENABLED = 'TRUE';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.enabled).toBe(true);
    });
  });

  describe('parseNumber functionality', () => {
    it('should parse valid number string', async () => {
      process.env.OTEL_SAMPLING_RATE = '0.5';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.samplingRate).toBe(0.5);
    });

    it('should use default value when undefined', async () => {
      delete process.env.OTEL_SAMPLING_RATE;
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.samplingRate).toBe(1.0);
    });

    it('should clamp value to minimum', async () => {
      process.env.OTEL_SAMPLING_RATE = '-0.5';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.samplingRate).toBeGreaterThanOrEqual(0.0);
    });

    it('should clamp value to maximum', async () => {
      process.env.OTEL_SAMPLING_RATE = '2.0';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.samplingRate).toBeLessThanOrEqual(1.0);
    });

    it('should use default for invalid number', async () => {
      process.env.OTEL_SAMPLING_RATE = 'invalid';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.samplingRate).toBe(1.0);
    });

    it('should parse timeout with min/max constraints', async () => {
      process.env.OTEL_EXPORTER_TIMEOUT = '500';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.exporterTimeout).toBeGreaterThanOrEqual(1000);
    });

    it('should clamp timeout to max', async () => {
      process.env.OTEL_EXPORTER_TIMEOUT = '100000';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.exporterTimeout).toBeLessThanOrEqual(60000);
    });

    it('should parse port number', async () => {
      process.env.PORT = '8080';
      const { appConfig } = await import('../../src/core/config.js');
      expect(appConfig.port).toBe(8080);
    });

    it('should use default port when invalid', async () => {
      process.env.PORT = 'invalid';
      const { appConfig } = await import('../../src/core/config.js');
      expect(appConfig.port).toBe(3000);
    });
  });

  describe('parseHeaders functionality', () => {
    it('should parse single header', async () => {
      process.env.OTEL_EXPORTER_HEADERS = 'x-api-key=secret123';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.exporterHeaders['x-api-key']).toBe('secret123');
    });

    it('should parse multiple headers', async () => {
      process.env.OTEL_EXPORTER_HEADERS = 'x-api-key=secret123,authorization=Bearer token';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.exporterHeaders['x-api-key']).toBe('secret123');
      expect(otelConfig.exporterHeaders['authorization']).toBe('Bearer token');
    });

    it('should return empty object when undefined', async () => {
      delete process.env.OTEL_EXPORTER_HEADERS;
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.exporterHeaders).toEqual({});
    });

    it('should handle headers with spaces', async () => {
      process.env.OTEL_EXPORTER_HEADERS = 'key1 = value1 , key2 = value2';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.exporterHeaders['key1']).toBe('value1');
      expect(otelConfig.exporterHeaders['key2']).toBe('value2');
    });

    it('should ignore malformed headers', async () => {
      process.env.OTEL_EXPORTER_HEADERS = 'valid=value,invalid,another=value2';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.exporterHeaders['valid']).toBe('value');
      expect(otelConfig.exporterHeaders['another']).toBe('value2');
      expect(otelConfig.exporterHeaders['invalid']).toBeUndefined();
    });

    it('should handle empty header values', async () => {
      process.env.OTEL_EXPORTER_HEADERS = 'key1=,key2=value2';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.exporterHeaders['key2']).toBe('value2');
    });
  });

  describe('otelConfig properties', () => {
    it('should set exporter type from env', async () => {
      process.env.OTEL_EXPORTER_TYPE = 'otlp';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.exporterType).toBe('otlp');
    });

    it('should default exporter type to console', async () => {
      delete process.env.OTEL_EXPORTER_TYPE;
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.exporterType).toBe('console');
    });

    it('should set exporter endpoint from env', async () => {
      process.env.OTEL_EXPORTER_ENDPOINT = 'http://custom:4318/v1/traces';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.exporterEndpoint).toBe('http://custom:4318/v1/traces');
    });

    it('should set service name from env', async () => {
      process.env.OTEL_SERVICE_NAME = 'custom-service';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.serviceName).toBe('custom-service');
    });

    it('should set service namespace from env', async () => {
      process.env.OTEL_SERVICE_NAMESPACE = 'production';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.serviceNamespace).toBe('production');
    });

    it('should set service instance id from env', async () => {
      process.env.OTEL_SERVICE_INSTANCE_ID = 'instance-123';
      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.serviceInstanceId).toBe('instance-123');
    });

    it('should set environment from NODE_ENV', async () => {
      process.env.NODE_ENV = 'production';
      const { appConfig } = await import('../../src/core/config.js');
      expect(appConfig.nodeEnv).toBe('production');
    });
  });

  describe('getConfigSummary', () => {
    it('should include all config sections with custom values', async () => {
      process.env.OTEL_ENABLED = 'true';
      process.env.OTEL_EXPORTER_TYPE = 'otlp';
      process.env.OTEL_SERVICE_NAME = 'test-service';
      process.env.PORT = '8080';

      const { getConfigSummary } = await import('../../src/core/config.js');
      const summary = getConfigSummary();

      expect(summary).toContain('OpenTelemetry');
      expect(summary).toContain('Application');
      expect(summary).toContain('test-service');
      expect(summary).toContain('8080');
    });

    it('should show different content for different exporter types', async () => {
      process.env.OTEL_EXPORTER_TYPE = 'none';
      const { getConfigSummary } = await import('../../src/core/config.js');
      const summary = getConfigSummary();

      expect(summary).toContain('none');
    });

    it('should handle headers in summary', async () => {
      process.env.OTEL_EXPORTER_TYPE = 'otlp';
      process.env.OTEL_EXPORTER_HEADERS = 'key1=value1,key2=value2';
      const { getConfigSummary } = await import('../../src/core/config.js');
      const summary = getConfigSummary();

      expect(summary).toContain('2 headers');
    });
  });

  describe('dotenv loading precedence', () => {
    const envSuffix = `test-${process.pid}`;
    const envFile = join(projectRoot, `.env.${envSuffix}`);
    const baseEnvFile = join(projectRoot, '.env');
    let originalBaseEnvContents: string | null = null;

    beforeEach(() => {
      originalBaseEnvContents = existsSync(baseEnvFile) ? readFileSync(baseEnvFile, 'utf-8') : null;
    });

    afterEach(() => {
      try {
        rmSync(envFile);
      } catch {
        // File may not exist.
      }

      if (originalBaseEnvContents === null) {
        try {
          rmSync(baseEnvFile);
        } catch {
          // File may not exist.
        }
      } else {
        writeFileSync(baseEnvFile, originalBaseEnvContents);
      }
    });

    it('should not override pre-existing OS environment variables', async () => {
      // Simulate a platform-provided env var that must not be clobbered.
      process.env.OAUTH_BASE_URL = 'https://platform-provided.example.com/';

      // Write a .env file that tries to set the same key.
      writeFileSync(envFile, 'OAUTH_BASE_URL=http://127.0.0.1:3000/\n');

      // Enable dotenv loading and point NODE_ENV at the temp file.
      delete process.env.SKIP_DOTENV_LOAD;
      process.env.NODE_ENV = envSuffix;

      const { oauth2Config } = await import('../../src/core/config.js');
      expect(oauth2Config.resourceUrl).toBe('https://platform-provided.example.com/');
    });

    it('should use .env.<env> value over .env base value for same key', async () => {
      // Write env-specific file with a distinct value.
      writeFileSync(envFile, 'OTEL_SERVICE_NAME=from-env-specific\n');

      // Enable dotenv loading.
      delete process.env.SKIP_DOTENV_LOAD;
      process.env.NODE_ENV = envSuffix;
      // Ensure the key is not already in OS env so dotenv files compete.
      delete process.env.OTEL_SERVICE_NAME;

      const { otelConfig } = await import('../../src/core/config.js');
      // .env.<env> overrides .env base for the same key.
      expect(otelConfig.serviceName).toBe('from-env-specific');
    });

    it('should leave ${VAR} references in dotenv files unexpanded', async () => {
      writeFileSync(baseEnvFile, 'OTEL_SERVICE_NAME=svc-${HOME}-$(echo hi)\n');

      // Enable dotenv loading.
      delete process.env.SKIP_DOTENV_LOAD;
      process.env.NODE_ENV = envSuffix;
      delete process.env.OTEL_SERVICE_NAME;

      const { otelConfig } = await import('../../src/core/config.js');
      expect(otelConfig.serviceName).toBe('svc-${HOME}-$(echo hi)');
    });

    it('should derive the OAUTH_BASE_URL default from PORT', async () => {
      writeFileSync(envFile, 'PORT=4321\n');

      // Enable dotenv loading.
      delete process.env.SKIP_DOTENV_LOAD;
      process.env.NODE_ENV = envSuffix;
      delete process.env.PORT;
      delete process.env.OAUTH_BASE_URL;

      const { oauth2Config, appConfig } = await import('../../src/core/config.js');
      expect(appConfig.port).toBe(4321);
      expect(oauth2Config.resourceUrl).toBe('http://127.0.0.1:4321/');
    });
  });
  describe('sentryConfig', () => {
    it('should be disabled when SENTRY_DSN is unset', async () => {
      const { sentryConfig } = await import('../../src/core/config.js');
      expect(sentryConfig.enabled).toBe(false);
      expect(sentryConfig.dsn).toBeUndefined();
    });

    it('should be disabled when SENTRY_DSN is empty', async () => {
      process.env.SENTRY_DSN = '';
      const { sentryConfig } = await import('../../src/core/config.js');
      expect(sentryConfig.enabled).toBe(false);
    });

    it('should be enabled with the DSN when SENTRY_DSN is set', async () => {
      process.env.SENTRY_DSN = 'https://key@o1.ingest.sentry.io/1';
      const { sentryConfig } = await import('../../src/core/config.js');
      expect(sentryConfig.enabled).toBe(true);
      expect(sentryConfig.dsn).toBe('https://key@o1.ingest.sentry.io/1');
    });

    it('should take the environment from SENTRY_ENVIRONMENT first', async () => {
      process.env.SENTRY_ENVIRONMENT = 'custom';
      process.env.PLATFORM_ENVIRONMENT_TYPE = 'staging';
      const { sentryConfig } = await import('../../src/core/config.js');
      expect(sentryConfig.environment).toBe('custom');
    });

    it('should take the environment from the Upsun environment type', async () => {
      process.env.PLATFORM_ENVIRONMENT_TYPE = 'staging';
      const { sentryConfig } = await import('../../src/core/config.js');
      expect(sentryConfig.environment).toBe('staging');
    });

    it('should default the environment to development outside Upsun', async () => {
      const { sentryConfig } = await import('../../src/core/config.js');
      expect(sentryConfig.environment).toBe('development');
    });

    it('should use the package version as the release', async () => {
      const pjson = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8'));
      const { sentryConfig } = await import('../../src/core/config.js');
      expect(sentryConfig.release).toBe(pjson.version);
    });

    it('should show Sentry in the summary without the DSN', async () => {
      process.env.SENTRY_DSN = 'https://secretkey@o1.ingest.sentry.io/1';
      process.env.PLATFORM_ENVIRONMENT_TYPE = 'production';
      const { getConfigSummary } = await import('../../src/core/config.js');
      const summary = getConfigSummary();
      expect(summary).toContain('Sentry:');
      expect(summary).toContain('Environment: production');
      expect(summary).not.toContain('secretkey');
    });
  });
});
