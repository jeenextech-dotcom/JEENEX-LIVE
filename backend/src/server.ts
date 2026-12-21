import {createApp} from './app.js';
import {getEnv} from './config/env.js';
import {closePool} from './db/pool.js';
import {getSharedLiveSessionCoordinator} from './services/live/liveSessionService.js';
import {attachLiveWebSocketServer} from './services/live/liveWebSocketServer.js';
import {cleanupOrphanedEphemeralRelayDirectory} from './services/media/ephemeralMediaRelayService.js';
import {getPersistentStorageDiagnostics} from './services/media/persistentMediaStorage.js';
import {
  registerSharedBackgroundScheduler,
  startInstagramBackgroundScheduler,
  type InstagramBackgroundSchedulerHandle,
} from './services/publishing/backgroundScheduler.js';
import {logger} from './utils/logger.js';

async function bootstrap(): Promise<void> {
  const env = getEnv();
  await cleanupOrphanedEphemeralRelayDirectory().catch(() => undefined);
  const app = createApp();
  const coordinator = getSharedLiveSessionCoordinator();
  let backgroundScheduler: InstagramBackgroundSchedulerHandle | null = null;

  const storageStatus = getPersistentStorageDiagnostics();

  const server = app.listen(env.PORT, '0.0.0.0', () => {
    logger.info('JEENEX LIVE backend server started', {
      port: env.PORT,
      environment: env.NODE_ENV,
      apiVersion: env.API_VERSION,
      databaseConfigured: Boolean(env.DATABASE_URL),
      allowedOriginsCount: env.FRONTEND_ORIGINS.length,
      persistentStorageConfigured: storageStatus.persistentStorageConfigured,
      mediaStorageBackend: storageStatus.activeBackend,
      r2Configured: storageStatus.r2Configured,
      r2EndpointSource: storageStatus.r2EndpointSource,
    });

    if (env.NODE_ENV === 'production' && !storageStatus.persistentStorageConfigured) {
      logger.warn('Persistent media storage is not configured in production', {
        r2PartialConfig: storageStatus.r2PartialConfig,
        r2MissingVars: storageStatus.r2MissingVars,
        envLoadError: storageStatus.envLoadError,
        reason: storageStatus.reason,
      });
    }

    if (env.NODE_ENV !== 'test') {
      backgroundScheduler = startInstagramBackgroundScheduler();
      registerSharedBackgroundScheduler(backgroundScheduler);
    }
  });

  // Allow up to 15 minutes for browser video uploads / Meta container ingestion while keeping Slowloris header guard
  server.requestTimeout = 15 * 60 * 1000;
  server.headersTimeout = 60 * 1000;

  attachLiveWebSocketServer(server, coordinator);

  const shutdown = async (signal: string) => {
    logger.info('Shutdown signal received', {signal});
    await backgroundScheduler?.stopAndDrain(5_000);
    await coordinator.stopAllActiveRelaysOnShutdown().catch(() => undefined);
    await cleanupOrphanedEphemeralRelayDirectory().catch(() => undefined);
    server.close(async () => {
      try {
        await closePool();
        logger.info('HTTP server and PostgreSQL pool closed cleanly');
        process.exit(0);
      } catch (error) {
        logger.error('Error during shutdown', {
          error: error instanceof Error ? error.message : 'Unknown shutdown error',
        });
        process.exit(1);
      }
    });
  };

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
}

bootstrap().catch((error) => {
  logger.error('Failed to start JEENEX LIVE backend', {
    error: error instanceof Error ? error.message : 'Unknown startup error',
  });
  process.exit(1);
});
