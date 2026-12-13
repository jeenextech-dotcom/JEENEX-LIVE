import {createApp} from './app.js';
import {getEnv} from './config/env.js';
import {closePool} from './db/pool.js';
import {getSharedLiveSessionCoordinator} from './services/live/liveSessionService.js';
import {attachLiveWebSocketServer} from './services/live/liveWebSocketServer.js';
import {logger} from './utils/logger.js';

async function bootstrap(): Promise<void> {
  const env = getEnv();
  const app = createApp();
  const coordinator = getSharedLiveSessionCoordinator();

  const server = app.listen(env.PORT, '0.0.0.0', () => {
    logger.info('JEENEX LIVE backend server started', {
      port: env.PORT,
      environment: env.NODE_ENV,
      apiVersion: env.API_VERSION,
      databaseConfigured: Boolean(env.DATABASE_URL),
      allowedOriginsCount: env.FRONTEND_ORIGINS.length,
    });
  });

  attachLiveWebSocketServer(server, coordinator);

  const shutdown = async (signal: string) => {
    logger.info('Shutdown signal received', {signal});
    await coordinator.stopAllActiveRelaysOnShutdown().catch(() => undefined);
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
