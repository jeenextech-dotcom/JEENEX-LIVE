import {logger} from '../../utils/logger.js';
import {
  runInstagramScheduledPublishTick,
  type ScheduledTickSummary,
} from './scheduledPublishingWorker.js';

export interface InstagramBackgroundSchedulerOptions {
  intervalMs?: number;
  runOnStart?: boolean;
  runTick?: () => Promise<ScheduledTickSummary>;
  onError?: (error: unknown) => void;
}

export interface InstagramBackgroundSchedulerHandle {
  stop: () => void;
  triggerNow: () => Promise<void>;
  isRunning: () => boolean;
}

const DEFAULT_SCHEDULER_INTERVAL_MS = 30_000;

export function startInstagramBackgroundScheduler(
  options: InstagramBackgroundSchedulerOptions = {}
): InstagramBackgroundSchedulerHandle {
  const intervalMs = Math.max(50, options.intervalMs ?? DEFAULT_SCHEDULER_INTERVAL_MS);
  const runTick =
    options.runTick ?? (() => runInstagramScheduledPublishTick({limit: 20}));

  let stopped = false;
  let inFlightPromise: Promise<void> | null = null;
  let lastLoggedErrorMessage: string | null = null;

  const executeTick = async (): Promise<void> => {
    if (stopped || inFlightPromise) {
      return;
    }

    const current = (async () => {
      try {
        const result = await runTick();
        lastLoggedErrorMessage = null;
        if (result.scanned > 0 || result.published > 0 || result.failed > 0) {
          logger.info('Background Instagram scheduler tick processed jobs', {
            scanned: result.scanned,
            published: result.published,
            retried: result.retried,
            failed: result.failed,
            integrationPending: result.integrationPending,
            skippedLocked: result.skippedLocked,
          });
        }
      } catch (error) {
        options.onError?.(error);
        const msg =
          error instanceof Error ? error.message : 'Unknown background scheduler error';
        if (msg !== lastLoggedErrorMessage) {
          lastLoggedErrorMessage = msg;
          logger.warn('Background Instagram scheduler tick skipped or failed', {
            error: msg,
          });
        }
      } finally {
        inFlightPromise = null;
      }
    })();

    inFlightPromise = current;
    await current;
  };

  const timer = setInterval(() => {
    void executeTick();
  }, intervalMs);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  logger.info('Instagram background scheduler started', {
    intervalMs,
  });

  if (options.runOnStart !== false) {
    void executeTick();
  }

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      logger.info('Instagram background scheduler stopped');
    },
    triggerNow: async () => {
      await executeTick();
    },
    isRunning: () => Boolean(inFlightPromise),
  };
}
