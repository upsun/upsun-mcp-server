import { GatewayServer } from './core/gateway.js';
import { UpsunMcpServer } from './mcpUpsun.js';
import { initTelemetry, shutdownTelemetry } from './core/telemetry.js';
import { getConfigSummary, appConfig, blackfireConfig } from './core/config.js';
import { createLogger } from './core/logger.js';
import { createShutdownHandler } from './core/shutdown.js';
import { closeSentry } from './core/errorReporting.js';

const log = createLogger('main');

// Initialize OpenTelemetry before starting the server.
// initTelemetry() handles errors internally and never throws.
await initTelemetry();

// Log configuration on startup
log.info('Starting Upsun MCP Server...');
log.debug(getConfigSummary());
if (blackfireConfig.allowInsecureTargets) {
  log.warn(
    'BLACKFIRE_PROFILE_ALLOW_INSECURE_TARGETS is on: create-blackfire-profile can reach http and private addresses. Use it in tests only.'
  );
}

// Handle graceful shutdown.
const cleanup = createShutdownHandler(async () => {
  // Wait for both, so one failure does not cut the other short.
  const results = await Promise.allSettled([shutdownTelemetry(), closeSentry(2000)]);
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
});

process.on('SIGTERM', cleanup);
process.on('SIGINT', cleanup);

// Start the Streamable HTTP server.
const PORT = appConfig.port;
const srv = new GatewayServer(UpsunMcpServer);
await srv.listen(PORT);
log.info(`Gateway server started on port ${PORT}`);
