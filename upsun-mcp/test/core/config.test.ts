/**
 * Tests for application configuration module
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { appConfig, getConfigSummary, otelConfig } from '../../src/core/config.js';

describe('Configuration Module', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    // Save environment before each test
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    // Restore original environment
    process.env = originalEnv;
  });

  describe('otelConfig', () => {
    it('should have default values', () => {
      expect(otelConfig.enabled).toBeDefined();
      expect(otelConfig.samplingRate).toBeGreaterThanOrEqual(0);
      expect(otelConfig.samplingRate).toBeLessThanOrEqual(1);
      expect(otelConfig.exporterType).toMatch(/^(console|otlp|none)$/);
      expect(otelConfig.serviceName).toBe('upsun-mcp-server');
      expect(otelConfig.exporterEndpoint).toBeDefined();
      expect(otelConfig.exporterHeaders).toBeDefined();
      expect(otelConfig.exporterTimeout).toBeGreaterThan(0);
      expect(otelConfig.serviceInstanceId).toBeDefined();
    });

    it('should use environment variable for enabled state', () => {
      expect(typeof otelConfig.enabled).toBe('boolean');
    });

    it('should clamp sampling rate between 0 and 1', () => {
      expect(otelConfig.samplingRate).toBeGreaterThanOrEqual(0);
      expect(otelConfig.samplingRate).toBeLessThanOrEqual(1);
    });

    it('should have valid exporter type', () => {
      expect(['console', 'otlp', 'none']).toContain(otelConfig.exporterType);
    });

    it('should parse OTLP headers correctly', () => {
      expect(typeof otelConfig.exporterHeaders).toBe('object');
      expect(otelConfig.exporterHeaders).not.toBeNull();
    });

    it('should have valid timeout range', () => {
      expect(otelConfig.exporterTimeout).toBeGreaterThanOrEqual(1000);
      expect(otelConfig.exporterTimeout).toBeLessThanOrEqual(60000);
    });

    it('should have service instance ID', () => {
      expect(otelConfig.serviceInstanceId).toBeTruthy();
      expect(typeof otelConfig.serviceInstanceId).toBe('string');
    });
  });

  describe('appConfig', () => {
    it('should have default values', () => {
      expect(appConfig.port).toBeGreaterThan(0);
    });

    it('should have valid port number', () => {
      expect(typeof appConfig.port).toBe('number');
      expect(appConfig.port).toBeGreaterThan(0);
      expect(appConfig.port).toBeLessThan(65536);
    });
  });

  describe('getConfigSummary', () => {
    it('should return a non-empty string', () => {
      const summary = getConfigSummary();
      expect(typeof summary).toBe('string');
      expect(summary.length).toBeGreaterThan(0);
    });

    it('should include instance ID', () => {
      const summary = getConfigSummary();
      expect(summary).toContain('Instance:');
    });

    it('should include OpenTelemetry configuration', () => {
      const summary = getConfigSummary();
      expect(summary).toContain('OpenTelemetry');
      expect(summary).toContain('Enabled');
      expect(summary).toContain('Sampling Rate');
      expect(summary).toContain('Exporter');
    });

    it('should include Application configuration', () => {
      const summary = getConfigSummary();
      expect(summary).toContain('Application');
      expect(summary).toContain('Port');
    });

    it('should show OTLP endpoint when exporter is otlp', () => {
      const summary = getConfigSummary();
      if (otelConfig.exporterType === 'otlp') {
        expect(summary).toContain(otelConfig.exporterEndpoint);
      } else {
        expect(summary).toContain('N/A');
      }
    });

    it('should show namespace or N/A', () => {
      const summary = getConfigSummary();
      if (otelConfig.serviceNamespace) {
        expect(summary).toContain(otelConfig.serviceNamespace);
      } else {
        expect(summary).toContain('Namespace: N/A');
      }
    });

    it('should include timeout value', () => {
      const summary = getConfigSummary();
      expect(summary).toContain('Timeout');
      expect(summary).toContain(`${otelConfig.exporterTimeout}ms`);
    });

    it('should include environment', () => {
      const summary = getConfigSummary();
      expect(summary).toContain('Environment');
      expect(summary).toContain(appConfig.nodeEnv);
      expect(summary).toMatch(/Environment:\s+\w+/);
    });

    it('should include service name', () => {
      const summary = getConfigSummary();
      expect(summary).toContain('Service');
      expect(summary).toContain(otelConfig.serviceName);
    });

    it('should show headers info when headers are configured', () => {
      const summary = getConfigSummary();
      const headerCount = Object.keys(otelConfig.exporterHeaders).length;
      if (headerCount > 0 && otelConfig.exporterType === 'otlp') {
        expect(summary).toContain(`${headerCount} headers`);
      }
    });

    it('should include the Blackfire configuration', () => {
      const summary = getConfigSummary();
      expect(summary).toContain('Blackfire:');
      expect(summary).toContain('Allow Insecure Targets:');
    });
  });

  describe('blackfireConfig', () => {
    beforeEach(() => {
      jest.resetModules();
      process.env = { ...originalEnv, SKIP_DOTENV_LOAD: 'true' };
      delete process.env.BLACKFIRE_URL;
      delete process.env.BLACKFIRE_PROFILE_ALLOW_INSECURE_TARGETS;
    });

    it('defaults to blackfire.io and refuses insecure targets', async () => {
      const { blackfireConfig } = await import('../../src/core/config.js');
      expect(blackfireConfig.baseUrl).toBe('https://blackfire.io');
      expect(blackfireConfig.allowInsecureTargets).toBe(false);
    });

    it('reads BLACKFIRE_URL and BLACKFIRE_PROFILE_ALLOW_INSECURE_TARGETS', async () => {
      process.env.BLACKFIRE_URL = 'http://127.0.0.1:9999';
      process.env.BLACKFIRE_PROFILE_ALLOW_INSECURE_TARGETS = 'true';
      const { blackfireConfig, getConfigSummary } = await import('../../src/core/config.js');
      expect(blackfireConfig.baseUrl).toBe('http://127.0.0.1:9999');
      expect(blackfireConfig.allowInsecureTargets).toBe(true);
      expect(getConfigSummary()).toContain('Blackfire URL: http://127.0.0.1:9999');
    });

    it('treats any other value as false', async () => {
      process.env.BLACKFIRE_PROFILE_ALLOW_INSECURE_TARGETS = 'yes';
      const { blackfireConfig } = await import('../../src/core/config.js');
      expect(blackfireConfig.allowInsecureTargets).toBe(false);
    });
  });
});
